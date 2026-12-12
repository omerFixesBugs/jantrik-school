'use client';

import { formatDate, type DayBook } from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AccountsTabs,
  NotStarted,
  PrintTitle,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import {
  MoneyCell,
  ReportHeader,
  ReportState,
  TD,
  TH,
  TH_END,
  useReport,
} from '@/components/accounts/report-kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';

export default function DayBookPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <DayBookScreen />
      </div>
    </PageGate>
  );
}

/** Every voucher of a day with its lines; a void one listed, struck through and not counted. */
function DayBookScreen() {
  const t = useTranslations('accounts.dayBook');
  const tCommon = useTranslations('accounts.common');
  const tVoucher = useTranslations('accounts.voucher');
  const tTypes = useTranslations('accounts.types');
  const locale = useLocale() as Locale;
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const [picked, setPicked] = useState('');
  const date = picked || today;
  const ok = !!date && date <= today;
  const path = `/accounts/reports/day-book?date=${date}`;
  const report = useReport<DayBook>('day-book', path, ok);

  if (setup.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  if (!setup.data.settings) return <NotStarted />;

  return (
    <div className="print-area flex flex-col gap-(--section-gap)" data-testid="report-day-book">
      <ReportHeader
        title={t('title')}
        intro={t('intro')}
        csvPath={path.replace('/day-book?', '/day-book/csv?')}
        csvName={`day-book-${date}.csv`}
        ready={ok && !!report.data}
      >
        <div className="max-w-xs">
          <TextField
            id="day-book-date"
            type="date"
            label={t('date')}
            value={date}
            max={today}
            onChange={setPicked}
          />
        </div>
      </ReportHeader>
      <PrintTitle title={t('title')} lines={[formatDate(date, locale, 'long')]} />
      {ok && (
        <ReportState query={report}>
          {(r) =>
            r.vouchers.length === 0 ? (
              <p className="text-muted-foreground">{t('empty')}</p>
            ) : (
              <div className="bg-card rounded-card overflow-x-auto border print:border-0">
                <table className="w-full text-sm" data-testid="day-book-table">
                  <thead>
                    <tr className="border-b">
                      <th className={TH}>{t('voucher')}</th>
                      <th className={TH}>{tVoucher('account')}</th>
                      <th className={TH_END}>{tVoucher('debit')}</th>
                      <th className={TH_END}>{tVoucher('credit')}</th>
                    </tr>
                  </thead>
                  {r.vouchers.map((v) => (
                    <tbody
                      key={v.id}
                      className={`border-b ${v.status === 'VOID' ? 'line-through opacity-70' : ''}`}
                      data-testid="day-book-voucher"
                      data-status={v.status}
                    >
                      <tr>
                        <td className={TD} colSpan={4}>
                          <Link href={`/accounts/vouchers/${v.id}`} className="text-link font-mono">
                            {v.number}
                          </Link>{' '}
                          · {tTypes(v.type)} · {v.narration}
                          {v.status === 'VOID' && (
                            <span className="ms-2 inline-block no-underline">
                              <StatusPill kind="void">{tCommon('void')}</StatusPill>
                            </span>
                          )}
                        </td>
                      </tr>
                      {v.lines.map((l) => (
                        <tr key={l.lineNo}>
                          <td className={TD} />
                          <td className={TD}>
                            {label(l.account)}
                            <span className="text-muted-foreground block text-xs">
                              {name(l.fund)}
                            </span>
                          </td>
                          <MoneyCell paisa={l.side === 'DEBIT' ? l.amountPaisa : 0} blankZero />
                          <MoneyCell paisa={l.side === 'CREDIT' ? l.amountPaisa : 0} blankZero />
                        </tr>
                      ))}
                    </tbody>
                  ))}
                  <tfoot>
                    <tr className="font-semibold" data-testid="day-book-total">
                      <td className={TD} colSpan={2}>
                        {tCommon('total')}
                      </td>
                      <MoneyCell paisa={r.debitPaisa} />
                      <MoneyCell paisa={r.creditPaisa} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          }
        </ReportState>
      )}
    </div>
  );
}
