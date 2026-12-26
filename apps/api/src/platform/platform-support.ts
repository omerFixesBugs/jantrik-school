import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  platformCloseTrialRequestSchema,
  platformSupportListQuerySchema,
  platformSupportReplySchema,
  platformSupportStatusSchema,
  platformTrialRequestQuerySchema,
  type PlatformSupportCount,
  type PlatformSupportListQuery,
  type PlatformSupportReplyInput,
  type PlatformSupportStatusInput,
  type PlatformSupportTicketDetail,
  type PlatformSupportTicketItem,
  type PlatformTrialRequest,
  type SupportAuthor,
  type SupportCategory,
  type SupportStatus,
  type TrialRequestStatus,
} from '@jantrik/shared';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { PlatformRoute } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { PlatformDb, supportDbError } from './platform-db.js';

class ListQueryDto extends zodDto(platformSupportListQuerySchema) {}
class ReplyDto extends zodDto(platformSupportReplySchema) {}
class StatusDto extends zodDto(platformSupportStatusSchema) {}
class TrialQueryDto extends zodDto(platformTrialRequestQuerySchema) {}
class CloseTrialDto extends zodDto(platformCloseTrialRequestSchema) {}

interface TicketRow {
  id: string;
  tenant_id: string;
  institute_name: string;
  institute_slug: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  last_message_at: Date;
  last_message_by: SupportAuthor;
  created_at: Date;
  closed_at: Date | null;
}

interface RawTicket extends Omit<
  PlatformSupportTicketDetail,
  'createdAt' | 'lastMessageAt' | 'closedAt' | 'updatedAt' | 'messages'
> {
  createdAt: string;
  lastMessageAt: string;
  closedAt: string | null;
  updatedAt: string;
  messages: (Omit<PlatformSupportTicketDetail['messages'][number], 'createdAt'> & {
    createdAt: string;
  })[];
}

interface TrialRow {
  id: string;
  tenant_id: string;
  institute_name: string;
  institute_slug: string;
  institute_status: string;
  module_key: string;
  status: TrialRequestStatus;
  requested_by_name: string | null;
  requested_by_name_bn: string | null;
  requested_at: Date;
  updated_at: Date;
  module_on: boolean;
  switched_since: boolean;
}

const iso = (v: string | Date) => new Date(v).toISOString();

/**
 * Support tickets and the trial-request inbox, Jantrik's side (phase 2 item 7b, P2-7b.2, P2-7b.8):
 * every institute's tickets and module trial requests, through the platform functions only (one
 * each), never an institute's context. The platform reads a ticket's subject and messages (the
 * institute wrote them to Jantrik on purpose, P2-7b.3) and the institute's name, link name and
 * status; nothing else. Each write is audited in both logs by its function.
 */
@Injectable()
export class PlatformSupportService {
  constructor(private readonly db: PlatformDb) {}

  async list(q: PlatformSupportListQuery): Promise<PlatformSupportTicketItem[]> {
    const rows = await this.db.tx.$queryRaw<TicketRow[]>`
      SELECT * FROM platform_list_support_tickets(${q.status ?? null}, ${q.category ?? null},
        ${q.institute ?? null}::uuid, ${q.after ?? null}::timestamptz, ${q.afterId ?? null}::uuid,
        ${q.limit}::int)`.catch(supportDbError);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      subject: r.subject,
      category: r.category,
      status: r.status,
      createdAt: r.created_at.toISOString(),
      lastMessageAt: r.last_message_at.toISOString(),
      lastMessageBy: r.last_message_by,
      closedAt: r.closed_at?.toISOString() ?? null,
      institute: { id: r.tenant_id, name: r.institute_name, slug: r.institute_slug },
    }));
  }

  async count(): Promise<PlatformSupportCount> {
    const [row] = await this.db.tx.$queryRaw<{ n: number }[]>`
      SELECT platform_support_open_count() AS n`.catch(supportDbError);
    return { open: row?.n ?? 0 };
  }

  async detail(id: string): Promise<PlatformSupportTicketDetail> {
    const [row] = await this.db.tx.$queryRaw<{ v: RawTicket }[]>`
      SELECT platform_get_support_ticket(${id}::uuid) AS v`.catch(supportDbError);
    const v = row!.v;
    return {
      ...v,
      createdAt: iso(v.createdAt),
      lastMessageAt: iso(v.lastMessageAt),
      closedAt: v.closedAt ? iso(v.closedAt) : null,
      updatedAt: iso(v.updatedAt),
      messageCount: Number(v.messageCount),
      messages: v.messages.map((m) => ({ ...m, createdAt: iso(m.createdAt) })),
    };
  }

  /**
   * Jantrik's reply: WAITING (the institute's turn) unless the admin chooses RESOLVED; only on the
   * ticket as the page showed it (`updatedAt`, 409 STALE), so a message the institute wrote since
   * is never resolved unseen or taken off Jantrik's queue.
   */
  async reply(
    id: string,
    input: PlatformSupportReplyInput,
    ip: string,
  ): Promise<PlatformSupportTicketDetail> {
    await this.db.tx.$queryRaw`
      SELECT platform_reply_support_ticket(${id}::uuid, ${input.body}, ${input.status},
        ${input.updatedAt}::timestamptz, ${ip})::text AS id`.catch(supportDbError);
    return this.detail(id);
  }

  /** A status change on the ticket as the page showed it (`updatedAt`, 409 STALE). */
  async setStatus(id: string, input: PlatformSupportStatusInput, ip: string) {
    await this.db.tx.$queryRaw`
      SELECT platform_set_support_ticket_status(${id}::uuid, ${input.status},
        ${input.updatedAt}::timestamptz, ${ip}) AS changed`.catch(supportDbError);
    return this.detail(id);
  }

  async trialRequests(
    q: z.output<typeof platformTrialRequestQuerySchema>,
  ): Promise<PlatformTrialRequest[]> {
    const rows = await this.db.tx.$queryRaw<TrialRow[]>`
      SELECT * FROM platform_list_trial_requests(${q.status}, ${q.after ?? null}::timestamptz,
        ${q.afterId ?? null}::uuid, ${q.limit}::int)`.catch(supportDbError);
    return rows.map((r) => ({
      id: r.id,
      institute: {
        id: r.tenant_id,
        name: r.institute_name,
        slug: r.institute_slug,
        status: r.institute_status,
      },
      module: r.module_key,
      status: r.status,
      // The institute's staff profile of who asked (never the global users row).
      requestedBy: staffName(r.requested_by_name, r.requested_by_name_bn),
      requestedAt: r.requested_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
      moduleOn: r.module_on,
      switchedSince: r.switched_since,
    }));
  }

  /**
   * One screenshot of a ticket (the owner's decision of 20 Dec 2026), through
   * platform_get_support_screenshot only: its bytes when the file is attached to a message of this
   * ticket, else 404 (any other file of any institute). The function writes the view to the
   * platform's audit log in this transaction, before anything is sent.
   */
  async screenshot(
    id: string,
    fileId: string,
    ip: string,
  ): Promise<{ mime: string; bytes: Buffer }> {
    const [row] = await this.db.tx.$queryRaw<{ mime: string; bytes: Uint8Array }[]>`
      SELECT * FROM platform_get_support_screenshot(${id}::uuid, ${fileId}::uuid, ${ip})`.catch(
      supportDbError,
    );
    return { mime: row!.mime, bytes: Buffer.from(row!.bytes) };
  }

  /** Closes a request with a note; it never switches the module (P2-7b.8). */
  async closeTrialRequest(id: string, note: string, ip: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT platform_close_trial_request(${id}::uuid, ${note}, ${ip})`.catch(supportDbError);
  }
}

const staffName = (name: string | null, nameBn: string | null) => ({ name, nameBn });

const ipOf = (req: Request) => req.ip ?? 'unknown';
const Id = () => Param('id', ParseUUIDPipe);

@Controller('platform')
@PlatformRoute()
export class PlatformSupportController {
  constructor(private readonly support: PlatformSupportService) {}

  @Get('support/tickets')
  list(@Query() q: ListQueryDto): Promise<PlatformSupportTicketItem[]> {
    return this.support.list(q);
  }

  /** The platform nav's count: OPEN tickets (Jantrik's turn). */
  @Get('support/count')
  count(): Promise<PlatformSupportCount> {
    return this.support.count();
  }

  @Get('support/tickets/:id')
  detail(@Id() id: string): Promise<PlatformSupportTicketDetail> {
    return this.support.detail(id);
  }

  /**
   * A screenshot as stored (PNG or JPEG, its own type; helmet's nosniff on every answer), never
   * kept by the browser (`no-store`): each view is audited. Sent once the audit entry committed
   * (the platform interceptor returns the value after its transaction).
   */
  @Get('support/tickets/:id/screenshots/:fileId')
  async screenshot(
    @Id() id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const shot = await this.support.screenshot(id, fileId, ipOf(req));
    res.type(shot.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(shot.bytes, { length: shot.bytes.length });
  }

  @Post('support/tickets/:id/messages')
  reply(
    @Id() id: string,
    @Body() dto: ReplyDto,
    @Req() req: Request,
  ): Promise<PlatformSupportTicketDetail> {
    return this.support.reply(id, dto, ipOf(req));
  }

  @Post('support/tickets/:id/status')
  @HttpCode(200)
  setStatus(
    @Id() id: string,
    @Body() dto: StatusDto,
    @Req() req: Request,
  ): Promise<PlatformSupportTicketDetail> {
    return this.support.setStatus(id, dto, ipOf(req));
  }

  @Get('trial-requests')
  trialRequests(@Query() q: TrialQueryDto): Promise<PlatformTrialRequest[]> {
    return this.support.trialRequests(q);
  }

  @Post('trial-requests/:id/close')
  @HttpCode(204)
  closeTrialRequest(
    @Id() id: string,
    @Body() dto: CloseTrialDto,
    @Req() req: Request,
  ): Promise<void> {
    return this.support.closeTrialRequest(id, dto.note, ipOf(req));
  }
}
