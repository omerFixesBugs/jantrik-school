import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  SUPPORT_LIMITS as L,
  createSupportTicketSchema,
  hasNewReply,
  statusAfterInstituteReply,
  supportCloseSchema,
  supportReplySchema,
  supportTicketListQuerySchema,
  type CreateSupportTicketInput,
  type SupportStatus,
  type SupportTicketDetail,
  type SupportTicketList,
  type SupportUnread,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { AllowedWhenReadOnly, RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';

class ListQueryDto extends zodDto(supportTicketListQuerySchema) {}
class CreateTicketDto extends zodDto(createSupportTicketSchema) {}
class ReplyDto extends zodDto(supportReplySchema) {}
class CloseDto extends zodDto(supportCloseSchema) {}

const notFound = () => new NotFoundException('Ticket not found');
const closed = () =>
  apiError(409, 'TICKET_CLOSED', 'This ticket is closed: open a new one to write again');
const stale = () => apiError(409, 'STALE', 'Someone changed this meanwhile: reload and try again');

/**
 * Support tickets, the institute's side (phase 2 item 7b, docs/plans/phase2.md → P2-7b;
 * docs/platform.md → Support tickets). The institute's OWNER and ADMIN open, read and reply to all
 * its tickets: one shared thread, each message with its writer's name, Jantrik's as "Jantrik
 * support" (the platform admin is never read here, P2-7b.5). Ordinary module code under RLS: the
 * platform answers through its own functions (P2-7b.1).
 *
 * Every time comes from the database's clock (`now()`, the transaction's start), as the platform's
 * replies do, so "a Jantrik reply after the institute last looked" compares one clock.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {}

  /** The institute's tickets, the latest activity first; at most SUPPORT_LIMITS.list (`cut`). */
  async list(status?: SupportStatus): Promise<SupportTicketList> {
    const rows = await this.db.tx.supportTicket.findMany({
      where: status ? { status } : {},
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: L.list + 1,
      select: {
        id: true,
        number: true,
        subject: true,
        category: true,
        status: true,
        createdAt: true,
        lastMessageAt: true,
        lastMessageBy: true,
        instituteSeenAt: true,
      },
    });
    return {
      items: rows.slice(0, L.list).map((r) => ({
        id: r.id,
        number: r.number,
        subject: r.subject,
        category: r.category,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        lastMessageAt: r.lastMessageAt.toISOString(),
        lastMessageBy: r.lastMessageBy,
        newReply: hasNewReply(r),
      })),
      cut: rows.length > L.list,
    };
  }

  /** How many tickets have a Jantrik reply nobody here has opened yet (the dashboard notice). */
  async unread(): Promise<SupportUnread> {
    const [row] = await this.db.tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public.support_tickets
      WHERE tenant_id = (SELECT app_current_tenant_id())
        AND last_message_by = 'PLATFORM'
        AND (institute_seen_at IS NULL OR institute_seen_at < last_message_at)`;
    return { tickets: row?.n ?? 0 };
  }

  /**
   * A new ticket with its first message. Under the institute's advisory lock: the number is the
   * next one (from 1), and at most SUPPORT_LIMITS.perDay tickets a day, the institute's own day,
   * counted in the database inside this transaction (429 TICKET_LIMIT).
   */
  async open(input: CreateSupportTicketInput): Promise<SupportTicketDetail> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    const me = this.context.requirePrincipal().userId;
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`support-tickets:${tenantId}`}, 0))`;
    const [day] = await tx.$queryRaw<{ today: number; last: number; now: Date }[]>`
      SELECT count(s.id) FILTER (
               WHERE s.created_at >= (date_trunc('day', now() AT TIME ZONE t.timezone)
                                      AT TIME ZONE t.timezone))::int AS today,
             coalesce(max(s.number), 0)::int AS last,
             now() AS now
      FROM public.tenants t
      LEFT JOIN public.support_tickets s ON s.tenant_id = t.id
      WHERE t.id = (SELECT app_current_tenant_id())
      GROUP BY t.id`;
    if (!day) throw new Error('No institute in the request context');
    if (day.today >= L.perDay) {
      throw apiError(429, 'TICKET_LIMIT', `At most ${L.perDay} new tickets a day: try tomorrow`, {
        limit: L.perDay,
      });
    }
    const number = day.last + 1;
    const ticket = await tx.supportTicket.create({
      data: {
        tenantId,
        number,
        subject: input.subject,
        category: input.category,
        openedById: me,
        lastMessageAt: day.now,
        lastMessageBy: 'INSTITUTE',
        instituteSeenAt: day.now,
        createdAt: day.now,
      },
      select: { id: true },
    });
    await tx.supportTicketMessage.create({
      data: {
        tenantId,
        ticketId: ticket.id,
        author: 'INSTITUTE',
        authorUserId: me,
        body: input.body,
        createdAt: day.now,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'support_ticket',
      entityId: ticket.id,
      action: 'CREATE',
      newValues: { number, subject: input.subject, category: input.category, status: 'OPEN' },
    });
    return this.detail(ticket.id);
  }

  /**
   * One ticket with its thread (the newest SUPPORT_LIMITS.thread messages). Opening it marks
   * Jantrik's replies seen for the institute (one shared mark), written only when there is a new
   * one, so most reads write nothing. A read-only institute's owners mark it too: they may write to
   * the thread anyway (P2-7b.7), and the dashboard notice would otherwise never go.
   */
  async detail(id: string): Promise<SupportTicketDetail> {
    const tx = this.db.tx;
    const ticket = await tx.supportTicket.findFirst({
      where: { id },
      select: {
        id: true,
        number: true,
        subject: true,
        category: true,
        status: true,
        createdAt: true,
        lastMessageAt: true,
        lastMessageBy: true,
        instituteSeenAt: true,
        closedAt: true,
        updatedAt: true,
        openedById: true,
      },
    });
    if (!ticket) throw notFound();
    // Never platform_admin_id: Jantrik's messages are "Jantrik support" here.
    const newest = await tx.supportTicketMessage.findMany({
      where: { ticketId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: L.thread,
      select: { id: true, author: true, authorUserId: true, body: true, createdAt: true },
    });
    const messageCount =
      newest.length < L.thread
        ? newest.length
        : await tx.supportTicketMessage.count({ where: { ticketId: id } });
    const people = [
      ...new Set([ticket.openedById, ...newest.flatMap((m) => m.authorUserId ?? [])]),
    ];
    const profiles = await tx.staffProfile.findMany({
      where: { userId: { in: people } },
      select: { userId: true, name: true, nameBn: true },
    });
    const nameOf = (userId: string | null) => {
      const p = userId ? profiles.find((x) => x.userId === userId) : undefined;
      return { name: p?.name ?? null, nameBn: p?.nameBn ?? null };
    };
    // Seen up to the last message this read found (a reply committed meanwhile stays new).
    if (hasNewReply(ticket)) {
      await tx.$executeRaw`
        UPDATE public.support_tickets SET institute_seen_at = ${ticket.lastMessageAt}
        WHERE id = ${id}::uuid
          AND (institute_seen_at IS NULL OR institute_seen_at < ${ticket.lastMessageAt})`;
    }
    return {
      id: ticket.id,
      number: ticket.number,
      subject: ticket.subject,
      category: ticket.category,
      status: ticket.status,
      createdAt: ticket.createdAt.toISOString(),
      lastMessageAt: ticket.lastMessageAt.toISOString(),
      closedAt: ticket.closedAt?.toISOString() ?? null,
      updatedAt: ticket.updatedAt.toISOString(),
      openedBy: nameOf(ticket.openedById),
      messages: newest.reverse().map((m) => {
        const who = m.author === 'INSTITUTE' ? nameOf(m.authorUserId) : null;
        return {
          id: m.id,
          author: m.author,
          authorName: who?.name ?? null,
          authorNameBn: who?.nameBn ?? null,
          body: m.body,
          createdAt: m.createdAt.toISOString(),
        };
      }),
      messageCount,
    };
  }

  /** The ticket's row lock, then its state: 404 when it is not this institute's. */
  private async lock(
    id: string,
  ): Promise<{ number: number; status: SupportStatus; updatedAt: Date }> {
    const [row] = await this.db.tx.$queryRaw<
      { number: number; status: SupportStatus; updatedAt: Date }[]
    >`
      SELECT number, status::text AS status, updated_at AS "updatedAt"
      FROM public.support_tickets
      WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw notFound();
    return row;
  }

  /**
   * The institute replies (P2-7b.4): it becomes Jantrik's turn (OPEN), a RESOLVED ticket reopens;
   * a CLOSED one takes no reply (409 TICKET_CLOSED: open a new ticket).
   */
  async reply(id: string, body: string): Promise<SupportTicketDetail> {
    const tx = this.db.tx;
    const ticket = await this.lock(id);
    const next = statusAfterInstituteReply(ticket.status);
    if (!next) throw closed();
    const message = await tx.supportTicketMessage.create({
      data: {
        tenantId: this.context.requireTenantId(),
        ticketId: id,
        author: 'INSTITUTE',
        authorUserId: this.context.requirePrincipal().userId,
        body,
      },
      select: { id: true },
    });
    await tx.$executeRaw`
      UPDATE public.support_tickets
      SET status = ${next}::support_ticket_status, last_message_at = now(),
          last_message_by = 'INSTITUTE', institute_seen_at = now(), updated_at = now()
      WHERE id = ${id}::uuid`;
    await this.audit.record({
      entity: 'support_message',
      entityId: message.id,
      action: 'CREATE',
      oldValues: { status: ticket.status },
      newValues: { ticketId: id, number: ticket.number, status: next },
    });
    return this.detail(id);
  }

  /**
   * The institute closes a ticket: final for both sides (P2-7b.4). Only the ticket as the page
   * showed it (`updatedAt`, compared under the row lock): a reply since, Jantrik's or a
   * colleague's, is never closed unseen (409 STALE).
   */
  async close(id: string, seenUpdatedAt: string): Promise<SupportTicketDetail> {
    const ticket = await this.lock(id);
    if (ticket.status === 'CLOSED') throw closed();
    if (ticket.updatedAt.getTime() !== Date.parse(seenUpdatedAt)) throw stale();
    await this.db.tx.$executeRaw`
      UPDATE public.support_tickets
      SET status = 'CLOSED', closed_at = now(), updated_at = now()
      WHERE id = ${id}::uuid`;
    await this.audit.record({
      entity: 'support_ticket',
      entityId: id,
      action: 'UPDATE',
      oldValues: { status: ticket.status },
      newValues: { number: ticket.number, status: 'CLOSED' },
    });
    return this.detail(id);
  }
}

const Id = () => Param('id', ParseUUIDPipe);

/**
 * OWNER and ADMIN, module CORE (P2-7b.5). The owners of a read-only institute (exit, X2.2) may
 * still open a ticket and reply (`@AllowedWhenReadOnly()`, P2-7b.7, docs/exit.md → Read-only): the
 * export window is when they most need help. Closing is not among them. A suspended institute
 * reaches no route at all.
 */
@Controller('support')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('tickets')
  list(@Query() q: ListQueryDto): Promise<SupportTicketList> {
    return this.support.list(q.status);
  }

  @Get('unread')
  unread(): Promise<SupportUnread> {
    return this.support.unread();
  }

  @Post('tickets')
  @AllowedWhenReadOnly()
  open(@Body() dto: CreateTicketDto): Promise<SupportTicketDetail> {
    return this.support.open(dto);
  }

  @Get('tickets/:id')
  detail(@Id() id: string): Promise<SupportTicketDetail> {
    return this.support.detail(id);
  }

  @Post('tickets/:id/messages')
  @AllowedWhenReadOnly()
  reply(@Id() id: string, @Body() dto: ReplyDto): Promise<SupportTicketDetail> {
    return this.support.reply(id, dto.body);
  }

  @Post('tickets/:id/close')
  @HttpCode(200)
  close(@Id() id: string, @Body() dto: CloseDto): Promise<SupportTicketDetail> {
    return this.support.close(id, dto.updatedAt);
  }
}

@Module({ controllers: [SupportController], providers: [SupportService] })
export class SupportModule {}
