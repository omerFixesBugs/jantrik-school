import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  addDays,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  monthOfDate,
  pledgeDues,
  spreadChanda,
  type createDonationSchema,
  type DonationReceipt,
  type IsoDate,
  type Month,
} from '@jantrik/shared';
import type { z } from 'zod';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import {
  monthOf,
  monthToDb,
  paidByPledge,
  pledgeEnded,
  pledgeInclude,
  shapeOf,
  type PledgeRow,
} from './chanda-data.js';

type DonationInput = z.output<typeof createDonationSchema>;
type BookRow = Prisma.DonationReceiptBookGetPayload<object>;

/** How far back a leaf's own date may be (DC-4: information only, never the donation's date). */
const LEAF_DATE_SPAN_DAYS = 365;

/** What a chanda donation pays and the paper leaf it was written on, decided under their locks. */
export interface ChandaPlan {
  pledgeId: string | null;
  months: { month: Month; amountPaisa: number }[];
  leaf: { bookId: string; bookNo: string; leafNo: number; paperDate: IsoDate | null } | null;
}

/** A leaf already recorded (used or cancelled): 409 LEAF_USED, saying how. */
export function leafUsed(leaf: {
  status: 'USED' | 'CANCELLED';
  reason: string | null;
  donation: { fund: { receiptPrefix: string }; receiptYear: number; receiptNo: number } | null;
}) {
  return apiError(409, 'LEAF_USED', 'This leaf is already recorded', {
    status: leaf.status,
    receiptNumber: leaf.donation
      ? donationReceiptNumber(
          leaf.donation.fund.receiptPrefix,
          leaf.donation.receiptYear,
          leaf.donation.receiptNo,
        )
      : null,
    reason: leaf.reason,
  });
}

/**
 * A donation's monthly chanda and paper leaf (build program item 6, docs/donations.md → Monthly
 * chanda), inside DonationsService.record: the donation itself is written as ever (receipt
 * numbers, MD-29, TrxIDs, restricted funds, closing, audit and 3b's posting unchanged); this adds,
 * in the same transaction, which months of the pledge it pays and the leaf it was written on.
 *
 * Locks, after 2a's (request id, TrxID, the fund FOR SHARE) and before the receipt counter: the
 * pledge's row, written (`updated_at = updated_at`), so two payments of one pledge wait for each
 * other and the second sees the first's months; then the book's row, written, so a leaf is
 * checked and used by one request at a time. The database's triggers take the same locks and
 * refuse the same (migration 20261207400000_donor_chanda).
 */
@Injectable()
export class ChandaPayments {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
  ) {}

  /** Lock step 4: the pledge's row, written; null when it is not this institute's. */
  async lockPledge(id: string): Promise<PledgeRow | null> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      UPDATE public.donor_pledges SET updated_at = updated_at
      WHERE id = ${id}::uuid RETURNING id::text`;
    if (rows.length !== 1) return null;
    return this.db.tx.donorPledge.findUnique({ where: { id }, include: pledgeInclude });
  }

  /** Lock step 5: the receipt book's row, written; null when it is not this institute's. */
  async lockBook(id: string): Promise<BookRow | null> {
    const rows = await this.db.tx.$queryRaw<{ id: string }[]>`
      UPDATE public.donation_receipt_books SET updated_at = updated_at
      WHERE id = ${id}::uuid RETURNING id::text`;
    if (rows.length !== 1) return null;
    return this.db.tx.donationReceiptBook.findUnique({ where: { id } });
  }

  /**
   * Which months the chanda pays (oldest with something left first, or from the month the donor
   * names, DC-9) and the leaf, checked under their locks. Called after the fund's FOR SHARE and
   * before the receipt number.
   */
  async plan(input: DonationInput, today: IsoDate): Promise<ChandaPlan> {
    const tx = this.db.tx;
    let months: ChandaPlan['months'] = [];
    if (input.pledgeId) {
      const pledge = await this.lockPledge(input.pledgeId);
      if (!pledge) throw new NotFoundException('Pledge not found');
      if (pledge.fundId !== input.fundId || pledge.donorId !== (input.donorId ?? null)) {
        throw apiError(
          422,
          'PLEDGE_MISMATCH',
          'Chanda is a donation of the pledge’s donor into its fund',
          { donorId: pledge.donorId, fundId: pledge.fundId },
        );
      }
      const paid = (await paidByPledge(tx, [pledge.id])).get(pledge.id) ?? new Map();
      const spread = spreadChanda(
        shapeOf(pledge),
        paid,
        input.amountPaisa,
        monthOfDate(today),
        input.chandaFrom ?? null,
      );
      if (spread.leftoverPaisa > 0 || spread.months.length === 0) {
        throw apiError(422, 'CHANDA_TOO_MUCH', 'More than the pledge’s months can take now', {
          maxPaisa: spread.maxPaisa,
        });
      }
      months = spread.months;
    }
    let leaf: ChandaPlan['leaf'] = null;
    if (input.paperLeaf) {
      const { bookId, leafNo } = input.paperLeaf;
      const book = await this.lockBook(bookId);
      if (!book) throw new NotFoundException('Receipt book not found');
      if (leafNo < book.firstLeaf || leafNo > book.lastLeaf) {
        throw apiError(422, 'LEAF_RANGE', 'This leaf is not in this book', {
          firstLeaf: book.firstLeaf,
          lastLeaf: book.lastLeaf,
        });
      }
      if ((await tx.donationBookIssue.count({ where: { bookId: book.id } })) === 0) {
        throw apiError(422, 'BOOK_NOT_ISSUED', 'This book was never issued to a collector');
      }
      if (book.fundId && book.fundId !== input.fundId) {
        throw apiError(422, 'BOOK_FUND', 'This book is for another fund', { fundId: book.fundId });
      }
      const taken = await tx.donationBookLeaf.findFirst({
        where: { bookId: book.id, leafNo },
        include: { donation: { include: { fund: true } } },
      });
      if (taken) throw leafUsed(taken);
      const paperDate = input.paperLeaf.paperDate ?? null;
      if (paperDate && (paperDate > today || paperDate < addDays(today, -LEAF_DATE_SPAN_DAYS))) {
        throw apiError(422, 'LEAF_DATE', 'A leaf is dated today or within the last year');
      }
      leaf = { bookId: book.id, bookNo: book.bookNo, leafNo, paperDate };
    }
    return { pledgeId: input.pledgeId ?? null, months, leaf };
  }

  /** Right after the donation's row (before any other receipt number): its months and leaf. */
  async write(donationId: string, plan: ChandaPlan): Promise<void> {
    const tx = this.db.tx;
    const tenantId = this.context.requireTenantId();
    if (plan.pledgeId && plan.months.length > 0) {
      await tx.donorPledgeAllocation.createMany({
        data: plan.months.map((m) => ({
          tenantId,
          donationId,
          pledgeId: plan.pledgeId!,
          month: monthToDb(m.month),
          amountPaisa: m.amountPaisa,
        })),
      });
    }
    if (plan.leaf) {
      await tx.donationBookLeaf.create({
        data: {
          tenantId,
          bookId: plan.leaf.bookId,
          leafNo: plan.leaf.leafNo,
          status: 'USED',
          donationId,
          paperDate: plan.leaf.paperDate ? dateToDb(plan.leaf.paperDate) : null,
          recordedById: this.context.requirePrincipal().userId,
        },
      });
    }
  }

  /** What a donation was for, as recorded: its pledge's months and its leaf (void ones too). */
  async receiptParts(
    donationIds: string[],
  ): Promise<Map<string, Pick<DonationReceipt, 'chanda' | 'paperLeaf'>>> {
    const tx = this.db.tx;
    const [allocations, leaves] = await Promise.all([
      tx.donorPledgeAllocation.findMany({
        where: { donationId: { in: donationIds } },
        orderBy: [{ month: 'asc' }],
      }),
      tx.donationBookLeaf.findMany({
        where: { donationId: { in: donationIds } },
        include: { book: { select: { bookNo: true } } },
      }),
    ]);
    const out = new Map<string, Pick<DonationReceipt, 'chanda' | 'paperLeaf'>>();
    for (const id of donationIds) {
      const mine = allocations.filter((a) => a.donationId === id);
      const leaf = leaves.find((l) => l.donationId === id);
      out.set(id, {
        chanda:
          mine.length > 0
            ? {
                pledgeId: mine[0]!.pledgeId,
                months: mine.map((a) => ({ month: monthOf(a.month), amountPaisa: a.amountPaisa })),
              }
            : null,
        paperLeaf: leaf
          ? {
              bookId: leaf.bookId,
              bookNo: leaf.book.bookNo,
              leafNo: leaf.leafNo,
              paperDate: leaf.paperDate ? dateFromDb(leaf.paperDate) : null,
            }
          : null,
      });
    }
    return out;
  }

  /** How many of a fund's pledges have not ended (DC-27: the fund stays open while any has). */
  async livePledges(fundId: string, current: Month): Promise<number> {
    const rows = await this.db.tx.donorPledge.findMany({
      where: { fundId },
      select: { firstMonth: true, lastMonth: true },
    });
    return rows.filter((p) => !pledgeEnded(p, current)).length;
  }

  /**
   * Each donor's regular giving: pledges not ended, and their dues as of the current month; a
   * closed fund's dues apart (DC-33: nobody can collect them).
   */
  async donorChanda(
    donorIds: string[],
    current: Month,
  ): Promise<Map<string, { pledges: number; duesPaisa: number; closedDuesPaisa: number }>> {
    const out = new Map<string, { pledges: number; duesPaisa: number; closedDuesPaisa: number }>();
    if (donorIds.length === 0) return out;
    const pledges = await this.db.tx.donorPledge.findMany({
      where: { donorId: { in: donorIds } },
      include: { terms: { orderBy: { version: 'asc' } }, fund: { select: { isActive: true } } },
    });
    const paid = await paidByPledge(
      this.db.tx,
      pledges.map((p) => p.id),
    );
    for (const p of pledges) {
      const now = out.get(p.donorId) ?? { pledges: 0, duesPaisa: 0, closedDuesPaisa: 0 };
      const dues = pledgeDues(shapeOf(p), paid.get(p.id) ?? new Map(), current).duesPaisa;
      out.set(p.donorId, {
        pledges: now.pledges + (pledgeEnded(p, current) ? 0 : 1),
        duesPaisa: now.duesPaisa + (p.fund.isActive ? dues : 0),
        closedDuesPaisa: now.closedDuesPaisa + (p.fund.isActive ? 0 : dues),
      });
    }
    return out;
  }
}
