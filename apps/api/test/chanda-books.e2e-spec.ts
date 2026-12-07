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
    expect(book.overlaps).toEqual([]);
    // Accountants see books, never make them.
    const list = (await accountant.get('/donations/books').expect(200)).body as ReceiptBookView[];
    expect(list.map((b) => b.id)).toEqual([book.id]);
    expect(await audit('donation_receipt_book')).toHaveLength(1);
    await accountant
      .post('/donations/books', { bookNo: 'B-14', firstLeaf: 1, lastLeaf: 10 })
      .expect(403);
    // Books may share leaf numbers (DC-29): the answer names the others, never refuses.
    const next = await admin.book({ bookNo: 'B-13', firstLeaf: 40, lastLeaf: 60 });
    expect(next.overlaps).toEqual([{ id: book.id, bookNo: 'B-12', firstLeaf: 1, lastLeaf: 50 }]);
    expect((await accountant.bookDetail(book.id)).overlaps).toEqual([
      { id: next.id, bookNo: 'B-13', firstLeaf: 40, lastLeaf: 60 },
    ]);
    expect((await admin.book({ bookNo: '7', firstLeaf: 51, lastLeaf: 60 })).overlaps).toEqual([
      { id: next.id, bookNo: 'B-13', firstLeaf: 40, lastLeaf: 60 },
    ]);
    expect(await audit('donation_receipt_book')).toHaveLength(3);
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
    const issueId = randomUUID();
    const issued = await admin.issue(book.id, karim.id, 200, issueId);
    expect(issued).toMatchObject({
      state: 'ISSUED',
      issue: { collector: { id: karim.id }, issuedOn: '2026-12-20', returnedOn: null },
    });
    expect((await admin.issue(book.id, karim.id)).issues).toHaveLength(1);
    // A retry is the same issue (DC-23); its id naming another collector is refused.
    expect((await admin.issue(book.id, karim.id, 200, issueId)).issues).toHaveLength(1);
    await admin
      .post(`/donations/books/${book.id}/issue`, {
        collectorId: rahim.id,
        clientRequestId: issueId,
      })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
    await admin
      .post(`/donations/books/${book.id}/issue`, {
        collectorId: rahim.id,
        clientRequestId: randomUUID(),
      })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('BOOK_ISSUED'));
    // An issue names its request id (400 without one).
    await admin.post(`/donations/books/${book.id}/issue`, { collectorId: karim.id }).expect(400);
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

  it('returned, then issued again; a retried return never returns the new issue (DC-23)', async () => {
    const returnId = randomUUID();
    const back = (
      await admin
        .post(`/donations/books/${book.id}/return`, {
          note: 'দুটি পাতা ছেঁড়া',
          clientRequestId: returnId,
        })
        .expect(200)
    ).body as ReceiptBookDetail;
    expect(back).toMatchObject({
      state: 'RETURNED',
      issue: { returnedOn: '2026-12-20', note: 'দুটি পাতা ছেঁড়া' },
    });
    // Its id with another note is another request.
    await admin
      .post(`/donations/books/${book.id}/return`, { note: 'অন্য কথা', clientRequestId: returnId })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
    await admin
      .post(`/donations/books/${book.id}/return`, { clientRequestId: returnId })
      .expect(422);
    // Again: nothing changes.
    expect((await admin.giveBack(book.id)).issues).toHaveLength(1);
    // A leaf written before the return can still be recorded (DC-13): Karim's, its last holder.
    await leafPost({ bookId: book.id, leafNo: 30 }).expect(201);
    const again = await admin.issue(book.id, rahim.id);
    expect(again.issues).toHaveLength(2);
    expect(again.issue!.collector.id).toBe(rahim.id);
    // The first return's retry, after the book went out again: the same answer, still issued.
    const retried = (
      await admin
        .post(`/donations/books/${book.id}/return`, {
          note: 'দুটি পাতা ছেঁড়া',
          clientRequestId: returnId,
        })
        .expect(200)
    ).body as ReceiptBookDetail;
    expect(retried).toMatchObject({ state: 'ISSUED', issue: { collector: { id: rahim.id } } });
    await admin
      .post(`/donations/books/${again.id}/issue`, {
        collectorId: rahim.id,
        clientRequestId: returnId,
      })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
    const never = await admin.book({ bookNo: 'N-1', firstLeaf: 1, lastLeaf: 5 });
    await admin
      .post(`/donations/books/${never.id}/return`, { clientRequestId: randomUUID() })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('BOOK_NOT_ISSUED'));
    await admin
      .post(`/donations/books/${never.id}/return`, { clientRequestId: returnId })
      .expect(422)
      .expect((r) => expect(r.body.code).toBe('IDEMPOTENCY_MISMATCH'));
  });

  it('receipts printed by collector: each leaf is its holder’s when recorded (DC-25)', async () => {
    const day = '2026-12-20';
    const batch = async (collectorId: string, date = day) =>
      (
        (
          await accountant
            .get(`/donations/receipts/batch?date=${date}&collectorId=${collectorId}`)
            .expect(200)
        ).body as ReceiptBatch
      ).receipts.map((r) => r.id);
    const leafDonation = async (bookId: string, leafNo: number) =>
      (await accountant.bookDetail(bookId)).leaves.find((l) => l.leafNo === leafNo)!.donation!.id;
    // Leaf 31, recorded after the book went out again the same day: Rahim's alone.
    await leafPost({ bookId: book.id, leafNo: 31 }).expect(201);
    const zbook = (await accountant.get('/donations/books').expect(200)).body.find(
      (b: ReceiptBookView) => b.bookNo === 'Z-1',
    ) as ReceiptBookView;
    // Karim held B-12 for leaves 9, 20 and 30 (7's donation is void); Rahim, Z-1's 101 and 31.
    const karims = [
      await leafDonation(book.id, 9),
      await leafDonation(book.id, 20),
      await leafDonation(book.id, 30),
    ];
    const rahims = [await leafDonation(zbook.id, 101), await leafDonation(book.id, 31)];
    expect((await batch(karim.id)).sort()).toEqual(karims.sort());
    expect((await batch(rahim.id)).sort()).toEqual(rahims.sort());
    // The pledge given to Rahim: the day's receipts already printed stay Karim's.
    await admin.patch(`/donations/pledges/${pledge.id}`, { collectorId: rahim.id }).expect(200);
    expect((await batch(karim.id)).sort()).toEqual(karims.sort());
    // Returned; a leaf recorded the next day is its last holder's (Rahim's), on that day.
    await admin.giveBack(book.id);
    clock.set('2026-12-21T04:00:00.000Z');
    await leafPost({ bookId: book.id, leafNo: 32 }).expect(201);
    expect(await batch(rahim.id, '2026-12-21')).toEqual([await leafDonation(book.id, 32)]);
    expect(await batch(karim.id, '2026-12-21')).toEqual([]);
  });

  it('another institute sees none of it', async () => {
    const other = await donationsSchool(h);
    const api = chandaApi(h, other.tokens.admin);
    await api.get(`/donations/books/${book.id}`).expect(404);
    await api
      .post(`/donations/books/${book.id}/issue`, {
        collectorId: karim.id,
        clientRequestId: randomUUID(),
      })
      .expect(404);
    expect((await api.get('/donations/books').expect(200)).body).toEqual([]);
    expect((await api.get('/donations/collectors').expect(200)).body).toEqual([]);
  });
});
