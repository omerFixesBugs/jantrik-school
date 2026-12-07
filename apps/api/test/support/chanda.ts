import { randomUUID } from 'node:crypto';
import type {
  CollectorView,
  DonationReceipt,
  PledgeDetail,
  ReceiptBookDetail,
} from '@jantrik/shared';
import { donationsApi } from './donations.js';
import type { Harness } from './harness.js';

/**
 * Monthly chanda (build program item 6) through the API: the donations helpers plus pledges,
 * collectors, chanda payments and paper receipt books, each with a fresh request id.
 */
export function chandaApi(h: Harness, token: string) {
  const d = donationsApi(h, token);
  return {
    ...d,
    collector: async (body: { userId?: string; name?: string }, status = 201) =>
      (await d.post('/donations/collectors', body).expect(status)).body as CollectorView,
    pledge: async (
      body: {
        donorId?: string;
        newDonor?: object;
        fundId: string;
        amountPaisa: number;
        firstMonth: string;
        lastMonth?: string | null;
        collectorId?: string | null;
        note?: string;
        clientRequestId?: string;
      },
      status = 201,
    ) =>
      (
        await d
          .post('/donations/pledges', { clientRequestId: randomUUID(), ...body })
          .expect(status)
      ).body as PledgeDetail,
    detail: async (pledgeId: string) =>
      (await d.get(`/donations/pledges/${pledgeId}`).expect(200)).body as PledgeDetail,
    term: async (
      pledgeId: string,
      body: { kind: 'AMOUNT' | 'PAUSE'; fromMonth: string; amountPaisa?: number },
      status = 200,
    ) =>
      (
        await d
          .post(`/donations/pledges/${pledgeId}/terms`, { clientRequestId: randomUUID(), ...body })
          .expect(status)
      ).body as PledgeDetail,
    end: async (
      pledgeId: string,
      lastMonth: string | null,
      status = 200,
      clientRequestId = randomUUID(),
    ) =>
      (
        await d
          .post(`/donations/pledges/${pledgeId}/end`, { lastMonth, clientRequestId })
          .expect(status)
      ).body as PledgeDetail,
    /** Pay a pledge: a donation of its donor into its fund, naming it. */
    pay: async (
      p: Pick<PledgeDetail, 'id' | 'donor' | 'fund'>,
      amountPaisa: number,
      extra: object = {},
      status = 201,
    ) =>
      (
        await d
          .post('/donations/receipts', {
            fundId: p.fund.id,
            donorId: p.donor.id,
            pledgeId: p.id,
            amountPaisa,
            method: 'CASH',
            clientRequestId: randomUUID(),
            ...extra,
          })
          .expect(status)
      ).body as DonationReceipt,
    book: async (
      body: { bookNo: string; firstLeaf: number; lastLeaf: number; fundId?: string | null },
      status = 201,
    ) => (await d.post('/donations/books', body).expect(status)).body as ReceiptBookDetail,
    bookDetail: async (bookId: string) =>
      (await d.get(`/donations/books/${bookId}`).expect(200)).body as ReceiptBookDetail,
    issue: async (
      bookId: string,
      collectorId: string,
      status = 200,
      clientRequestId = randomUUID(),
    ) =>
      (
        await d
          .post(`/donations/books/${bookId}/issue`, { collectorId, clientRequestId })
          .expect(status)
      ).body as ReceiptBookDetail,
    giveBack: async (bookId: string, status = 200, clientRequestId = randomUUID()) =>
      (await d.post(`/donations/books/${bookId}/return`, { clientRequestId }).expect(status))
        .body as ReceiptBookDetail,
    cancelLeaf: async (bookId: string, leafNo: number, reason = 'কালি পড়ে নষ্ট', status = 200) =>
      (await d.post(`/donations/books/${bookId}/leaves`, { leafNo, reason }).expect(status))
        .body as ReceiptBookDetail,
  };
}
