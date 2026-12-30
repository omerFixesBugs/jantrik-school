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
} from '@nestjs/common';
import {
  invoiceReference,
  platformApproveClaimSchema,
  platformPaymentClaimQuerySchema,
  platformRejectClaimSchema,
  type IsoDate,
  type PaymentClaimStatus,
  type PlatformPaymentClaim,
  type PlatformPaymentClaimDecision,
  type PlatformPaymentClaimPage,
} from '@jantrik/shared';
import type { Request } from 'express';
import type { z } from 'zod';
import { PlatformRoute } from '../common/decorators.js';
import { zodDto } from '../common/zod.js';
import { PlatformDb, platformDbError } from './platform-db.js';

class ClaimQueryDto extends zodDto(platformPaymentClaimQuerySchema) {}
class ApproveDto extends zodDto(platformApproveClaimSchema) {}
class RejectDto extends zodDto(platformRejectClaimSchema) {}

interface ClaimRow {
  id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_slug: string;
  invoice_id: string;
  period_start: Date;
  period_end: Date;
  invoice_status: PlatformPaymentClaim['invoice']['status'];
  total_paisa: number;
  paid_paisa: number;
  amount_paisa: number;
  trx_id: string;
  sender_number: string;
  status: PaymentClaimStatus;
  reject_reason: string | null;
  created_at: Date;
  claimed_by_name: string | null;
  claimed_by_name_bn: string | null;
  claimed_by_phone: string | null;
  decided_at: Date | null;
  decided_by_name: string | null;
  payment_id: string | null;
  total: bigint;
}

const isoDate = (d: Date): IsoDate => d.toISOString().slice(0, 10) as IsoDate;

/**
 * "Payments to check" (self-serve step 5b, docs/plans/self-serve-saas.md → "Part 4 as built:
 * paying by bKash, checked by hand (5b)", SS-5b.7 to SS-5b.10): the owners' bKash claims, checked
 * by hand by any platform admin with a session (the platform has no finer permissions). Approving
 * records the payment through the same SQL as the payment form (`billing_record_payment`), which
 * lifts a lapsed trial once its first invoice is paid; rejecting keeps the row with its reason.
 * Everything goes through the platform functions, which lock, check and audit on both sides.
 */
@Injectable()
export class PlatformPaymentClaimsService {
  constructor(private readonly db: PlatformDb) {}

  async list(
    q: z.output<typeof platformPaymentClaimQuerySchema>,
  ): Promise<PlatformPaymentClaimPage> {
    const status = q.status === 'ALL' ? null : q.status;
    const query = (offset: number, limit: number) => this.db.tx.$queryRaw<ClaimRow[]>`
      SELECT * FROM platform_list_payment_claims(${status}, ${offset}::int, ${limit}::int)`;
    const rows = await query((q.page - 1) * q.pageSize, q.pageSize);
    const total = rows[0]?.total ?? (q.page > 1 ? ((await query(0, 1))[0]?.total ?? 0n) : 0n);
    return {
      items: rows.map((r): PlatformPaymentClaim => ({
        id: r.id,
        tenant: { id: r.tenant_id, name: r.tenant_name, slug: r.tenant_slug },
        invoice: {
          id: r.invoice_id,
          reference: invoiceReference(r.invoice_id),
          periodStart: isoDate(r.period_start),
          periodEnd: isoDate(r.period_end),
          status: r.invoice_status,
          totalPaisa: r.total_paisa,
          paidPaisa: r.paid_paisa,
        },
        amountPaisa: r.amount_paisa,
        trxId: r.trx_id,
        senderNumber: r.sender_number,
        status: r.status,
        rejectReason: r.reject_reason,
        createdAt: r.created_at.toISOString(),
        claimedBy:
          r.claimed_by_name === null
            ? null
            : { name: r.claimed_by_name, nameBn: r.claimed_by_name_bn, phone: r.claimed_by_phone },
        decidedAt: r.decided_at?.toISOString() ?? null,
        decidedBy: r.decided_by_name,
        paymentId: r.payment_id,
      })),
      total: Number(total),
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  /** SS-5b.8: the payment of the amount the admin confirms; 409 CLAIM_DECIDED once decided. */
  async approve(
    id: string,
    amountPaisa: number,
    ip: string,
  ): Promise<PlatformPaymentClaimDecision> {
    const [row] = await this.db.tx.$queryRaw<{ payment: string }[]>`
      SELECT platform_approve_payment_claim(${id}::uuid, ${amountPaisa}::int, ${ip})::text AS payment`.catch(
      platformDbError,
    );
    return { id, status: 'APPROVED', paymentId: row!.payment };
  }

  /** SS-5b.10: a reason of 3 to 500 characters, shown to the owner; the TrxID is free again. */
  async reject(id: string, reason: string, ip: string): Promise<PlatformPaymentClaimDecision> {
    await this.db.tx.$executeRaw`
      SELECT platform_reject_payment_claim(${id}::uuid, ${reason}, ${ip})`.catch(platformDbError);
    return { id, status: 'REJECTED', paymentId: null };
  }
}

const ipOf = (req: Request) => req.ip ?? 'unknown';

@Controller('platform/payment-claims')
@PlatformRoute()
export class PlatformPaymentClaimsController {
  constructor(private readonly claims: PlatformPaymentClaimsService) {}

  @Get()
  list(@Query() q: ClaimQueryDto): Promise<PlatformPaymentClaimPage> {
    return this.claims.list(q);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApproveDto,
    @Req() req: Request,
  ): Promise<PlatformPaymentClaimDecision> {
    return this.claims.approve(id, dto.amountPaisa, ipOf(req));
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectDto,
    @Req() req: Request,
  ): Promise<PlatformPaymentClaimDecision> {
    return this.claims.reject(id, dto.reason, ipOf(req));
  }
}
