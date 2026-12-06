import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import { addDays, type FeeReceipt, type PostingRunView } from '@jantrik/shared';
import { ReconcileService } from '../src/payments/reconcile.service.js';
import { startFakeSslcommerz, type FakeSslcommerz } from './support/fake-sslcommerz.js';
import { createHarness, type Harness } from './support/harness.js';
import {
  api,
  childFees,
  extraDue,
  intentRow,
  onlineSchool,
  payAtGateway,
  PUBLIC_API,
  PUBLIC_WEB,
  resetStartBudgets,
  startPayment,
  type OnlineSchool,
} from './support/payments.js';

/**
 * Online (gateway) fee payments posted into the books (build program item 3b, review round 1 of
 * #80): settled by the payments' own jobs or applied from review, they go to the gateway's money
 * account (the bank by default, whatever the instrument), and SSLCommerz's charge (the validated
 * amount less the store amount) is a payment of its own to gateway charges, so the bank is not
 * overstated. A void undoes both.
 */
describe('accounts: online payments posted into the books', () => {
  let h: Harness;
  let fake: FakeSslcommerz;
  let s: OnlineSchool;
  let reconcile: ReconcileService;

  const child = () => s.students[0]!;
  const as = (role: 'owner' | 'admin' | 'accountant') => api(h, s.tokens[role]);
  const sync = async () =>
    (await as('accountant').post('/accounts/postings/sync').expect(200)).body as PostingRunView;
  const posted = (key: string) =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.voucher.findMany({
        where: { sourceKey: key },
        include: { lines: { include: { account: true, fund: true }, orderBy: { lineNo: 'asc' } } },
      }),
    );
  type Posted = Awaited<ReturnType<typeof posted>>[number];
  const linesOf = (v: Posted) =>
    v.lines.map((l) => [l.account.systemKey ?? l.account.code, l.side, l.amountPaisa]);

  /** A paid online payment found by a check (in review when risky, PAID otherwise). */
  const paidOnline = async (fields: Record<string, string>) => {
    const due = await extraDue(h, s, child().id, { amountPaisa: 120000, dueDate: s.today });
    const view = await startPayment(h, s.tokens.guardian, child().id, {
      dueIds: [due.id],
      expected: 120000,
    });
    await payAtGateway(h, fake, s.tenantId, view.id, { fields });
    await reconcile.run({ tenantId: s.tenantId, intentId: view.id, step: 'manual' });
    return { due, intent: await intentRow(h, s.tenantId, view.id) };
  };

  beforeAll(async () => {
    fake = await startFakeSslcommerz();
    fake.sendIpn = false;
    h = await createHarness({
      payments: { sslcommerzBaseUrl: fake.url, apiPublicUrl: PUBLIC_API, webPublicUrl: PUBLIC_WEB },
    });
    s = await onlineSchool(h, fake, { modules: ['FEES', 'ATTENDANCE', 'ACCOUNTS'] });
    reconcile = h.app.get(ReconcileService);
    await as('admin')
      .post('/accounts/setup/start', { booksStartDate: addDays(s.today, -40) })
      .expect(201);
  });

  beforeEach(async () => {
    await resetStartBudgets(h);
    const view = await childFees(h, s.tokens.guardian, child().id);
    if (view.online.inProgress?.mine) {
      await api(h, s.tokens.guardian).post(
        `/me/children/${child().id}/fees/online-payments/${view.online.inProgress.intentId}/abandon`,
      );
    }
  });

  afterAll(async () => {
    await h.close();
    await fake.close();
  });

  it('settled by the gateway check: the bank gets the money, the charge is an expense of its own', async () => {
    const { intent } = await paidOnline({ store_amount: '1176.00' });
    expect(intent).toMatchObject({ status: 'PAID', storeAmountPaisa: 117600 });
    await sync();
    const [receipt] = await posted(`fee-payment:${intent.feePaymentId}`);
    expect(receipt).toMatchObject({ type: 'RECEIPT' });
    expect(linesOf(receipt!)).toEqual([
      ['BANK', 'DEBIT', 120000],
      ['FEE_INCOME', 'CREDIT', 120000],
    ]);
    const [charge] = await posted(`fee-payment-charge:${intent.feePaymentId}`);
    expect(charge).toMatchObject({ type: 'PAYMENT', voucherDate: receipt!.voucherDate });
    expect(linesOf(charge!)).toEqual([
      ['GATEWAY_CHARGES', 'DEBIT', 2400],
      ['BANK', 'CREDIT', 2400],
    ]);
  });

  it('applied from review, then voided: the receipt and the charge are both reversed', async () => {
    const { due, intent } = await paidOnline({
      risk_level: '1',
      risk_title: 'Risky',
      store_amount: '1170.00',
    });
    expect(intent.status).toBe('NEEDS_REVIEW');
    const applied = (
      await as('admin')
        .post(`/fees/online-payments/${intent.id}/apply`, {
          note: 'checked with the guardian and the bank',
          dueIds: [due.id],
          applyPaisa: 120000,
          expectedOutstandingPaisa: 120000,
          clientRequestId: randomUUID(),
        })
        .expect(201)
    ).body as FeeReceipt;
    await sync();
    const [receipt] = await posted(`fee-payment:${applied.id}`);
    expect(linesOf(receipt!)[0]).toEqual(['BANK', 'DEBIT', 120000]);
    const [charge] = await posted(`fee-payment-charge:${applied.id}`);
    expect(linesOf(charge!)).toEqual([
      ['GATEWAY_CHARGES', 'DEBIT', 3000],
      ['BANK', 'CREDIT', 3000],
    ]);

    await as('admin')
      .post(`/fees/payments/${applied.id}/void`, { reason: 'wrong due' })
      .expect(200);
    await sync();
    const [back] = await posted(`fee-payment-void:${applied.id}`);
    expect(back).toMatchObject({ type: 'PAYMENT', reversesId: receipt!.id });
    const [chargeBack] = await posted(`fee-payment-charge-void:${applied.id}`);
    expect(chargeBack).toMatchObject({ type: 'RECEIPT', reversesId: charge!.id });
    expect(linesOf(chargeBack!)).toEqual([
      ['GATEWAY_CHARGES', 'CREDIT', 3000],
      ['BANK', 'DEBIT', 3000],
    ]);
  });
});
