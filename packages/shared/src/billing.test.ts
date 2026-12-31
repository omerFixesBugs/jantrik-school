import { describe, expect, it } from 'vitest';
import {
  BILLED_MODULES,
  billingFirstInvoice,
  billingMonthly,
  billingPaid,
  billingSubscriptionPayload,
  INVOICE_REMINDER_KINDS,
  invoiceReference,
  invoiceSmsText,
  normalizeClaimTrxId,
} from './billing.js';
import { billingClaimSchema, billingSubscriptionSchema } from './billing-schema.js';
import {
  GENERATE_SKIP_REASONS,
  PLATFORM_SYSTEM_CAUSES,
  platformApproveClaimSchema,
  platformInstituteListQuerySchema,
  platformBkashNumberSchema,
  platformPaymentClaimQuerySchema,
  platformRejectClaimSchema,
  PRICED_MODULES,
  zeroModulePrices,
} from './platform.js';
import { smsLength } from './sms.js';

// Self-serve step 5a (SS-5a.12): the live total on /billing works a month out as the monthly
// invoice does (generate_invoices; platform-billing.test.ts pins the database's own amounts).
// Prices here are the tests' own: no price is written in code.

const version = 'a'.repeat(32);

describe('billingMonthly', () => {
  it('build your own: CORE and each module on at its price per student, the minimum’s gap', () => {
    const prices = { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500, FEES: 700 };
    const estimate = billingMonthly({
      activeStudents: 7,
      modulePrices: prices,
      minimumPaisa: 20_000,
      pkg: null,
      // EXAMS on at ৳0: no line; FEES off: none.
      modules: ['ATTENDANCE', 'EXAMS'],
    });
    expect(estimate.lines).toEqual([
      { kind: 'MODULE', module: 'CORE', students: 7, unitPaisa: 1000, amountPaisa: 7000 },
      { kind: 'MODULE', module: 'ATTENDANCE', students: 7, unitPaisa: 500, amountPaisa: 3500 },
      { kind: 'MINIMUM', module: null, students: null, unitPaisa: 9500, amountPaisa: 9500 },
    ]);
    expect(estimate.totalPaisa).toBe(20_000);
    // Above the minimum: no MINIMUM line.
    expect(
      billingMonthly({
        activeStudents: 30,
        modulePrices: prices,
        minimumPaisa: 20_000,
        pkg: null,
        modules: ['ATTENDANCE'],
      }),
    ).toMatchObject({ totalPaisa: 45_000 });
  });

  it('a module whose required module is off is not billed (SS-2b.10)', () => {
    const prices = { ...zeroModulePrices(), CORE: 1000, FEES: 300, ONLINE_PAYMENTS: 400 };
    const alone = billingMonthly({
      activeStudents: 2,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg: null,
      modules: ['ONLINE_PAYMENTS'],
    });
    expect(alone.lines.map((l) => l.module)).toEqual(['CORE']);
    const both = billingMonthly({
      activeStudents: 2,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg: null,
      modules: ['ONLINE_PAYMENTS', 'FEES'],
    });
    expect(both.lines.map((l) => l.module)).toEqual(['CORE', 'FEES', 'ONLINE_PAYMENTS']);
  });

  it('a package: the band of the active students, each module on outside it per student, no minimum', () => {
    const pkg = {
      modules: ['ATTENDANCE', 'FEES'],
      bands: [
        { upToStudents: 50, pricePaisa: 40_000 },
        { upToStudents: null, pricePaisa: 70_000 },
      ],
    };
    const prices = { ...zeroModulePrices(), CORE: 1000, FEES: 500, LIBRARY: 200 };
    const small = billingMonthly({
      activeStudents: 50,
      modulePrices: prices,
      minimumPaisa: 99_999,
      pkg,
      modules: ['LIBRARY', 'FEES'],
    });
    expect(small.lines).toEqual([
      { kind: 'PACKAGE', module: null, students: 50, unitPaisa: 40_000, amountPaisa: 40_000 },
      { kind: 'MODULE', module: 'LIBRARY', students: 50, unitPaisa: 200, amountPaisa: 10_000 },
    ]);
    expect(small.totalPaisa).toBe(50_000);
    const large = billingMonthly({
      activeStudents: 51,
      modulePrices: prices,
      minimumPaisa: 0,
      pkg,
      modules: [],
    });
    expect(large.totalPaisa).toBe(70_000);
  });

  it('nothing priced: ৳0, no line (no invoice is issued)', () => {
    expect(
      billingMonthly({
        activeStudents: 10,
        modulePrices: zeroModulePrices(),
        minimumPaisa: 0,
        pkg: null,
        modules: ['FEES'],
      }),
    ).toEqual({ lines: [], totalPaisa: 0 });
  });
});

describe('billingFirstInvoice', () => {
  const prices = { ...zeroModulePrices(), CORE: 1000, ATTENDANCE: 500 };
  const month = billingMonthly({
    activeStudents: 7,
    modulePrices: prices,
    minimumPaisa: 20_000,
    pkg: null,
    modules: ['ATTENDANCE'],
  });

  it('a mid-month start: each line × its days ÷ the month’s, the minimum too (the plan’s example)', () => {
    // 20 to 31 January: 12 of 31 days.
    const first = billingFirstInvoice(month, '2027-01-20');
    expect([first.days, first.monthDays]).toEqual([12, 31]);
    expect(first.lines.map((l) => [l.kind, l.module, l.amountPaisa])).toEqual([
      ['MODULE', 'CORE', 2710], // 7000 × 12 ÷ 31 = 2709.68
      ['MODULE', 'ATTENDANCE', 1355], // 3500 × 12 ÷ 31 = 1354.84
      ['MINIMUM', null, 3677], // 9500 × 12 ÷ 31 = 3677.42
    ]);
    expect(first.totalPaisa).toBe(2710 + 1355 + 3677);
  });

  it('a leap February counts 29 days; a start on the 1st is the whole month', () => {
    const leap = billingFirstInvoice(month, '2028-02-15');
    expect([leap.days, leap.monthDays]).toEqual([15, 29]);
    expect(leap.lines[0]!.amountPaisa).toBe(3621); // 7000 × 15 ÷ 29 = 3620.69
    expect(billingFirstInvoice(month, '2027-02-15').monthDays).toBe(28);
    const whole = billingFirstInvoice(month, '2027-03-01');
    expect(whole.lines.map((l) => l.amountPaisa)).toEqual(month.lines.map((l) => l.amountPaisa));
    expect(whole.totalPaisa).toBe(20_000);
  });

  it('half a paisa rounds up, just below half rounds down', () => {
    const one = (amountPaisa: number, start: string) =>
      billingFirstInvoice(
        {
          lines: [{ kind: 'MINIMUM', module: null, students: null, unitPaisa: 0, amountPaisa }],
          totalPaisa: amountPaisa,
        },
        start,
      ).totalPaisa;
    expect(one(1001, '2027-04-16')).toBe(501); // 1001 × 15 ÷ 30 = 500.5
    expect(one(999, '2027-04-16')).toBe(500); // 499.5
    expect(one(1000, '2027-01-31')).toBe(32); // 32.26
    expect(one(0, '2027-01-31')).toBe(0);
  });
});

describe('billingPaid (SS-5a.14)', () => {
  it('reads what a month’s invoice paid for: its package and modules, the modules billed beside it or on their own', () => {
    expect(
      billingPaid(
        {
          pricing: 'PACKAGE',
          package: {
            id: 'p1',
            nameBn: 'ক',
            nameEn: 'A',
            modules: ['FEES', 'ATTENDANCE'],
            bands: [
              { up_to_students: 100, price_paisa: 50_000 },
              { up_to_students: null, price_paisa: 80_000 },
            ],
          },
          modules: { LIBRARY: 300 },
        },
        true,
      ),
    ).toEqual({
      packageId: 'p1',
      // The package as it was paid (the review of #215, round 2, S1): /billing offers it again
      // within the month at these bands.
      package: {
        id: 'p1',
        nameBn: 'ক',
        nameEn: 'A',
        modules: ['FEES', 'ATTENDANCE'],
        bands: [
          { upToStudents: 100, pricePaisa: 50_000 },
          { upToStudents: null, pricePaisa: 80_000 },
        ],
      },
      modules: ['ATTENDANCE', 'FEES', 'LIBRARY'],
      backFree: true,
    });
    expect(
      billingPaid(
        { pricing: 'PER_STUDENT', minimumPaisa: 0, modules: { CORE: 1000, EXAMS: 50 } },
        true,
      ),
    ).toEqual({ packageId: null, package: null, modules: ['EXAMS'], backFree: true });
    expect(billingPaid({ pricing: 'FLAT', flatPaisa: 100 }, true)).toEqual({
      packageId: null,
      package: null,
      modules: [],
      backFree: true,
    });
  });

  it('after a platform admin’s change since the month was settled: the package is not offered back as it was paid, and nothing is free to switch back (the review of #215, round 2, S1)', () => {
    expect(
      billingPaid(
        {
          pricing: 'PACKAGE',
          package: {
            id: 'p1',
            nameBn: 'ক',
            nameEn: 'A',
            modules: ['FEES'],
            bands: [{ up_to_students: null, price_paisa: 50_000 }],
          },
          modules: { LIBRARY: 300 },
        },
        false,
      ),
    ).toEqual({ packageId: 'p1', package: null, modules: ['FEES', 'LIBRARY'], backFree: false });
  });

  it('none for an invoice without a paid setting', () => {
    expect(billingPaid(null, true)).toBeNull();
    expect(billingPaid('x', true)).toBeNull();
    expect(billingPaid([], true)).toBeNull();
  });
});

describe('the subscription payload', () => {
  it('lists the modules once, in the modules’ order', () => {
    const payload = billingSubscriptionPayload({
      packageId: null,
      modules: new Set(['LIBRARY', 'ATTENDANCE', 'FEES']),
      version,
      offerVersion: version,
    });
    expect(payload).toEqual({
      packageId: null,
      modules: ['ATTENDANCE', 'FEES', 'LIBRARY'],
      version,
      offerVersion: version,
    });
    expect(billingSubscriptionSchema.safeParse(payload).success).toBe(true);
  });

  it('refuses CORE, an unknown or repeated module, a package id that is no uuid, and a bad version', () => {
    const base = { packageId: null, modules: [], version, offerVersion: version };
    for (const bad of [
      { ...base, modules: ['CORE'] },
      { ...base, modules: ['NOPE'] },
      { ...base, modules: ['FEES', 'FEES'] },
      { ...base, packageId: 'not-a-uuid' },
      { ...base, version: 'x' },
      { ...base, offerVersion: 'A'.repeat(32) },
      { ...base, extra: true },
    ]) {
      expect(billingSubscriptionSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

// billing.ts is zod-free (the browser loads it): it orders the lines by its own list, which must
// be PRICED_MODULES' order (the database's `module_key`).
it('bills the modules in PRICED_MODULES’ order', () => {
  expect([...BILLED_MODULES]).toEqual([...PRICED_MODULES]);
});

// Self-serve step 5b (SS-5b.2, SS-5b.15): the owner's claim of a bKash payment. The database checks
// it again (platform_payment_claims' CHECKs and its guard); this is what the form refuses first.
describe('the bKash claim', () => {
  const invoiceId = '0f1e2d3c-4b5a-4978-8796-a5b4c3d2e1f0';

  // The review of #218, round 1 (N7): the last 8, since a uuid v7's first 8 are its time (two
  // invoices issued in the same minutes would share them).
  it('names the invoice by J and the last 8 letters and digits of its id, upper-cased', () => {
    expect(invoiceReference(invoiceId)).toBe('JC3D2E1F0');
    expect(invoiceReference('01a2c551-3a2f-7032-892a-403e1b11f64b')).toBe('J1B11F64B');
    expect(invoiceReference('01a2c551-3a2f-7032-892a-503e1b11f64c')).toBe('J1B11F64C');
  });

  it('takes a TrxID of 8 to 12 letters and digits, trimmed and upper-cased', () => {
    expect(normalizeClaimTrxId(' 9ab1cd2ef3 ')).toBe('9AB1CD2EF3');
    expect(normalizeClaimTrxId('ABCD1234')).toBe('ABCD1234');
    expect(normalizeClaimTrxId('ABCD1234EFGH')).toBe('ABCD1234EFGH');
    for (const bad of ['', 'ABC1234', 'ABCD1234EFGH5', 'ABCD-1234', 'ABCD 1234', 'অআ১২৩৪৫৬৭৮']) {
      expect(normalizeClaimTrxId(bad), bad).toBeNull();
    }
  });

  it('accepts a claim and gives the TrxID and the sender’s number as the database keeps them', () => {
    const parsed = billingClaimSchema.parse({
      invoiceId,
      trxId: ' 9ab1cd2ef3',
      senderNumber: '01711-000000',
      amountPaisa: 150_000,
    });
    expect(parsed).toEqual({
      invoiceId,
      trxId: '9AB1CD2EF3',
      senderNumber: '+8801711000000',
      amountPaisa: 150_000,
    });
  });

  it('refuses a bad TrxID, a number that is not a Bangladeshi mobile, an amount below ৳0.01 or not whole, and anything more', () => {
    const base = { invoiceId, trxId: 'ABCD1234', senderNumber: '01711000000', amountPaisa: 100 };
    expect(billingClaimSchema.safeParse(base).success).toBe(true);
    for (const bad of [
      { ...base, invoiceId: 'nope' },
      { ...base, trxId: 'ABC' },
      { ...base, senderNumber: '12345' },
      { ...base, amountPaisa: 0 },
      { ...base, amountPaisa: -5 },
      { ...base, amountPaisa: 10.5 },
      { ...base, amountPaisa: 2_147_483_648 },
      { ...base, status: 'APPROVED' },
    ]) {
      expect(billingClaimSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the platform’s side of a claim', () => {
  it('sets Jantrik’s bKash number as a Bangladeshi mobile in +880 form, or clears it with null', () => {
    expect(platformBkashNumberSchema.parse({ bkashNumber: '01811-000005' })).toEqual({
      bkashNumber: '+8801811000005',
    });
    expect(platformBkashNumberSchema.parse({ bkashNumber: null })).toEqual({ bkashNumber: null });
    for (const bad of [{ bkashNumber: '' }, { bkashNumber: '01211000000' }, {}]) {
      expect(platformBkashNumberSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('lists the waiting claims unless asked for another status', () => {
    expect(platformPaymentClaimQuerySchema.parse({})).toMatchObject({ status: 'PENDING' });
    expect(platformPaymentClaimQuerySchema.parse({ status: 'ALL' })).toMatchObject({
      status: 'ALL',
    });
    expect(platformPaymentClaimQuerySchema.safeParse({ status: 'PAID' }).success).toBe(false);
  });

  it('approves a whole positive amount and rejects with a reason of 3 to 500 characters', () => {
    expect(platformApproveClaimSchema.safeParse({ amountPaisa: 100 }).success).toBe(true);
    expect(platformApproveClaimSchema.safeParse({ amountPaisa: 0 }).success).toBe(false);
    expect(platformRejectClaimSchema.parse({ reason: '  No such TrxID  ' })).toEqual({
      reason: 'No such TrxID',
    });
    expect(platformRejectClaimSchema.safeParse({ reason: ' ab ' }).success).toBe(false);
    expect(platformRejectClaimSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(false);
  });
});

// Self-serve step 5c (SS-5c.9, SS-5c.10): the invoice SMS on its issue day, its due day and 7 days
// after it, in the institute's language. The amount is the invoice's own (no price in code), in
// Bangla digits in bn; the reference stays ASCII; the dates are day and month (the SMS goes within
// weeks of them). en in one segment ("Tk", not "৳"), bn in two.
describe('the invoice SMS', () => {
  const base = {
    duePaisa: 125_000,
    dueOn: '2027-01-10',
    reference: 'J1A2B3C4D',
    readOnlyOn: '2027-01-26',
  } as const;

  it('says the amount, the due date and the reference; the last one, the day read-only starts', () => {
    expect(INVOICE_REMINDER_KINDS).toEqual(['ISSUE', 'DUE', 'OVERDUE']);
    expect(invoiceSmsText({ ...base, locale: 'en', kind: 'ISSUE' })).toBe(
      'Jantrik: your invoice of Tk 1,250 is due on 10 Jan. Pay with reference J1A2B3C4D.',
    );
    expect(invoiceSmsText({ ...base, locale: 'en', kind: 'DUE' })).toBe(
      'Jantrik: your invoice of Tk 1,250 is due today, 10 Jan. Pay with reference J1A2B3C4D.',
    );
    expect(invoiceSmsText({ ...base, locale: 'en', kind: 'OVERDUE' })).toBe(
      'Jantrik: your invoice of Tk 1,250 was due on 10 Jan. Pay with reference J1A2B3C4D, ' +
        'or the institute is read-only from 26 Jan.',
    );
    expect(invoiceSmsText({ ...base, locale: 'bn', kind: 'ISSUE' })).toBe(
      'জান্ত্রিক: আপনার ৳১,২৫০ বিলের শেষ তারিখ ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ করুন।',
    );
    expect(invoiceSmsText({ ...base, locale: 'bn', kind: 'DUE' })).toBe(
      'জান্ত্রিক: আপনার ৳১,২৫০ বিলের শেষ তারিখ আজ, ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ করুন।',
    );
    expect(invoiceSmsText({ ...base, locale: 'bn', kind: 'OVERDUE' })).toBe(
      'জান্ত্রিক: আপনার ৳১,২৫০ বিলের শেষ তারিখ ছিল ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ ' +
        'করুন, নইলে ২৬ জানু থেকে শুধু দেখা যাবে।',
    );
    // What is left of a part payment, with its paisa.
    expect(invoiceSmsText({ ...base, duePaisa: 30_050, locale: 'en', kind: 'ISSUE' })).toContain(
      'Tk 300.50',
    );
    expect(invoiceSmsText({ ...base, duePaisa: 30_050, locale: 'bn', kind: 'ISSUE' })).toContain(
      '৳৩০০.৫০',
    );
  });

  it('stays short: en in one segment, bn in two, even for a large yearly invoice', () => {
    for (const duePaisa of [50, 125_000, 123_456_750]) {
      for (const kind of INVOICE_REMINDER_KINDS) {
        const en = smsLength(invoiceSmsText({ ...base, duePaisa, locale: 'en', kind }));
        expect(en, `${kind} ${duePaisa}`).toMatchObject({ encoding: 'GSM7', segments: 1 });
        const bn = smsLength(invoiceSmsText({ ...base, duePaisa, locale: 'bn', kind }));
        expect(bn.segments, `${kind} ${duePaisa}`).toBeLessThanOrEqual(2);
      }
    }
  });

  it('names the institute only if that adds no segment', () => {
    expect(invoiceSmsText({ ...base, locale: 'en', kind: 'ISSUE', name: 'Shapla School' })).toBe(
      "Jantrik: Shapla School's invoice of Tk 1,250 is due on 10 Jan. Pay with reference J1A2B3C4D.",
    );
    expect(invoiceSmsText({ ...base, locale: 'bn', kind: 'DUE', name: 'শাপলা স্কুল' })).toBe(
      'জান্ত্রিক: শাপলা স্কুল-এর ৳১,২৫০ বিলের শেষ তারিখ আজ, ১০ জানু। রেফারেন্স J1A2B3C4D দিয়ে পরিশোধ করুন।',
    );
    const long = 'Shapla Model High School and College of Science and Commerce';
    expect(invoiceSmsText({ ...base, locale: 'en', kind: 'OVERDUE', name: long })).toBe(
      invoiceSmsText({ ...base, locale: 'en', kind: 'OVERDUE' }),
    );
  });

  it('knows the unpaid exit’s cause, the list’s filter and the run’s skip', () => {
    expect(PLATFORM_SYSTEM_CAUSES).toContain('INVOICE_UNPAID');
    // An UNPAID exit lifted by the run after a void (the review of #220, round 1, M1).
    expect(PLATFORM_SYSTEM_CAUSES).toContain('INVOICE_VOIDED');
    expect(GENERATE_SKIP_REASONS).toContain('unpaid');
    expect(platformInstituteListQuerySchema.parse({ selfServe: 'UNPAID' }).selfServe).toBe(
      'UNPAID',
    );
  });
});
