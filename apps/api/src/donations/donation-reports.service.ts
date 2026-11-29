import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DONATION_METHODS,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  toCsv,
  todayIn,
  type DonationClosing,
  type DonationClosingCollector,
  type FundStatement,
  type FundStatementEntry,
  type IsoDate,
} from '@jantrik/shared';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { DonationsService, fundRef } from './donations.service.js';

const taka = (paisa: number) => (paisa / 100).toFixed(2);
const DAY_MS = 86_400_000;

/**
 * Donation reports (docs/donations.md → Reports): a fund's statement (and its CSV) and the daily
 * closing. Balances count live entries only (donation_fund_balance), so a statement's closing
 * balance for a period ending today is the fund's balance.
 */
@Injectable()
export class DonationReportsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly donations: DonationsService,
  ) {}

  /** The opening balance (everything live dated before `from`), the period's entries, the close. */
  async statement(fundId: string, from: IsoDate, to: IsoDate): Promise<FundStatement> {
    const tx = this.db.tx;
    const fund = await tx.donationFund.findUnique({ where: { id: fundId } });
    if (!fund) throw new NotFoundException('Fund not found');
    const range = { gte: dateToDb(from), lte: dateToDb(to) };
    const [[opening], donations, disbursements, transfers] = await Promise.all([
      tx.$queryRaw<{ opening: bigint }[]>`
        SELECT coalesce((SELECT sum(amount_paisa) FROM public.donations
                         WHERE fund_id = ${fundId}::uuid AND status = 'ACTIVE'
                           AND received_on < ${from}::date), 0)
             - coalesce((SELECT sum(amount_paisa) FROM public.fund_disbursements
                         WHERE fund_id = ${fundId}::uuid AND status = 'ACTIVE'
                           AND paid_on < ${from}::date), 0)
             + coalesce((SELECT sum(amount_paisa) FROM public.fund_transfers
                         WHERE to_fund_id = ${fundId}::uuid AND status = 'ACTIVE'
                           AND transferred_on < ${from}::date), 0)
             - coalesce((SELECT sum(amount_paisa) FROM public.fund_transfers
                         WHERE from_fund_id = ${fundId}::uuid AND status = 'ACTIVE'
                           AND transferred_on < ${from}::date), 0) AS opening`,
      tx.donation.findMany({
        where: { fundId, receivedOn: range },
        include: { donor: { select: { name: true } } },
      }),
      tx.fundDisbursement.findMany({
        where: { fundId, paidOn: range },
        include: { student: { select: { nameBn: true, nameEn: true, studentCode: true } } },
      }),
      tx.fundTransfer.findMany({
        where: { transferredOn: range, OR: [{ fromFundId: fundId }, { toFundId: fundId }] },
        include: {
          fromFund: { select: { nameBn: true } },
          toFund: { select: { nameBn: true } },
        },
      }),
    ]);
    const entries: (FundStatementEntry & { at: number })[] = [
      ...donations.map((d) => ({
        kind: 'DONATION' as const,
        id: d.id,
        date: dateFromDb(d.receivedOn),
        label: donationReceiptNumber(fund.receiptPrefix, d.receiptYear, d.receiptNo),
        party: d.donor?.name ?? null,
        amountPaisa: d.amountPaisa,
        signedPaisa: d.amountPaisa,
        status: d.status,
        voidReason: d.voidReason,
        at: d.createdAt.getTime(),
      })),
      ...disbursements.map((d) => ({
        kind: 'DISBURSEMENT' as const,
        id: d.id,
        date: dateFromDb(d.paidOn),
        label: d.purpose,
        party: d.student
          ? (d.student.nameBn ?? d.student.nameEn ?? d.student.studentCode)
          : d.beneficiaryName,
        amountPaisa: d.amountPaisa,
        signedPaisa: -d.amountPaisa,
        status: d.status,
        voidReason: d.voidReason,
        at: d.createdAt.getTime(),
      })),
      ...transfers.map((t) => {
        const incoming = t.toFundId === fundId;
        return {
          kind: incoming ? ('TRANSFER_IN' as const) : ('TRANSFER_OUT' as const),
          id: t.id,
          date: dateFromDb(t.transferredOn),
          label: t.reason,
          party: incoming ? t.fromFund.nameBn : t.toFund.nameBn,
          amountPaisa: t.amountPaisa,
          signedPaisa: incoming ? t.amountPaisa : -t.amountPaisa,
          status: t.status,
          voidReason: t.voidReason,
          at: t.createdAt.getTime(),
        };
      }),
    ].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
    const live = entries.filter((e) => e.status === 'ACTIVE');
    const inPaisa = live.filter((e) => e.signedPaisa > 0).reduce((s, e) => s + e.amountPaisa, 0);
    const outPaisa = live.filter((e) => e.signedPaisa < 0).reduce((s, e) => s + e.amountPaisa, 0);
    const openingPaisa = Number(opening!.opening);
    return {
      fund: fundRef(fund),
      from,
      to,
      openingPaisa,
      inPaisa,
      outPaisa,
      closingPaisa: openingPaisa + inPaisa - outPaisa,
      entries: entries.map(({ at: _at, ...e }) => e),
    };
  }

  /** The statement as CSV: BOM, ASCII digits, formula-safe cells (toCsv). */
  async statementCsv(
    fundId: string,
    from: IsoDate,
    to: IsoDate,
    locale: 'bn' | 'en',
  ): Promise<{ filename: string; csv: string }> {
    const st = await this.statement(fundId, from, to);
    const bn = locale === 'bn';
    const kinds: Record<FundStatementEntry['kind'], string> = bn
      ? {
          DONATION: 'দান',
          DISBURSEMENT: 'ব্যয়',
          TRANSFER_IN: 'স্থানান্তর (আসা)',
          TRANSFER_OUT: 'স্থানান্তর (যাওয়া)',
        }
      : {
          DONATION: 'Donation',
          DISBURSEMENT: 'Disbursement',
          TRANSFER_IN: 'Transfer in',
          TRANSFER_OUT: 'Transfer out',
        };
    const header = bn
      ? ['তারিখ', 'ধরন', 'রসিদ / উদ্দেশ্য', 'কার', 'জমা', 'খরচ', 'অবস্থা', 'বাতিলের কারণ']
      : ['Date', 'Kind', 'Receipt / purpose', 'Party', 'In', 'Out', 'Status', 'Void reason'];
    const status = (s: string) => (s === 'VOID' ? (bn ? 'বাতিল' : 'Void') : bn ? 'বহাল' : 'Live');
    const rows = st.entries.map((e) => [
      e.date,
      kinds[e.kind],
      e.label,
      e.party ?? '',
      e.signedPaisa > 0 ? taka(e.amountPaisa) : '',
      e.signedPaisa < 0 ? taka(e.amountPaisa) : '',
      status(e.status),
      e.voidReason ?? '',
    ]);
    const name = bn ? st.fund.nameBn : (st.fund.nameEn ?? st.fund.nameBn);
    return {
      filename: `fund-${st.fund.receiptPrefix}-${from}-${to}.csv`,
      csv: toCsv([
        [name, `${from} – ${to}`],
        [bn ? 'প্রারম্ভিক জের' : 'Opening balance', '', '', '', taka(st.openingPaisa)],
        header,
        ...rows,
        [bn ? 'মোট' : 'Total', '', '', '', taka(st.inPaisa), taka(st.outPaisa)],
        [bn ? 'সমাপনী জের' : 'Closing balance', '', '', '', taka(st.closingPaisa)],
      ]),
    };
  }

  /**
   * One day per collector (as fees' closing): a donation counts on the day it was recorded; a
   * void is deducted on the day it is made, so a closed day never changes. An accountant sees
   * their own closing only.
   */
  async closing(query: { date?: IsoDate; collectorId?: string }): Promise<DonationClosing> {
    const tx = this.db.tx;
    const me = this.context.requirePrincipal();
    const manages = await this.donations.manages();
    if (!manages && query.collectorId && query.collectorId !== me.userId) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'OWN_CLOSING_ONLY',
        message: 'You can see your own closing only',
      });
    }
    const collectorId = manages ? query.collectorId : me.userId;
    const { today, timezone } = await this.donations.today();
    const date = query.date ?? today;
    const who = collectorId ? { collectedById: collectorId } : {};
    const day = dateToDb(date).getTime();
    const fundSelect = { select: { id: true, nameBn: true, nameEn: true, receiptPrefix: true } };
    const [recorded, voidedNear] = await Promise.all([
      tx.donation.findMany({
        where: { receivedOn: dateToDb(date), ...who },
        include: { fund: fundSelect },
        orderBy: [{ createdAt: 'asc' }],
      }),
      tx.donation.findMany({
        where: {
          status: 'VOID',
          voidedAt: { gte: new Date(day - DAY_MS), lt: new Date(day + 2 * DAY_MS) },
          ...who,
        },
        include: { fund: fundSelect },
      }),
    ]);
    const voided = voidedNear.filter((d) => todayIn(timezone, d.voidedAt!) === date);
    const ids = [...new Set([...recorded, ...voided].map((d) => d.collectedById))];
    const names = await staffNames(tx, ids);
    const sum = (rows: { amountPaisa: number }[]) => rows.reduce((s, r) => s + r.amountPaisa, 0);
    const collectors: DonationClosingCollector[] = ids.map((id) => {
      const mine = recorded.filter((d) => d.collectedById === id);
      const voids = voided.filter((d) => d.collectedById === id);
      const funds = new Map<string, (typeof recorded)[number]['fund']>();
      for (const d of [...mine, ...voids]) funds.set(d.fund.id, d.fund);
      return {
        collector: staffRef(names, id),
        collected: { count: mine.length, amountPaisa: sum(mine) },
        voided: voids.map((d) => ({
          id: d.id,
          receiptNumber: donationReceiptNumber(d.fund.receiptPrefix, d.receiptYear, d.receiptNo),
          amountPaisa: d.amountPaisa,
          reason: d.voidReason!,
        })),
        byMethod: DONATION_METHODS.map((method) => ({
          method,
          count: mine.filter((d) => d.method === method).length,
          amountPaisa:
            sum(mine.filter((d) => d.method === method)) -
            sum(voids.filter((d) => d.method === method)),
        })).filter((m) => m.count > 0 || m.amountPaisa !== 0),
        byFund: [...funds.values()].map((f) => ({
          fundId: f.id,
          nameBn: f.nameBn,
          nameEn: f.nameEn,
          amountPaisa:
            sum(mine.filter((d) => d.fundId === f.id)) -
            sum(voids.filter((d) => d.fundId === f.id)),
        })),
        netPaisa: sum(mine) - sum(voids),
        cashInHandPaisa:
          sum(mine.filter((d) => d.method === 'CASH')) -
          sum(voids.filter((d) => d.method === 'CASH')),
      };
    });
    const collected = collectors.reduce((s, c) => s + c.collected.amountPaisa, 0);
    const net = collectors.reduce((s, c) => s + c.netPaisa, 0);
    return {
      date,
      collectors,
      total: {
        collectedPaisa: collected,
        voidedPaisa: collected - net,
        netPaisa: net,
        cashInHandPaisa: collectors.reduce((s, c) => s + c.cashInHandPaisa, 0),
      },
    };
  }
}
