import type { Prisma, TenantTx } from '@jantrik/db';
import {
  dateFromDb,
  dateToDb,
  maskPhone,
  monthOfDate,
  type ChandaDonorRef,
  type CollectorRef,
  type Month,
  type PledgeShape,
} from '@jantrik/shared';
import { staffNames } from '../staff/staff.module.js';

/**
 * Monthly chanda's reads (build program item 6), shared by the donations service (a chanda
 * donation, a donor's dues) and the chanda service: months as `YYYY-MM` (the database holds the
 * 1st), a pledge's shape for the shared month rules, what live donations paid per month.
 */

/** The month of a `date` column. */
export const monthOf = (d: Date): Month => monthOfDate(dateFromDb(d));
/** A month as its `date` column holds it (the 1st). */
export const monthToDb = (m: Month): Date => dateToDb(`${m}-01`);

export const pledgeInclude = {
  terms: { orderBy: { version: 'asc' } },
  donor: true,
  fund: true,
  collector: true,
} satisfies Prisma.DonorPledgeInclude;
export type PledgeRow = Prisma.DonorPledgeGetPayload<{ include: typeof pledgeInclude }>;
type CollectorRow = Prisma.DonationCollectorGetPayload<object>;

/** What the shared month rules need of a pledge. */
export function shapeOf(p: {
  firstMonth: Date;
  lastMonth: Date | null;
  terms: { version: number; fromMonth: Date; amountPaisa: number | null }[];
}): PledgeShape {
  return {
    firstMonth: monthOf(p.firstMonth),
    lastMonth: p.lastMonth ? monthOf(p.lastMonth) : null,
    terms: p.terms.map((t) => ({
      version: t.version,
      fromMonth: monthOf(t.fromMonth),
      amountPaisa: t.amountPaisa,
    })),
  };
}

/** Whether a pledge has ended by the current month (its last month passed, or it has no months). */
export function pledgeEnded(p: { firstMonth: Date; lastMonth: Date | null }, current: Month) {
  if (!p.lastMonth) return false;
  const last = monthOf(p.lastMonth);
  return last < current || last < monthOf(p.firstMonth);
}

/** What live donations paid towards each month of each pledge (a void's months never count). */
export async function paidByPledge(
  tx: TenantTx,
  pledgeIds: string[],
): Promise<Map<string, Map<Month, number>>> {
  const out = new Map<string, Map<Month, number>>();
  if (pledgeIds.length === 0) return out;
  const rows = await tx.donorPledgeAllocation.groupBy({
    by: ['pledgeId', 'month'],
    where: { pledgeId: { in: pledgeIds }, donation: { status: 'ACTIVE' } },
    _sum: { amountPaisa: true },
  });
  for (const r of rows) {
    const months = out.get(r.pledgeId) ?? new Map<Month, number>();
    months.set(monthOf(r.month), r._sum.amountPaisa ?? 0);
    out.set(r.pledgeId, months);
  }
  return out;
}

/** Collectors as lists show them: a staff member's institute name, or the typed name. */
export async function collectorRefs(
  tx: TenantTx,
  rows: CollectorRow[],
): Promise<Map<string, CollectorRef>> {
  const names = await staffNames(
    tx,
    rows.flatMap((c) => (c.userId ? [c.userId] : [])),
  );
  return new Map(
    rows.map((c) => [
      c.id,
      {
        id: c.id,
        name: c.userId ? (names.get(c.userId)?.name ?? '') : (c.name ?? ''),
        nameBn: c.userId ? (names.get(c.userId)?.nameBn ?? null) : null,
        isActive: c.isActive,
      },
    ]),
  );
}

/** A donor on chanda lists: the phone masked for an accountant (MD-9, MD-25). */
export const donorRef = (
  d: { id: string; name: string; phone: string | null },
  manages: boolean,
): ChandaDonorRef => ({
  id: d.id,
  name: d.name,
  phone: d.phone ? (manages ? d.phone : maskPhone(d.phone)) : null,
});
