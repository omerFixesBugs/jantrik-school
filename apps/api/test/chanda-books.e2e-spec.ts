import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import type {
  CollectorView,
  PledgeDetail,
  ReceiptBatch,
  ReceiptBookDetail,
  ReceiptBookView,
} from '@jantrik/shared';
import { chandaApi } from './support/chanda.js';
import { FakeClock } from './support/clock.js';
import { donationsSchool, type DonationsSchool } from './support/donations.js';
import { createHarness, type Harness } from './support/harness.js';

/**
 * Paper receipt books (build program item 6, docs/donations.md → Paper receipt books): a book of
 * printed leaves, issued to a collector and returned; a donation written on a leaf names it (each
 * leaf once, under the book's lock); a spoiled leaf is cancelled with a reason; the book's
 * reconciliation. Our receipt number stays the official one; the leaf is a reference.
 */
describe('paper receipt books', () => {
  const clock = new FakeClock('2026-12-20T04:00:00.000Z');
  let h: Harness;
  let s: DonationsSchool;
  let admin: ReturnType<typeof chandaApi>;
  let accountant: ReturnType<typeof chandaApi>;
  let general: string;
  let zakat: string;
  let karim: CollectorView;
  let rahim: CollectorView;
  let book: ReceiptBookDetail;
  let pledge: PledgeDetail;

  const audit = (entity: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );
  const leafPost = (leaf: object, extra: object = {}) =>
    accountant.post('/donations/receipts', {
      fundId: general,
      amountPaisa: 10_000,
      method: 'CASH',
      clientRequestId: randomUUID(),
      paperLeaf: leaf,
      ...extra,
    });

  beforeAll(async () => {
    h = await createHarness({ clock });
    s = await donationsSchool(h);
    admin = chandaApi(h, s.tokens.admin);
    accountant = chandaApi(h, s.tokens.accountant);
    await admin.post('/donations/funds/defaults').expect(201);
    general = (await admin.fund('G')).id;
    zakat = (await admin.fund('Z')).id;
    karim = await admin.collector({ name: 'আব্দুল করিম' });
    rahim = await admin.collector({ userId: s.userIds.accountant });
    pledge = await admin.pledge({
      newDonor: { name: 'হাজী সাহেব' },
      fundId: general,
      amountPaisa: 50_000,
      firstMonth: '2026-11',
      collectorId: karim.id,
    });
  });

  afterAll(async () => {
    await h.close();
  });

  it('a book: its number as typed (Bangla digits too), its leaves; the same book again is the same', async () => {
    book = await admin.book({ bookNo: ' b-১২ ', firstLeaf: 1, lastLeaf: 50 });
    expect(book).toMatchObject({
      bookNo: 'B-12',
      firstLeaf: 1,
      lastLeaf: 50,
      fund: null,
      state: 'IN_STOCK',
      issue: null,
      counts: { used: 0, cancelled: 0, unused: 50 },
      unusedRanges: [[1, 50]],
      money: { liveCount: 0, livePaisa: 0, voidCount: 0, voidPaisa: 0 },
    });
    expect((await admin.book({ bookNo: 'B-12', firstLeaf: 1, lastLeaf: 50 })).id).toBe(book.id);
    await admin
      .post('/donations/books', { bookNo: 'B-12', firstLeaf: 51, lastLeaf: 100 })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('BOOK_NO_TAKEN'));
    await admin
      .post('/donations/books', { bookNo: 'B-13', firstLeaf: 1, lastLeaf: 1001 })
      .expect(400);
    await admin.post('/donations/books', { bookNo: 'বই', firstLeaf: 1, lastLeaf: 10 }).expect(400);
    // Accountants see books, never make them.
    const list = (await accountant.get('/donations/books').expect(200)).body as ReceiptBookView[];
    expect(list.map((b) => b.id)).toEqual([book.id]);
    await accountant
      .post('/donations/books', { bookNo: 'B-14', firstLeaf: 1, lastLeaf: 10 })
      .expect(403);
    expect(await audit('donation_receipt_book')).toHaveLength(1);
  });

  it('a leaf of a book never issued is refused', async () => {
    await leafPost({ bookId: book.id, leafNo: 1 })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('BOOK_NOT_ISSUED'));
    await admin
      .post(`/donations/books/${book.id}/leaves`, { leafNo: 1, reason: 'ছাপা খারাপ' })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('BOOK_NOT_ISSUED'));
  });

  it('issued to one collector at a time; the same issue again changes nothing', async () => {
    const issued = await admin.issue(book.id, karim.id);
    expect(issued).toMatchObject({
      state: 'ISSUED',
      issue: { collector: { id: karim.id }, issuedOn: '2026-12-20', returnedOn: null },
    });
    expect((await admin.issue(book.id, karim.id)).issues).toHaveLength(1);
    await admin
      .post(`/donations/books/${book.id}/issue`, { collectorId: rahim.id })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('BOOK_ISSUED'));
    const held = (await accountant.get('/donations/collectors').expect(200)).body.find(
      (c: CollectorView) => c.id === karim.id,
    ) as CollectorView;
    expect(held.booksHeld).toBe(1);
    // A collector holding a book is not deactivated.
    await admin
      .patch(`/donations/collectors/${karim.id}`, { isActive: false })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('COLLECTOR_HOLDS_BOOK'));
  });

  it('chanda written on a leaf: the receipt names the book and leaf; each leaf once', async () => {
    const receipt = await accountant.pay(pledge, 100_000, {
      paperLeaf: { bookId: book.id, leafNo: 7, paperDate: '2026-12-18' },
    });
    expect(receipt.paperLeaf).toEqual({
      bookId: book.id,
      bookNo: 'B-12',
      leafNo: 7,
      paperDate: '2026-12-18',
    });
    // MD-10: the donation's own date is the day it was recorded.
    expect(receipt.receivedOn).toBe('2026-12-20');
    expect(receipt.chanda!.months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    const [created] = (await audit('donation')).filter((a) => a.entityId === receipt.id);
    expect(created!.newValues).toMatchObject({
      paperLeaf: { bookId: book.id, bookNo: 'B-12', leafNo: 7, paperDate: '2026-12-18' },
    });
    await leafPost({ bookId: book.id, leafNo: 7 })
      .expect(409)
      .expect((r) => {
        expect(r.body.code).toBe('LEAF_USED');
        expect(r.body.receiptNumber).toBe(receipt.receiptNumber);
      });
    await leafPost({ bookId: book.id, leafNo: 51 })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('LEAF_RANGE'));
    await leafPost({ bookId: book.id, leafNo: 8, paperDate: '2026-12-21' })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('LEAF_DATE'));
    await leafPost({ bookId: randomUUID(), leafNo: 8 }).expect(404);
    // Nothing was written by the refusals.
    expect((await accountant.bookDetail(book.id)).counts).toEqual({
      used: 1,
      cancelled: 0,
      unused: 49,
    });
  });

  it('a retry is the same receipt; the same id with another leaf is refused', async () => {
    const clientRequestId = randomUUID();
    const first = (await leafPost({ bookId: book.id, leafNo: 9 }, { clientRequestId }).expect(201))
      .body;
    const again = (await leafPost({ bookId: book.id, leafNo: 9 }, { clientRequestId }).expect(201))
      .body;
    expect(again).toMatchObject({ id: first.id, replayed: true });
    await leafPost({ bookId: book.id, leafNo: 10 }, { clientRequestId })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
    await accountant
      .post('/donations/receipts', {
        fundId: general,
        amountPaisa: 10_000,
        method: 'CASH',
        clientRequestId,
      })
      .expect(422);
  });

  it('a book for one fund takes that fund’s donations only', async () => {
    const zbook = await admin.book({ bookNo: 'Z-1', firstLeaf: 101, lastLeaf: 150, fundId: zakat });
    await admin.issue(zbook.id, rahim.id);
    await leafPost({ bookId: zbook.id, leafNo: 101 })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('BOOK_FUND'));
    await leafPost({ bookId: zbook.id, leafNo: 101 }, { fundId: zakat }).expect(201);
  });

  it('a spoiled leaf is cancelled with a reason (managers); never a used one', async () => {
    await accountant
      .post(`/donations/books/${book.id}/leaves`, { leafNo: 8, reason: 'কালি পড়ে নষ্ট' })
      .expect(403);
    const cancelled = await admin.cancelLeaf(book.id, 8, 'কালি পড়ে নষ্ট');
    expect(cancelled.leaves.find((l) => l.leafNo === 8)).toMatchObject({
      status: 'CANCELLED',
      reason: 'কালি পড়ে নষ্ট',
      donation: null,
    });
    // The same again changes nothing; another reason, or a used leaf, is refused.
    expect((await admin.cancelLeaf(book.id, 8, 'কালি পড়ে নষ্ট')).counts.cancelled).toBe(1);
    await admin
      .post(`/donations/books/${book.id}/leaves`, { leafNo: 8, reason: 'হারিয়ে গেছে' })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('LEAF_USED'));
    await admin
      .post(`/donations/books/${book.id}/leaves`, { leafNo: 7, reason: 'হারিয়ে গেছে' })
      .expect(409);
    await admin.post(`/donations/books/${book.id}/leaves`, { leafNo: 8, reason: 'x' }).expect(400);
    await leafPost({ bookId: book.id, leafNo: 8 }).expect(409);
    expect((await audit('donation_book_leaf')).map((a) => a.action)).toEqual(['CREATE']);
  });

  it('two donations on one leaf at once: exactly one is recorded', async () => {
    const results = await Promise.all([
      leafPost({ bookId: book.id, leafNo: 20 }),
      leafPost({ bookId: book.id, leafNo: 20 }, { fundId: zakat }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('the reconciliation: used, cancelled, unused leaves and the money, a void apart', async () => {
    const detail = await accountant.bookDetail(book.id);
    const seven = detail.leaves.find((l) => l.leafNo === 7)!;
    await admin
      .post(`/donations/receipts/${seven.donation!.id}/void`, { reason: 'দাতা ফেরত নিয়েছেন' })
      .expect(200);
    const after = await accountant.bookDetail(book.id);
    // A void donation's leaf stays used: the paper was written.
    expect(after.counts).toEqual({ used: 3, cancelled: 1, unused: 46 });
    expect(after.leaves.find((l) => l.leafNo === 7)!.donation!.status).toBe('VOID');
    expect(after.money).toEqual({
      liveCount: 2,
      livePaisa: 10_000 + 10_000,
      voidCount: 1,
      voidPaisa: 100_000,
    });
    expect(after.unusedRanges).toEqual([
      [1, 6],
      [10, 19],
      [21, 50],
    ]);
  });

  it('returned, then issued again; receipts printed together by the field collector', async () => {
    const back = await admin.giveBack(book.id);
    expect(back).toMatchObject({ state: 'RETURNED', issue: { returnedOn: '2026-12-20' } });
    // Again: nothing changes.
    expect((await admin.giveBack(book.id)).issues).toHaveLength(1);
    // A leaf written before the return can still be recorded.
    await leafPost({ bookId: book.id, leafNo: 30 }).expect(201);
    const again = await admin.issue(book.id, rahim.id);
    expect(again.issues).toHaveLength(2);
    expect(again.issue!.collector.id).toBe(rahim.id);
    // Karim's day: the chanda of his pledge and the leaves of the book he held.
    const karims = (
      await accountant
        .get(`/donations/receipts/batch?date=2026-12-20&collectorId=${karim.id}`)
        .expect(200)
    ).body as ReceiptBatch;
    expect(karims.receipts.length).toBeGreaterThanOrEqual(3);
    expect(karims.receipts.every((r) => r.status === 'ACTIVE')).toBe(true);
    const never = await admin.book({ bookNo: 'N-1', firstLeaf: 1, lastLeaf: 5 });
    await admin
      .post(`/donations/books/${never.id}/return`, {})
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('BOOK_NOT_ISSUED'));
  });

  it('another institute sees none of it', async () => {
    const other = await donationsSchool(h);
    const api = chandaApi(h, other.tokens.admin);
    await api.get(`/donations/books/${book.id}`).expect(404);
    await api.post(`/donations/books/${book.id}/issue`, { collectorId: karim.id }).expect(404);
    expect((await api.get('/donations/books').expect(200)).body).toEqual([]);
    expect((await api.get('/donations/collectors').expect(200)).body).toEqual([]);
  });
});
