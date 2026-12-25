import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
} from '@nestjs/common';
import type { Role } from '@jantrik/db';
import {
  SUPPORT_LIMITS as L,
  createSupportTicketSchema,
  hasNewReply,
  statusAfterInstituteReply,
  supportCloseSchema,
  supportReplySchema,
  supportTicketListQuerySchema,
  type CreateSupportTicketInput,
  type FileRef,
  type SupportStatus,
  type SupportTicketDetail,
  type SupportTicketList,
  type SupportUnread,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { AllowedWhenReadOnly, OwnTransaction, RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import {
  ImageUploads,
  ScreenshotUploads,
  sendStoredImage,
  type PreparedImage,
  type UploadedImage,
} from '../files/files.module.js';
import { Db } from '../tenancy/db.service.js';
import { RequestTransaction } from '../tenancy/request-transaction.service.js';

class ListQueryDto extends zodDto(supportTicketListQuerySchema) {}
class CreateTicketDto extends zodDto(createSupportTicketSchema) {}
class ReplyDto extends zodDto(supportReplySchema) {}
class CloseDto extends zodDto(supportCloseSchema) {}

const notFound = () => new NotFoundException('Ticket not found');
const closed = () =>
  apiError(409, 'TICKET_CLOSED', 'This ticket is closed: open a new one to write again');
const stale = () => apiError(409, 'STALE', 'Someone changed this meanwhile: reload and try again');
const ticketLimit = () =>
  apiError(429, 'TICKET_LIMIT', `At most ${L.perDay} new tickets a day: try tomorrow`, {
    limit: L.perDay,
  });
/**
 * 422 (the owner's decision of 20 Dec 2026: 3 a ticket in all), with how many the ticket has when
 * it is the ticket that is full; more than 3 in one request says only the limit, as multer does.
 */
const screenshotLimit = (attached?: number) =>
  attached === undefined
    ? apiError(422, 'SCREENSHOT_LIMIT', `At most ${L.screenshots} screenshots a ticket`, {
        limit: L.screenshots,
      })
    : apiError(
        422,
        'SCREENSHOT_LIMIT',
        `At most ${L.screenshots} screenshots a ticket; this one has ${attached}`,
        { limit: L.screenshots, attached },
      );

/** Who may write to a ticket, re-checked in the transaction after a slow upload. */
const SUPPORT_ROLES: readonly Role[] = ['OWNER', 'ADMIN'];

/**
 * Support tickets, the institute's side (phase 2 item 7b, docs/plans/phase2.md → P2-7b;
 * docs/platform.md → Support tickets). The institute's OWNER and ADMIN open, read and reply to all
 * its tickets: one shared thread, each message with its writer's name, Jantrik's as "Jantrik
 * support" (the platform admin is never read here, P2-7b.5). Ordinary module code under RLS: the
 * platform answers through its own functions (P2-7b.1).
 *
 * Every time comes from the database's clock (`now()`, the transaction's start), as the platform's
 * replies do, so "a Jantrik reply after the institute last looked" compares one clock.
 *
 * Screenshots (the owner's decision of 20 Dec 2026): a new ticket and a reply may carry images, at
 * most SUPPORT_LIMITS.screenshots a ticket in all, counted under the ticket's row lock. Each is a
 * SUPPORT_SCREENSHOT stored file (re-encoded, on the institute's storage total) bound to its
 * message by support_ticket_screenshots, and read only through the ticket's own route. The two
 * routes are @OwnTransaction: the images are decoded holding no database connection.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
    private readonly transaction: RequestTransaction,
    private readonly uploads: ImageUploads,
    @Inject(FILE_STORE) private readonly files: FileStore,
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
   * POST /support/tickets (an @OwnTransaction route). With screenshots: a short transaction first
   * refuses a day already at its limit before anything is decoded; each image is re-encoded in
   * turn holding no database connection; then one transaction opens the ticket with them.
   */
  async openWith(
    input: CreateSupportTicketInput,
    uploads: readonly UploadedImage[],
  ): Promise<SupportTicketDetail> {
    // The role again in the transaction even without screenshots: a multipart body may have taken
    // up to a minute to arrive (review round 3).
    const roles = { roles: SUPPORT_ROLES };
    if (uploads.length === 0) return this.transaction.run(() => this.open(input, []), roles);
    await this.transaction.run(async () => {
      if ((await this.day()).today >= L.perDay) throw ticketLimit();
    }, roles);
    const images = await this.prepare(uploads);
    return this.transaction.run(() => this.open(input, images), roles);
  }

  /**
   * A new ticket with its first message (and its screenshots). Under the institute's advisory
   * lock: the number is the next one (from 1), and at most SUPPORT_LIMITS.perDay tickets a day,
   * the institute's own day, counted in the database inside this transaction (429 TICKET_LIMIT).
   */
  private async open(
    input: CreateSupportTicketInput,
    images: readonly PreparedImage[],
  ): Promise<SupportTicketDetail> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    const me = this.context.requirePrincipal().userId;
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`support-tickets:${tenantId}`}, 0))`;
    const day = await this.day();
    if (day.today >= L.perDay) throw ticketLimit();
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
    const message = await tx.supportTicketMessage.create({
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
    const screenshots = await this.attach(ticket.id, message.id, 0, images);
    await this.audit.record({
      entity: 'support_ticket',
      entityId: ticket.id,
      action: 'CREATE',
      newValues: {
        number,
        subject: input.subject,
        category: input.category,
        status: 'OPEN',
        ...(screenshots.length > 0 ? { screenshots } : {}),
      },
    });
    return this.detail(ticket.id);
  }

  /** Today's new tickets (the institute's own day), the last number and the database's time. */
  private async day(): Promise<{ today: number; last: number; now: Date }> {
    const [day] = await this.db.tx.$queryRaw<{ today: number; last: number; now: Date }[]>`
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
    return day;
  }

  /**
   * Each screenshot re-encoded in turn (ImageService decides by the bytes: PNG, JPEG or WebP;
   * anything else 422 IMAGE_INVALID), in no transaction. Each counts against the person's upload
   * limit, as every image does.
   */
  private async prepare(uploads: readonly UploadedImage[]): Promise<PreparedImage[]> {
    // multer stops a 4th file already (ScreenshotUploads); this holds without it.
    if (uploads.length > L.screenshots) throw screenshotLimit();
    const images: PreparedImage[] = [];
    for (const upload of uploads) {
      if (!upload.buffer?.length) {
        throw apiError(400, 'FILE_REQUIRED', 'A screenshot is empty', { field: 'screenshots' });
      }
      images.push(await this.uploads.prepare('SUPPORT_SCREENSHOT', upload));
    }
    return images;
  }

  /**
   * Stores the screenshots (413 STORAGE_FULL past the institute's total) and binds them to the
   * message, after the `attached` the ticket has: its ids, in order.
   */
  private async attach(
    ticketId: string,
    messageId: string,
    attached: number,
    images: readonly PreparedImage[],
  ): Promise<string[]> {
    const tenantId = this.context.requireTenantId();
    const ids: string[] = [];
    for (const [i, image] of images.entries()) {
      const stored = await this.uploads.store(image, null);
      await this.db.tx.supportTicketScreenshot.create({
        data: { tenantId, ticketId, messageId, position: attached + i + 1, fileId: stored.id },
        select: { id: true },
      });
      ids.push(stored.id);
    }
    return ids;
  }

  /** The ticket's screenshots; 422 SCREENSHOT_LIMIT when `adding` more would pass the limit. */
  private async room(id: string, adding: number): Promise<number> {
    const attached = await this.db.tx.supportTicketScreenshot.count({ where: { ticketId: id } });
    if (adding > 0 && attached + adding > L.screenshots) throw screenshotLimit(attached);
    return attached;
  }

  /** GET …/screenshots/:fileId: the file, only when it is attached to this ticket (else 404). */
  async screenshotFile(id: string, fileId: string): Promise<string> {
    const row = await this.db.tx.supportTicketScreenshot.findFirst({
      where: { ticketId: id, fileId },
      select: { fileId: true },
    });
    if (!row) throw new NotFoundException('Screenshot not found');
    return row.fileId;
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
    // At most SUPPORT_LIMITS.screenshots on the whole ticket.
    const shots = await tx.supportTicketScreenshot.findMany({
      where: { ticketId: id },
      orderBy: { position: 'asc' },
      select: { messageId: true, fileId: true },
    });
    const metas = shots.length > 0 ? await this.files.metaMany(shots.map((s) => s.fileId)) : [];
    const refs = new Map<string, FileRef>(
      metas.map((f) => [
        f.id,
        { id: f.id, mime: f.mime, sizeBytes: f.sizeBytes, width: f.width, height: f.height },
      ]),
    );
    const shotsOf = (messageId: string) =>
      shots.filter((s) => s.messageId === messageId).flatMap((s) => refs.get(s.fileId) ?? []);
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
          screenshots: shotsOf(m.id),
        };
      }),
      messageCount,
      screenshotCount: shots.length,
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
   * POST /support/tickets/:id/messages (an @OwnTransaction route). With screenshots: a short
   * transaction first refuses a ticket that is not this institute's (404), is closed (409) or has
   * no room left (422), before anything is decoded; then the images are re-encoded holding no
   * database connection, and the reply is written in one transaction that counts again under the
   * ticket's row lock (two replies at once never pass the limit together).
   */
  async replyWith(
    id: string,
    body: string,
    uploads: readonly UploadedImage[],
  ): Promise<SupportTicketDetail> {
    const roles = { roles: SUPPORT_ROLES };
    if (uploads.length === 0) return this.transaction.run(() => this.reply(id, body, []), roles);
    await this.transaction.run(async () => {
      const ticket = await this.db.tx.supportTicket.findFirst({
        where: { id },
        select: { status: true },
      });
      if (!ticket) throw notFound();
      if (!statusAfterInstituteReply(ticket.status)) throw closed();
      await this.room(id, uploads.length);
    }, roles);
    const images = await this.prepare(uploads);
    return this.transaction.run(() => this.reply(id, body, images), roles);
  }

  /**
   * The institute replies (P2-7b.4): it becomes Jantrik's turn (OPEN), a RESOLVED ticket reopens;
   * a CLOSED one takes no reply (409 TICKET_CLOSED: open a new ticket). Its screenshots, counted
   * under the row lock: 422 SCREENSHOT_LIMIT when they would pass the ticket's limit.
   */
  private async reply(
    id: string,
    body: string,
    images: readonly PreparedImage[],
  ): Promise<SupportTicketDetail> {
    const tx = this.db.tx;
    const ticket = await this.lock(id);
    const next = statusAfterInstituteReply(ticket.status);
    if (!next) throw closed();
    const attached = await this.room(id, images.length);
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
    const screenshots = await this.attach(id, message.id, attached, images);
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
      newValues: {
        ticketId: id,
        number: ticket.number,
        status: next,
        ...(screenshots.length > 0 ? { screenshots } : {}),
      },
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
 *
 * Opening and replying take JSON, or multipart/form-data with the same text fields and up to
 * SUPPORT_LIMITS.screenshots images in `screenshots` (each at most 5 MB).
 */
@Controller('support')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class SupportController {
  constructor(
    private readonly support: SupportService,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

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
  @OwnTransaction()
  @ScreenshotUploads()
  open(
    @Body() dto: CreateTicketDto,
    @UploadedFiles() screenshots: UploadedImage[] | undefined,
  ): Promise<SupportTicketDetail> {
    return this.support.openWith(dto, screenshots ?? []);
  }

  @Get('tickets/:id')
  detail(@Id() id: string): Promise<SupportTicketDetail> {
    return this.support.detail(id);
  }

  /**
   * A screenshot of the ticket, as stored (PNG or JPEG, its own type; helmet's nosniff on every
   * answer): only when attached to this ticket, else 404. No public address exists.
   */
  @Get('tickets/:id/screenshots/:fileId')
  async screenshot(
    @Id() id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    await sendStoredImage(this.files, await this.support.screenshotFile(id, fileId), req, res);
  }

  @Post('tickets/:id/messages')
  @AllowedWhenReadOnly()
  @OwnTransaction()
  @ScreenshotUploads()
  reply(
    @Id() id: string,
    @Body() dto: ReplyDto,
    @UploadedFiles() screenshots: UploadedImage[] | undefined,
  ): Promise<SupportTicketDetail> {
    return this.support.replyWith(id, dto.body, screenshots ?? []);
  }

  @Post('tickets/:id/close')
  @HttpCode(200)
  close(@Id() id: string, @Body() dto: CloseDto): Promise<SupportTicketDetail> {
    return this.support.close(id, dto.updatedAt);
  }
}

@Module({ controllers: [SupportController], providers: [SupportService] })
export class SupportModule {}
