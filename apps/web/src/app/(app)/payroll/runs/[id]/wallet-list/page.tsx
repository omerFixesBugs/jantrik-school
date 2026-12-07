'use client';

import { useQuery } from '@tanstack/react-query';
import { formatTaka, type PayrollWalletListView } from '@jantrik/shared';
import { DownloadIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  PayrollTabs,
  downloadCsv,
  payrollKeys,
  useMonth,
  usePayrollError,
  usePersonName,
} from '@/components/payroll/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollWalletListPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Suspense>
          <WalletList />
        </Suspense>
      </div>
    </PageGate>
  );
}

/**
 * The bKash or Nagad list (docs/payroll.md → Payouts): who is paid by the wallet and what is left
 * to pay, to send from the institute's own app or portal; the TrxIDs are then recorded on the
 * run. Jantrik never sends money.
 */
function WalletList() {
  const t = useTranslations('payroll.wallet');
  const tAdvice = useTranslations('payroll.advice');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const person = usePersonName();
  const month = useMonth();
  const { id } = useParams<{ id: string }>();
  const method = useSearchParams().get('method') === 'NAGAD' ? 'NAGAD' : 'BKASH';
  const methodName = tCommon(`method.${method}`);
  const [downloading, setDownloading] = useState(false);
  const list = useQuery({
    queryKey: payrollKeys.wallet(session?.tenant?.id, id, method),
    queryFn: () =>
      client.api<PayrollWalletListView>(`/payroll/runs/${id}/wallet-list?method=${method}`),
  });
  if (list.isPending) return <Skeleton className="h-64 w-full" aria-busy="true" />;
  if (list.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(list.error)}`}
        onRetry={() => void list.refetch()}
      />
    );
  }
  const w = list.data;
  return (
    <div className="flex max-w-2xl flex-col gap-(--gap)" data-testid="payroll-wallet-list">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Link href={`/payroll/runs/${w.run.id}`} className="text-link w-fit text-sm">
            {tAdvice('back')}
          </Link>
          <h2 className="text-xl font-semibold">
            {t('title', { method: methodName, month: month(w.run.month) })}
          </h2>
          <p className="text-muted-foreground text-sm">{t('note', { method: methodName })}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={downloading || w.rows.length === 0}
          onClick={async () => {
            setDownloading(true);
            try {
              await downloadCsv(
                client,
                `/payroll/runs/${w.run.id}/wallet-list/csv?method=${method}`,
                `${method.toLowerCase()}-list-${w.run.month}.csv`,
              );
            } catch (err) {
              toast.error(describe(err));
            } finally {
              setDownloading(false);
            }
          }}
        >
          <DownloadIcon aria-hidden />
          {tAdvice('csv')}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">{tAdvice('csvNote')}</p>
      {w.missing.length > 0 && (
        <p className="text-warning text-sm" role="status" data-testid="payroll-wallet-missing">
          {t('missing', {
            method: methodName,
            names: w.missing.map((m) => `${m.employeeCode} ${m.name}`).join(', '),
          })}
        </p>
      )}
      {w.rows.length === 0 ? (
        <p className="text-muted-foreground">{t('empty', { method: methodName })}</p>
      ) : (
        <ul className="bg-card rounded-card divide-y border">
          {w.rows.map((r) => (
            <li
              key={r.payslipId}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-medium break-words">
                  <span className="font-mono">{r.employeeCode}</span> · {person(r)}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t('wallet')} <span className="font-mono">{r.walletNo}</span>
                </span>
                {r.accountChanged && (
                  <span className="text-warning text-xs">{tAdvice('changed')}</span>
                )}
              </span>
              <Money paisa={r.amountPaisa} className="font-semibold" />
            </li>
          ))}
          <li className="flex justify-between px-3 py-2 font-semibold">
            <span>{tAdvice('total')}</span>
            <span className="tabular-nums">{formatTaka(w.totalPaisa, locale)}</span>
          </li>
        </ul>
      )}
    </div>
  );
}
