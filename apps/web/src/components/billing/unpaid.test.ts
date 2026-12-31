import type { BillingInvoice } from '@jantrik/shared';
import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { dayText } from './billing-invoices';
import { invoiceReadOnlyNote, unpaidStanding } from './unpaid';

// Self-serve step 5c (SS-5c.11): /billing says the day read-only starts under an open invoice past
// its due date (the later day, and why, with a claim waiting), and the `unpaid` state says read-only
// from (or since) that day and that paying lifts it at once; the owners' strip and notice, the
// platform's filter, badge, audit cause, the button's skip and the SMS usage say the same. bn and
// en, with the real messages; dates and counts in Bangla digits in Bangla.

const invoice = (over: Partial<BillingInvoice> = {}): BillingInvoice => ({
  id: '0190f000-0000-7000-8000-000000000011',
  periodStart: '2027-01-01',
  periodEnd: '2027-01-31',
  issuedOn: '2027-01-01',
  dueOn: '2027-01-10',
  status: 'ISSUED',
  totalPaisa: 125_000,
  paidPaisa: 0,
  reference: 'J00000011',
  topUps: [],
  readOnlyFrom: '2027-01-26',
  readOnlyDelayed: false,
  ...over,
});

describe('the read-only day on /billing', () => {
  // The API sends the day under an open invoice past its due date only (the database counts the
  // grace, from the day a back-dated invoice was written: the review of #220, round 1, S2), and
  // it is the institute's day (N1); the page shows what it sends.
  it('under an open invoice the API gives a day for only', () => {
    expect(invoiceReadOnlyNote(invoice())).toEqual({ key: 'invoiceReadOnly', date: '2027-01-26' });
    expect(
      invoiceReadOnlyNote(invoice({ readOnlyFrom: '2027-01-29', readOnlyDelayed: true })),
    ).toEqual({ key: 'invoiceReadOnlyDelayed', date: '2027-01-29' });
    expect(invoiceReadOnlyNote(invoice({ status: 'PAID' }))).toBeNull();
    expect(invoiceReadOnlyNote(invoice({ readOnlyFrom: null }))).toBeNull();
  });

  it('the unpaid state: read-only from a day ahead, or since a day once read-only', () => {
    const view = { state: 'unpaid', status: 'ACTIVE', readOnlyFrom: '2027-01-26' } as const;
    expect(unpaidStanding(view)).toEqual({ key: 'state_unpaid', date: '2027-01-26' });
    expect(unpaidStanding({ ...view, status: 'ARCHIVED' })).toEqual({
      key: 'state_unpaidReadOnly',
      date: '2027-01-26',
    });
    expect(unpaidStanding({ ...view, state: 'active' })).toBeNull();
    expect(unpaidStanding({ ...view, readOnlyFrom: null })).toBeNull();
  });
});

describe('the words, in both languages', () => {
  const messages: Record<string, Record<string, unknown>> = {};
  beforeAll(async () => {
    messages['bn'] = await loadMessages('bn');
    messages['en'] = await loadMessages('en');
  });
  const say = (
    locale: 'bn' | 'en',
    namespace: string,
    key: string,
    values: Record<string, string> = {},
  ) =>
    (
      createTranslator({
        locale,
        messages: messages[locale]! as never,
        namespace: namespace as never,
      }) as unknown as (key: string, values: Record<string, string>) => string
    )(key, values);

  it('en', () => {
    const date = dayText('2027-01-26', 'en');
    // N1: more than one invoice may be overdue; paying every overdue one opens it again.
    expect(say('en', 'billing', 'invoiceReadOnly', { date })).toBe(
      'Unless every overdue invoice is paid by then, your institute becomes read-only on 26 Jan 2027.',
    );
    expect(say('en', 'billing', 'invoiceReadOnlyDelayed', { date })).toBe(
      'Your bKash claim is waiting to be checked: unless every overdue invoice is paid by then, your institute becomes read-only on 26 Jan 2027.',
    );
    expect(say('en', 'billing', 'state_unpaid', { date })).toBe(
      'An invoice was not paid in time: your institute becomes read-only on 26 Jan 2027. Paying every overdue invoice lifts this at once.',
    );
    expect(say('en', 'billing', 'state_unpaidReadOnly', { date })).toBe(
      'An invoice was not paid in time: your institute is read-only since 26 Jan 2027. Paying every overdue invoice opens it again at once.',
    );
    expect(say('en', 'shell', 'readOnlyUnpaid')).toBe(
      'This institute is read-only: an invoice was not paid in time. Owners can still read everything and download the full data export; paying every overdue invoice opens it again at once.',
    );
    expect(say('en', 'shell', 'readOnlyPay')).toBe('Pay the invoice');
    expect(say('en', 'dashboard', 'exitNoticeUnpaid', { date })).toBe(
      'An invoice was not paid in time: this institute is read-only from 26 Jan 2027. Paying every overdue invoice opens it again at once.',
    );
    expect(say('en', 'dashboard', 'exitNoticePay')).toBe('Pay the invoice');
    expect(say('en', 'platformInstitutes', 'selfServe_UNPAID')).toBe('Read-only, invoice unpaid');
    expect(say('en', 'platformInstitutes', 'exitCancelUnpaidNote')).toBe(
      'The system recorded this exit because an invoice was not paid in time. If an invoice is still open past its grace, the next daily run (9:00 am) records it again: first record the payment or void the invoice, then cancel.',
    );
    expect(say('en', 'platform', 'cause_INVOICE_UNPAID')).toBe('Invoice unpaid');
    expect(say('en', 'platform', 'cause_INVOICE_PAID')).toBe('Invoice paid');
    // An UNPAID exit lifted after a void (the review of #220, round 1, M1).
    expect(say('en', 'platform', 'cause_INVOICE_VOIDED')).toBe('Invoice voided');
    expect(say('en', 'platformBilling', 'skipped_unpaid', { count: '3' })).toBe(
      'Read-only for an unpaid invoice: 3',
    );
    expect(say('en', 'platformUsage', 'loginSms')).toBe('Login codes, trial and invoice reminders');
  });

  it('bn: the dates and counts in Bangla digits', () => {
    const date = dayText('2027-01-26', 'bn');
    expect(date).toBe('২৬ জানু, ২০২৭');
    expect(say('bn', 'billing', 'invoiceReadOnly', { date })).toBe(
      'এর মধ্যে সব বকেয়া বিল পরিশোধ না হলে ২৬ জানু, ২০২৭ থেকে আপনার প্রতিষ্ঠান শুধু দেখার জন্য হবে।',
    );
    expect(say('bn', 'billing', 'invoiceReadOnlyDelayed', { date })).toBe(
      'আপনার বিকাশ দাবি যাচাইয়ের অপেক্ষায়: এর মধ্যে সব বকেয়া বিল পরিশোধ না হলে ২৬ জানু, ২০২৭ থেকে আপনার প্রতিষ্ঠান শুধু দেখার জন্য হবে।',
    );
    expect(say('bn', 'billing', 'state_unpaid', { date })).toBe(
      'একটি বিল সময়মতো পরিশোধ হয়নি: ২৬ জানু, ২০২৭ থেকে আপনার প্রতিষ্ঠান শুধু দেখার জন্য হবে। সব বকেয়া বিল পরিশোধ করলে সঙ্গে সঙ্গে তা উঠে যাবে।',
    );
    expect(say('bn', 'billing', 'state_unpaidReadOnly', { date })).toBe(
      'একটি বিল সময়মতো পরিশোধ হয়নি: ২৬ জানু, ২০২৭ থেকে আপনার প্রতিষ্ঠান শুধু দেখার জন্য। সব বকেয়া বিল পরিশোধ করলে প্রতিষ্ঠান সঙ্গে সঙ্গে আবার খুলবে।',
    );
    expect(say('bn', 'shell', 'readOnlyUnpaid')).toBe(
      'এই প্রতিষ্ঠান এখন শুধু দেখার জন্য: একটি বিল সময়মতো পরিশোধ হয়নি। মালিকেরা এখনো সব দেখতে ও পুরো তথ্যের এক্সপোর্ট ডাউনলোড করতে পারেন; সব বকেয়া বিল পরিশোধ করলে প্রতিষ্ঠান সঙ্গে সঙ্গে আবার খুলবে।',
    );
    expect(say('bn', 'shell', 'readOnlyPay')).toBe('বিল পরিশোধ করুন');
    expect(say('bn', 'dashboard', 'exitNoticeUnpaid', { date })).toBe(
      'একটি বিল সময়মতো পরিশোধ হয়নি: ২৬ জানু, ২০২৭ থেকে এই প্রতিষ্ঠান শুধু দেখার জন্য। সব বকেয়া বিল পরিশোধ করলে সঙ্গে সঙ্গে আবার খুলবে।',
    );
    expect(say('bn', 'platformInstitutes', 'selfServe_UNPAID')).toBe(
      'বিল বকেয়ায় শুধু দেখার জন্য',
    );
    expect(say('bn', 'platform', 'cause_INVOICE_UNPAID')).toBe('বিল অপরিশোধিত');
    expect(say('bn', 'platform', 'cause_INVOICE_PAID')).toBe('বিল পরিশোধিত');
    expect(say('bn', 'platform', 'cause_INVOICE_VOIDED')).toBe('বিল বাতিল');
    expect(say('bn', 'platformBilling', 'skipped_unpaid', { count: '৩' })).toBe(
      'বিল বকেয়ায় শুধু দেখার জন্য: ৩টি',
    );
    expect(say('bn', 'platformUsage', 'loginSms')).toBe('লগইন কোড, ট্রায়াল ও বিলের রিমাইন্ডার');
  });
});
