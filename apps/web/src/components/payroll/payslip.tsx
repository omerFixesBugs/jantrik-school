'use client';

import { formatCount, formatDate, formatTaka, type PayrollPayslipView } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Money, useLabel, useMonth, usePersonName } from './kit';

/**
 * One payslip (docs/payroll.md → Payslips), the same on a phone and on paper: the institute's
 * name as the fee receipt prints it (PB-6), the person, the month, earnings and deductions line
 * by line, gross, deductions and net; a deduction the pay did not cover shows what was due and
 * what was not deducted, and the payslip the total not deducted (PB-45); the employer's share
 * apart (never in the net). Black on
 * white; a void one says VOID in words, with the reason; a draft says so. The payslip number,
 * the employee code and the masked account are identifiers (ASCII digits); amounts and dates
 * follow the language.
 *
 * Printing: `.exam-page` inside an `.exam-print.print-area` gives one A4 portrait page per
 * payslip (globals.css, shared with report cards).
 */
export function PayslipDocument({
  payslip: p,
  note,
  className,
}: {
  payslip: PayrollPayslipView;
  note?: string | null;
  className?: string;
}) {
  const t = useTranslations('payroll.payslip');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { data } = useMeContext();
  const label = useLabel();
  const month = useMonth();
  const person = usePersonName();
  const isVoid = p.status === 'VOID';
  const earnings = p.lines.filter((l) => l.kind === 'EARNING');
  const deductions = p.lines.filter((l) => l.kind === 'DEDUCTION');
  const employer = p.lines.filter((l) => l.kind === 'EMPLOYER');
  const lineLabel = (l: PayrollPayslipView['lines'][number]) =>
    l.arrearsMonth
      ? `${label(l.labelBn, l.labelEn)} (${month(l.arrearsMonth)})`
      : label(l.labelBn, l.labelEn);

  return (
    <article
      className={cn(
        'exam-page relative mx-auto flex w-full max-w-[190mm] flex-col gap-3 border bg-white p-4 text-sm text-black',
        className,
      )}
      data-testid="payslip"
      data-status={p.status}
      aria-label={`${t('title')} ${p.number ?? ''}`}
    >
      {isVoid && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
        >
          <span className="-rotate-12 rounded border-4 border-black px-4 py-1 text-5xl font-bold tracking-wide opacity-25">
            {t('void')}
          </span>
        </div>
      )}
      <header className="flex flex-col items-center gap-0.5 border-b border-black pb-2 text-center">
        <p className="text-base font-bold">{data?.tenant.name}</p>
        <p className="font-semibold">
          {t('title')} · {month(p.month)}
        </p>
        {p.status === 'DRAFT' && <p className="text-xs font-semibold">{t('draft')}</p>}
      </header>

      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('number')}:</dt>
          <dd className="font-mono font-semibold whitespace-nowrap" data-testid="payslip-number">
            {p.number ?? '—'}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('month')}:</dt>
          <dd>{month(p.month)}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('employee')}:</dt>
          <dd className="font-semibold">{person(p)}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('code')}:</dt>
          <dd className="font-mono whitespace-nowrap">{p.employeeCode}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('designation')}:</dt>
          <dd>{label(p.designationBn, p.designationEn)}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('days')}:</dt>
          <dd>
            {tCommon('days', {
              paid: formatCount(p.daysPaid, locale),
              total: formatCount(p.daysInMonth, locale),
            })}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt className="shrink-0">{t('payout')}:</dt>
          <dd>
            {tCommon(`method.${p.payoutMethod}`)}
            {p.payoutMasked && <span className="font-mono"> ••••{p.payoutMasked}</span>}
          </dd>
        </div>
        {p.issuedAt && (
          <div className="flex flex-wrap gap-x-1">
            <dt className="shrink-0">{t('issued')}:</dt>
            <dd>{formatDate(p.issuedAt.slice(0, 10), locale, 'long')}</dd>
          </div>
        )}
      </dl>

      <div className="grid gap-3 sm:grid-cols-2">
        <LineTable
          title={t('earnings')}
          lines={earnings.map((l) => ({ id: l.id, label: lineLabel(l), paisa: l.amountPaisa }))}
          totalLabel={tCommon('gross')}
          totalPaisa={p.grossPaisa}
          testId="payslip-earnings"
        />
        <LineTable
          title={t('deductions')}
          lines={deductions.map((l) => ({
            id: l.id,
            label: lineLabel(l),
            paisa: l.amountPaisa,
            note:
              l.wantedPaisa > l.amountPaisa
                ? t('lineCut', {
                    wanted: formatTaka(l.wantedPaisa, locale),
                    cut: formatTaka(l.wantedPaisa - l.amountPaisa, locale),
                  })
                : undefined,
          }))}
          totalLabel={tCommon('deductions')}
          totalPaisa={p.deductionsPaisa}
          testId="payslip-deductions"
        />
      </div>

      <p className="flex items-baseline justify-between gap-3 border-y border-black py-2 text-base font-bold">
        <span>{t('net')}</span>
        <Money paisa={p.netPaisa} testId="payslip-net" />
      </p>
      {p.shortfallPaisa > 0 && (
        <p
          className="flex items-baseline justify-between gap-3 font-semibold"
          data-testid="payslip-shortfall"
        >
          <span>{t('shortfall')}</span>
          <Money paisa={p.shortfallPaisa} />
        </p>
      )}
      {employer.length > 0 && (
        <p className="text-xs">
          {t('employer')}:{' '}
          {employer.map((l, i) => (
            <span key={l.id}>
              {i > 0 ? ', ' : ''}
              {lineLabel(l)} <Money paisa={l.amountPaisa} />
            </span>
          ))}
        </p>
      )}
      {isVoid && p.voidReason && (
        <p className="font-semibold" data-testid="payslip-void-reason">
          {t('voidReason', { reason: p.voidReason })}
        </p>
      )}
      {note && <p className="text-xs whitespace-pre-line">{note}</p>}
      <div className="mt-10 grid grid-cols-2 gap-8">
        <p className="border-t border-black pt-1 text-center text-xs">{t('received')}</p>
        <p className="border-t border-black pt-1 text-center text-xs">{t('sign')}</p>
      </div>
    </article>
  );
}

function LineTable({
  title,
  lines,
  totalLabel,
  totalPaisa,
  testId,
}: {
  title: string;
  lines: { id: string; label: string; paisa: number; note?: string }[];
  totalLabel: string;
  totalPaisa: number;
  testId: string;
}) {
  return (
    <table className="w-full border-collapse text-sm" data-testid={testId}>
      <caption className="pb-1 text-start font-semibold">{title}</caption>
      <tbody>
        {lines.map((l) => (
          <tr key={l.id} className="border-b border-dotted border-black/40">
            <td className="py-1 pe-2 break-words">
              {l.label}
              {l.note && (
                <span className="block text-xs" data-testid="payslip-line-cut">
                  {l.note}
                </span>
              )}
            </td>
            <td className="py-1 text-end whitespace-nowrap">
              <Money paisa={l.paisa} />
            </td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="font-semibold">
          <td className="pt-1 pe-2">{totalLabel}</td>
          <td className="pt-1 text-end whitespace-nowrap">
            <Money paisa={totalPaisa} />
          </td>
        </tr>
      </tfoot>
    </table>
  );
}
