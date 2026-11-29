import type { FundStatement } from '@jantrik/shared';
import { FakeClock } from './support/clock.js';
import { donationsApi, donationsSchool } from './support/donations.js';
import { createHarness, type Harness } from './support/harness.js';

/**
 * Review round 1 of #54 (nit 7): a statement counts a void on the day the void is made, as the
 * daily closing does, so a day already closed never changes and never shows a fund below zero
 * (MD-13 with MD-23). Before, a void counted on its entry's own day: a donation spent that day and
 * voided the next (after a transfer covered it) made the first day close at −60.
 */
describe('donations: a statement counts a void on the day it is made', () => {
  // 10:00 in Dhaka on 20 October; the next day is the 21st.
  const clock = new FakeClock('2026-10-20T04:00:00.000Z');
  let h: Harness;

  beforeAll(async () => {
    h = await createHarness({ clock });
  });

  afterAll(async () => {
    await h.close();
  });

  it('a donation spent on its day and voided the next leaves the first day at or above zero', async () => {
    const t = await donationsSchool(h);
    const api = donationsApi(h, t.tokens.owner);
    await api.post('/donations/funds/defaults').expect(201);
    const z = (await api.fund('Z')).id;
    const g = (await api.fund('G')).id;
    const statement = async (from: string, to: string) =>
      (await api.get(`/donations/funds/${z}/statement?from=${from}&to=${to}`).expect(200))
        .body as FundStatement;

    // 20 October: ৳100 in, ৳60 paid out.
    const gift = await api.donate(z, 10_000);
    await api.disburse(z, 6_000, { beneficiaryName: 'বিধবা রহিমা খাতুন' });
    await api.donate(g, 50_000);
    // 21 October: the cheque bounced. General covers it first, then the donation is voided.
    clock.advance(86_400_000);
    await api.transfer(g, z, 10_000);
    await api.post(`/donations/receipts/${gift.id}/void`, { reason: 'চেক ফেরত এসেছে' }).expect(200);

    const first = await statement('2026-10-20', '2026-10-20');
    expect(first).toMatchObject({
      openingPaisa: 0,
      inPaisa: 10_000,
      outPaisa: 6_000,
      closingPaisa: 4_000,
    });
    // The donation is listed on its day (its status says it was voided later).
    expect(first.entries.map((e) => [e.kind, e.status, e.reversal, e.signedPaisa])).toEqual([
      ['DONATION', 'VOID', false, 10_000],
      ['DISBURSEMENT', 'ACTIVE', false, -6_000],
    ]);

    const second = await statement('2026-10-21', '2026-10-21');
    expect(second).toMatchObject({
      openingPaisa: 4_000,
      inPaisa: 10_000,
      outPaisa: 10_000,
      closingPaisa: 4_000,
    });
    const reversal = second.entries.find((e) => e.reversal)!;
    expect(reversal).toMatchObject({
      kind: 'DONATION',
      id: gift.id,
      date: '2026-10-21',
      signedPaisa: -10_000,
      voidReason: 'চেক ফেরত এসেছে',
    });

    const both = await statement('2026-10-20', '2026-10-21');
    expect(both).toMatchObject({ openingPaisa: 0, closingPaisa: 4_000 });
    expect(both.entries.reduce((sum, e) => sum + e.signedPaisa, 0)).toBe(4_000);
    expect((await api.fund('Z')).balancePaisa).toBe(4_000);

    // The CSV lists the void on its own day too.
    const csv = await api
      .get(`/donations/funds/${z}/statement/csv?from=2026-10-20&to=2026-10-21&locale=en`)
      .expect(200);
    expect(csv.text).toMatch(/2026-10-21,Void: Donation/);
  });
});
