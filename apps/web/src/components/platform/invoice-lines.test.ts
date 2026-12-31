import type { PlatformInvoiceDetail, PlatformInvoiceLine } from '@jantrik/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InvoiceLines } from './invoice-dialog';

// One invoice's lines in the platform's dialog (self-serve 5a-2, SS-5a2.7 and SS-5a2.9): a
// self-serve institute's per-student lines bill the count its invoice's rule set (`studentsRule`,
// the review of #217, round 1, N5): the average daily count, or the students active on the
// invoice's day when more; catch-up lines, an average of their days; and a month's own average
// above its billed count is a line of its own. Messages: each call's namespace, key and values, as
// text; dates and amounts through the shared formatters (en).

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, unknown>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(',')})`,
  useLocale: () => 'en',
}));

const line = (over: Partial<PlatformInvoiceLine>): PlatformInvoiceLine => ({
  kind: 'MODULE',
  module: 'CORE',
  package: null,
  catchUp: null,
  activeStudents: 128,
  yearStudents: null,
  unitPaisa: 1000,
  months: 1,
  amountPaisa: 128_000,
  ...over,
});
const invoice = (
  studentsRule: PlatformInvoiceDetail['studentsRule'],
  lines: PlatformInvoiceLine[],
): PlatformInvoiceDetail =>
  ({
    id: 'inv-1',
    studentsRule,
    lines,
    totalPaisa: lines.reduce((sum, l) => sum + l.amountPaisa, 0),
    paidPaisa: 0,
    payments: [],
  }) as unknown as PlatformInvoiceDetail;
const render = (inv: PlatformInvoiceDetail) =>
  renderToStaticMarkup(createElement(InvoiceLines, { invoice: inv, locale: 'en' }));

describe('the invoice dialog’s lines', () => {
  // Self-serve step 5a-3 (SS-5a3.1): a yearly month's top-up names its month, its own average and
  // the year's count; its detail, one month at the yearly rate after the discount.
  it('a yearly month’s top-up: its month, the average instead of the year’s count, at the yearly rate', () => {
    const html = render(
      invoice(null, [
        line({
          kind: 'YEAR_TOP_UP',
          module: null,
          catchUp: {
            from: '2027-03-01',
            to: '2027-03-31',
            pricing: 'PER_STUDENT',
            packageNameBn: null,
            packageNameEn: null,
          },
          activeStudents: 520,
          yearStudents: 465,
          unitPaisa: 49_500,
          amountPaisa: 49_500,
        }),
      ]),
    );
    expect(html).toContain('platformBilling.lineYearTopUp(month=March 2027,students=520,year=465)');
    expect(html).toContain('data-testid="year-top-up-line-detail"');
    expect(html).toContain('platformBilling.lineDetailYearTopUp()');
    expect(html).not.toContain('lineCatchUp');
  });

  it('a month’s students above its billed count: its own title, its days, the average and the unit', () => {
    const html = render(
      invoice('DAILY_AVERAGE', [
        line({
          kind: 'CATCH_UP_STUDENTS',
          module: null,
          catchUp: {
            from: '2027-03-01',
            to: '2027-03-31',
            pricing: 'PER_STUDENT',
            packageNameBn: null,
            packageNameEn: null,
          },
          activeStudents: 125,
          unitPaisa: 25_000,
          amountPaisa: 25_000,
        }),
      ]),
    );
    expect(html).toContain('platformBilling.lineCatchUpStudents(from=1 Mar 2027,to=31 Mar 2027)');
    expect(html).toContain('data-testid="catch-up-students-line-detail"');
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳250,students=125,count=average)',
    );
    // Not the setting change's title.
    expect(html).not.toContain('lineCatchUp(');
  });

  it('a self-serve institute’s per-student, package and setting-change lines say the count is an average', () => {
    const html = render(
      invoice('DAILY_AVERAGE', [
        line({}),
        line({
          kind: 'PACKAGE',
          module: null,
          package: { nameBn: 'মান', nameEn: 'Standard', fromStudents: 101, toStudents: 500 },
          unitPaisa: 300_000,
          amountPaisa: 300_000,
        }),
        line({
          kind: 'CATCH_UP',
          module: null,
          catchUp: {
            from: '2027-03-10',
            to: '2027-03-31',
            pricing: 'FLAT',
            packageNameBn: null,
            packageNameEn: null,
          },
          unitPaisa: 50_000,
          amountPaisa: 35_484,
        }),
      ]),
    );
    expect(html).toContain(
      'platformBilling.lineDetail(students=128,unit=৳10,months=1,count=average)',
    );
    expect(html).toMatch(
      /platformBilling\.lineDetailPackage\(band=[^)]*\),students=128,unit=৳3,000,months=1,count=average\)/,
    );
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳500,students=128,count=average)',
    );
    expect(html).not.toContain('count=invoiceDay');
    expect(html).not.toContain('count=counted');
  });

  it('when the students active on the invoice’s day set the count (more than the average), its own lines say so; a catch-up line is still an average of its days', () => {
    const html = render(
      invoice('INVOICE_DAY', [
        line({}),
        line({
          kind: 'PACKAGE',
          module: null,
          package: { nameBn: 'মান', nameEn: 'Standard', fromStudents: 101, toStudents: 500 },
          unitPaisa: 300_000,
          amountPaisa: 300_000,
        }),
        line({
          kind: 'CATCH_UP',
          module: null,
          catchUp: {
            from: '2027-03-10',
            to: '2027-03-31',
            pricing: 'FLAT',
            packageNameBn: null,
            packageNameEn: null,
          },
          activeStudents: 117,
          unitPaisa: 50_000,
          amountPaisa: 35_484,
        }),
      ]),
    );
    expect(html).toContain(
      'platformBilling.lineDetail(students=128,unit=৳10,months=1,count=invoiceDay)',
    );
    expect(html).toMatch(
      /platformBilling\.lineDetailPackage\(band=[^)]*\),students=128,unit=৳3,000,months=1,count=invoiceDay\)/,
    );
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳500,students=117,count=average)',
    );
  });

  // Self-serve step 5a-4 (SS-5a4.1): a period billed after it ended bills its own average, and
  // its own lines say so; a catch-up line on it is still an average of its days.
  it('billed after its period ended (its own average), its own lines say so; a catch-up line is still an average of its days', () => {
    const html = render(
      invoice('PERIOD_AVERAGE', [
        line({}),
        line({
          kind: 'PACKAGE',
          module: null,
          package: { nameBn: 'মান', nameEn: 'Standard', fromStudents: 101, toStudents: 500 },
          unitPaisa: 300_000,
          amountPaisa: 300_000,
        }),
        line({
          kind: 'CATCH_UP',
          module: null,
          catchUp: {
            from: '2027-03-10',
            to: '2027-03-31',
            pricing: 'FLAT',
            packageNameBn: null,
            packageNameEn: null,
          },
          activeStudents: 117,
          unitPaisa: 50_000,
          amountPaisa: 35_484,
        }),
      ]),
    );
    expect(html).toContain(
      'platformBilling.lineDetail(students=128,unit=৳10,months=1,count=periodAverage)',
    );
    expect(html).toMatch(
      /platformBilling\.lineDetailPackage\(band=[^)]*\),students=128,unit=৳3,000,months=1,count=periodAverage\)/,
    );
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳500,students=117,count=average)',
    );
  });

  it('on an invoice with no rule (a month first billed before 5a-2, billed again after it), a true-up line is still an average and a catch-up line says only “students”', () => {
    const catchUp = {
      from: '2027-03-10',
      to: '2027-03-31',
      pricing: 'FLAT' as const,
      packageNameBn: null,
      packageNameEn: null,
    };
    const html = render(
      invoice(null, [
        line({ kind: 'CATCH_UP_STUDENTS', module: null, catchUp, activeStudents: 131 }),
        line({ kind: 'CATCH_UP', module: null, catchUp, activeStudents: 117 }),
      ]),
    );
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳10,students=131,count=average)',
    );
    expect(html).toContain(
      'platformBilling.lineDetailCatchUp(unit=৳10,students=117,count=counted)',
    );
  });

  it('a platform-made institute’s lines count the students at the run, as before', () => {
    const html = render(invoice(null, [line({})]));
    expect(html).toContain(
      'platformBilling.lineDetail(students=128,unit=৳10,months=1,count=counted)',
    );
  });
});
