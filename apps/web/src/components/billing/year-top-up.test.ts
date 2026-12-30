import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { yearTopUpValues } from './year-top-up';

// Self-serve step 5a-3 (SS-5a3.1): a yearly plan's month topped up is named alike on the owner's
// /billing and the platform's invoice dialog: the month, its own average and the year's count,
// in the page's language (Bangla digits in Bangla), with the real messages.

describe('a yearly month’s top-up, as both pages name it', () => {
  const messages: Record<string, Record<string, unknown>> = {};
  beforeAll(async () => {
    messages['bn'] = await loadMessages('bn');
    messages['en'] = await loadMessages('en');
  });
  const say = (locale: 'bn' | 'en', namespace: string, key: string) =>
    (
      createTranslator({
        locale,
        messages: messages[locale]! as never,
        namespace: namespace as never,
      }) as unknown as (key: string, values: Record<string, string>) => string
    )(key, yearTopUpValues({ month: '2027-03-01', students: 520, yearStudents: 465 }, locale));

  it('en: “Students above the yearly count, March 2027: 520 instead of 465”', () => {
    const text = 'Students above the yearly count, March 2027: 520 instead of 465';
    expect(say('en', 'billing', 'invoiceTopUp')).toBe(text);
    expect(say('en', 'platformBilling', 'lineYearTopUp')).toBe(text);
  });

  it('bn: the month and both counts in Bangla digits', () => {
    const text = 'বার্ষিক সংখ্যার বেশি শিক্ষার্থী, মার্চ ২০২৭: ৪৬৫ জনের বদলে ৫২০ জন';
    expect(say('bn', 'billing', 'invoiceTopUp')).toBe(text);
    expect(say('bn', 'platformBilling', 'lineYearTopUp')).toBe(text);
  });

  it('a thousand and more: grouped as each language groups it', () => {
    const values = yearTopUpValues(
      { month: '2027-03-01', students: 1250, yearStudents: 1000 },
      'bn',
    );
    expect(values).toEqual({ month: 'মার্চ ২০২৭', students: '১,২৫০', year: '১,০০০' });
  });
});
