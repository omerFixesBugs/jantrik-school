import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  bookSeries,
  dateFromDb,
  dateToDb,
  donationReceiptNumber,
  unusedLeafRanges,
  type bookIssueSchema,
  type BookIssueView,
  type bookReturnSchema,
  type booksQuerySchema,
  type BookState,
  type leafCancelSchema,
  type receiptBookSchema,
  type ReceiptBookDetail,
  type ReceiptBookView,
} from '@jantrik/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { collectorRefs } from './chanda-data.js';
import { ChandaPayments, leafUsed } from './chanda-payments.js';
import { DonationsService } from './donations.service.js';

type BookInput = z.output<typeof receiptBookSchema>;
type IssueInput = z.output<typeof bookIssueSchema>;
type ReturnInput = z.output<typeof bookReturnSchema>;
type CancelInput = z.output<typeof leafCancelSchema>;

const bookInclude = {
  fund: { select: { id: true, nameBn: true, nameEn: true } },
  issues: { orderBy: [{ issuedOn: 'asc' }, { createdAt: 'asc' }], include: { collector: true } },
} satisfies Prisma.DonationReceiptBookInclude;
type BookRow = Prisma.DonationReceiptBookGetPayload<{ include: typeof bookInclude }>;
type BookWithIssues = ReceiptBookView & { issues: BookIssueView[] };

const mismatch = () =>
  apiError(422, 'IDEMPOTENCY_MISMATCH', 'This request id was used for another entry');

/**
 * Paper receipt books (build program item 6, docs/donations.md → Paper receipt books; "verify
 * against a real madrasa's receipt book"): a printed book of leaves, issued to a collector and
 * returned; a donation written on a leaf names it (ChandaPayments, inside the donation's own
 * transaction); a spoiled leaf is cancelled with a reason; the book's reconciliation. Our receipt
 * number stays the official one; the leaf is a reference printed on it.
 *
 * Every write takes the book's row, written (`updated_at = updated_at`), first; the database's
 * triggers take the same (each leaf once, one open issue, returned once). An issue and a return
 * name a request id (DC-23): its record is kept, so a retry is answered and never applied again.
 */
@Injectable()
export class ReceiptBooksService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly donations: DonationsService,
    private readonly payments: ChandaPayments,
  ) {}

  private me(): string {
    return this.context.requirePrincipal().userId;
  }

  private async views(rows: BookRow[]): Promise<BookWithIssues[]> {
    if (rows.length === 0) return [];
    const tx = this.db.tx;
    const issues = rows.flatMap((b) => b.issues);
    const [counts, collectors, names] = await Promise.all([
      tx.donationBookLeaf.groupBy({
        by: ['bookId', 'status'],
        where: { bookId: { in: rows.map((b) => b.id) } },
        _count: { _all: true },
      }),
      collectorRefs(
        tx,
        issues.map((i) => i.collector),
      ),
      staffNames(tx, [
        ...new Set(
          issues.flatMap((i) => (i.returnedById ? [i.issuedById, i.returnedById] : [i.issuedById])),
        ),
      ]),
    ]);
    const issueView = (i: BookRow['issues'][number]): BookIssueView => ({
      id: i.id,
      collector: collectors.get(i.collectorId)!,
      issuedOn: dateFromDb(i.issuedOn),
      issuedBy: staffRef(names, i.issuedById),
      returnedOn: i.returnedOn ? dateFromDb(i.returnedOn) : null,
      returnedBy: i.returnedById ? staffRef(names, i.returnedById) : null,
      note: i.returnNote,
    });
    return rows.map((b): BookWithIssues => {
      const open = b.issues.find((i) => i.returnedOn === null);
      const state: BookState = open ? 'ISSUED' : b.issues.length > 0 ? 'RETURNED' : 'IN_STOCK';
      const count = (status: 'USED' | 'CANCELLED') =>
        counts.find((c) => c.bookId === b.id && c.status === status)?._count._all ?? 0;
      const used = count('USED');
      const cancelled = count('CANCELLED');
      const shown = open ?? b.issues.at(-1);
      return {
        id: b.id,
        bookNo: b.bookNo,
        firstLeaf: b.firstLeaf,
        lastLeaf: b.lastLeaf,
        fund: b.fund,
        note: b.note,
        state,
        issue: shown ? issueView(shown) : null,
        counts: { used, cancelled, unused: b.lastLeaf - b.firstLeaf + 1 - used - cancelled },
        issues: b.issues.map(issueView),
      };
    });
  }

  /** Books, those in a collector's hands now first; optionally one collector's. */
  async listBooks(q: z.output<typeof booksQuerySchema>): Promise<ReceiptBookView[]> {
    const rows = await this.db.tx.donationReceiptBook.findMany({
      where: q.collectorId
        ? { issues: { some: { collectorId: q.collectorId, returnedOn: null } } }
        : {},
      include: bookInclude,
      orderBy: [{ bookNo: 'asc' }],
    });
    return (await this.views(rows)).map(({ issues: _issues, ...view }) => view);
  }

  /** The book's reconciliation: issues, every recorded leaf, the unused ones, the money. */
  async book(id: string): Promise<ReceiptBookDetail> {
    const tx = this.db.tx;
    const row = await tx.donationReceiptBook.findUnique({ where: { id }, include: bookInclude });
    if (!row) throw new NotFoundException('Receipt book not found');
    const [view] = await this.views([row]);
    const leaves = await tx.donationBookLeaf.findMany({
      where: { bookId: id },
      include: {
        donation: {
          include: { fund: { select: { receiptPrefix: true } }, donor: { select: { name: true } } },
        },
      },
      orderBy: [{ leafNo: 'asc' }],
    });
    const names = await staffNames(tx, [...new Set(leaves.map((l) => l.recordedById))]);
    const money = { liveCount: 0, livePaisa: 0, voidCount: 0, voidPaisa: 0 };
    for (const l of leaves) {
      if (!l.donation) continue;
      if (l.donation.status === 'ACTIVE') {
        money.liveCount += 1;
        money.livePaisa += l.donation.amountPaisa;
      } else {
        money.voidCount += 1;
        money.voidPaisa += l.donation.amountPaisa;
      }
    }
    return {
      ...view!,
      leaves: leaves.map((l) => ({
        leafNo: l.leafNo,
        status: l.status,
        donation: l.donation
          ? {
              id: l.donation.id,
              receiptNumber: donationReceiptNumber(
                l.donation.fund.receiptPrefix,
                l.donation.receiptYear,
                l.donation.receiptNo,
              ),
              amountPaisa: l.donation.amountPaisa,
              status: l.donation.status,
              receivedOn: dateFromDb(l.donation.receivedOn),
              donorName: l.donation.donor?.name ?? null,
            }
          : null,
        reason: l.reason,
        paperDate: l.paperDate ? dateFromDb(l.paperDate) : null,
        recordedBy: staffRef(names, l.recordedById),
        createdAt: l.createdAt.toISOString(),
      })),
      unusedRanges: unusedLeafRanges(
        row.firstLeaf,
        row.lastLeaf,
        leaves.map((l) => l.leafNo),
      ),
      money,
    };
  }

  /**
   * OWNER/ADMIN: a printed book (DC-12). The same number again with the same leaves and fund is
   * the same book (a retry is safe); with others, 409 BOOK_NO_TAKEN. Books of one series (A-1,
   * A-2: bookSeries) never share a leaf number (DC-26: 409 BOOK_OVERLAP), under the series' lock
   * (the trigger takes the same); a number of digits only has no series.
   */
  async createBook(input: BookInput): Promise<ReceiptBookDetail> {
    const tx = this.db.tx;
    const series = bookSeries(input.bookNo);
    if (series) {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(
          'donations-book-series:' || (SELECT app_current_tenant_id())::text || ':' || ${series}, 0))`;
    } else {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(
          'donations-book:' || (SELECT app_current_tenant_id())::text || ':' || ${input.bookNo}, 0))`;
    }
    const fundId = input.fundId ?? null;
    const existing = await tx.donationReceiptBook.findFirst({ where: { bookNo: input.bookNo } });
    if (existing) {
      const same =
        existing.firstLeaf === input.firstLeaf &&
        existing.lastLeaf === input.lastLeaf &&
        existing.fundId === fundId;
      if (!same) throw apiError(409, 'BOOK_NO_TAKEN', 'Another book has this number');
      return this.book(existing.id);
    }
    if (series) {
      const sharing = await tx.donationReceiptBook.findMany({
        where: { firstLeaf: { lte: input.lastLeaf }, lastLeaf: { gte: input.firstLeaf } },
        select: { bookNo: true },
        orderBy: [{ bookNo: 'asc' }],
      });
      const other = sharing.find((b) => bookSeries(b.bookNo) === series);
      if (other) {
        throw apiError(409, 'BOOK_OVERLAP', 'Another book of this series has these leaf numbers', {
          bookNo: other.bookNo,
        });
      }
    }
    if (fundId) {
      const [fund] = await tx.$queryRaw<{ active: boolean }[]>`
        SELECT is_active AS active FROM public.donation_funds WHERE id = ${fundId}::uuid FOR SHARE`;
      if (!fund) throw new NotFoundException('Fund not found');
      if (!fund.active) throw apiError(422, 'FUND_INACTIVE', 'This fund is closed');
    }
    const row = await tx.donationReceiptBook.create({
      data: {
        tenantId: this.context.requireTenantId(),
        bookNo: input.bookNo,
        firstLeaf: input.firstLeaf,
        lastLeaf: input.lastLeaf,
        fundId,
        note: input.note ?? null,
        createdById: this.me(),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'donation_receipt_book',
      entityId: row.id,
      action: 'CREATE',
      newValues: {
        bookNo: input.bookNo,
        firstLeaf: input.firstLeaf,
        lastLeaf: input.lastLeaf,
        fundId,
      },
    });
    return this.book(row.id);
  }

  private async locked(id: string) {
    const book = await this.payments.lockBook(id);
    if (!book) throw new NotFoundException('Receipt book not found');
    const issues = await this.db.tx.donationBookIssue.findMany({
      where: { bookId: id },
      orderBy: [{ issuedOn: 'asc' }, { createdAt: 'asc' }],
    });
    return { book, issues, open: issues.find((i) => i.returnedOn === null) ?? null };
  }

  /** A request id's record (DC-23), or null when the id is new. */
  private async previous(clientRequestId: string) {
    return this.db.tx.donationChandaRequest.findFirst({ where: { clientRequestId } });
  }

  /** After the change, under the book's lock: what the request left (the trigger checks it). */
  private async keep(
    clientRequestId: string,
    kind: 'BOOK_ISSUE' | 'BOOK_RETURN',
    bookId: string,
    collectorId: string | null,
  ): Promise<void> {
    await this.db.tx.donationChandaRequest.create({
      data: {
        tenantId: this.context.requireTenantId(),
        clientRequestId,
        kind,
        bookId,
        collectorId,
        createdById: this.me(),
      },
    });
  }

  /**
   * OWNER/ADMIN: to one active collector at a time (DC-13); the same issue again changes nothing.
   * Idempotent per clientRequestId (DC-23).
   */
  async issue(id: string, input: IssueInput): Promise<ReceiptBookDetail> {
    const tx = this.db.tx;
    await this.donations.lockRequest(input.clientRequestId);
    const previous = await this.previous(input.clientRequestId);
    if (previous) {
      const same =
        previous.kind === 'BOOK_ISSUE' &&
        previous.bookId === id &&
        previous.collectorId === input.collectorId &&
        previous.createdById === this.me();
      if (!same) throw mismatch();
      return this.book(id);
    }
    const { open } = await this.locked(id);
    if (open) {
      if (open.collectorId === input.collectorId) {
        await this.keep(input.clientRequestId, 'BOOK_ISSUE', id, input.collectorId);
        return this.book(id);
      }
      throw apiError(
        409,
        'BOOK_ISSUED',
        'This book is with another collector; take it back first',
        {
          collectorId: open.collectorId,
        },
      );
    }
    const [collector] = await tx.$queryRaw<{ active: boolean }[]>`
      SELECT is_active AS active FROM public.donation_collectors
      WHERE id = ${input.collectorId}::uuid FOR SHARE`;
    if (!collector) throw new NotFoundException('Collector not found');
    if (!collector.active)
      throw apiError(422, 'COLLECTOR_INACTIVE', 'This collector is not active');
    const { today } = await this.donations.today();
    const issue = await tx.donationBookIssue.create({
      data: {
        tenantId: this.context.requireTenantId(),
        bookId: id,
        collectorId: input.collectorId,
        issuedOn: dateToDb(today),
        issuedById: this.me(),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'donation_receipt_book',
      entityId: id,
      action: 'UPDATE',
      newValues: { issued: { issueId: issue.id, collectorId: input.collectorId, issuedOn: today } },
    });
    await this.keep(input.clientRequestId, 'BOOK_ISSUE', id, input.collectorId);
    return this.book(id);
  }

  /**
   * OWNER/ADMIN: taken back today; a book already back changes nothing. Idempotent per
   * clientRequestId (DC-23): a retry arriving after the book went out again returns nothing.
   */
  async giveBack(id: string, input: ReturnInput): Promise<ReceiptBookDetail> {
    const tx = this.db.tx;
    await this.donations.lockRequest(input.clientRequestId);
    const previous = await this.previous(input.clientRequestId);
    if (previous) {
      const same =
        previous.kind === 'BOOK_RETURN' &&
        previous.bookId === id &&
        previous.createdById === this.me();
      if (!same) throw mismatch();
      return this.book(id);
    }
    const { issues, open } = await this.locked(id);
    if (!open) {
      if (issues.length === 0) {
        throw apiError(409, 'BOOK_NOT_ISSUED', 'This book was never issued to a collector');
      }
      await this.keep(input.clientRequestId, 'BOOK_RETURN', id, null);
      return this.book(id);
    }
    const { today } = await this.donations.today();
    await tx.donationBookIssue.update({
      where: { id: open.id },
      data: {
        returnedOn: dateToDb(today),
        returnedById: this.me(),
        returnNote: input.note ?? null,
      },
    });
    await this.audit.record({
      entity: 'donation_receipt_book',
      entityId: id,
      action: 'UPDATE',
      oldValues: { issued: { issueId: open.id, collectorId: open.collectorId } },
      newValues: { returned: { issueId: open.id, returnedOn: today, note: input.note ?? null } },
    });
    await this.keep(input.clientRequestId, 'BOOK_RETURN', id, null);
    return this.book(id);
  }

  /**
   * OWNER/ADMIN: a spoiled or lost leaf, with its reason (DC-14). A leaf is recorded once: the
   * same cancellation again changes nothing; a used leaf, or another reason, is 409 LEAF_USED.
   */
  async cancelLeaf(id: string, input: CancelInput): Promise<ReceiptBookDetail> {
    const tx = this.db.tx;
    const { book, issues } = await this.locked(id);
    if (input.leafNo < book.firstLeaf || input.leafNo > book.lastLeaf) {
      throw apiError(422, 'LEAF_RANGE', 'This leaf is not in this book', {
        firstLeaf: book.firstLeaf,
        lastLeaf: book.lastLeaf,
      });
    }
    if (issues.length === 0) {
      throw apiError(422, 'BOOK_NOT_ISSUED', 'This book was never issued to a collector');
    }
    const taken = await tx.donationBookLeaf.findFirst({
      where: { bookId: id, leafNo: input.leafNo },
      include: { donation: { include: { fund: true } } },
    });
    if (taken) {
      if (taken.status === 'CANCELLED' && taken.reason === input.reason) return this.book(id);
      throw leafUsed(taken);
    }
    const leaf = await tx.donationBookLeaf.create({
      data: {
        tenantId: this.context.requireTenantId(),
        bookId: id,
        leafNo: input.leafNo,
        status: 'CANCELLED',
        reason: input.reason,
        recordedById: this.me(),
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'donation_book_leaf',
      entityId: leaf.id,
      action: 'CREATE',
      newValues: {
        bookId: id,
        bookNo: book.bookNo,
        leafNo: input.leafNo,
        status: 'CANCELLED',
        reason: input.reason,
      },
    });
    return this.book(id);
  }
}
