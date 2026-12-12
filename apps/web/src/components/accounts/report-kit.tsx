'use client';

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PostingStatusView } from '@jantrik/shared';
import { formatTaka } from '@jantrik/shared';
import { DownloadIcon, PrinterIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { LoadError } from '@/components/fees/counter/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { accountKeys, downloadCsv, keepPostingStatus, useAccountsError } from './kit';
import { PostingBanner } from './posting';

/** A report from the API, kept on screen while the next period loads (its posting status kept). */
export function useReport<T extends { posting?: PostingStatusView }>(
  name: string,
  path: string,
  enabled: boolean,
) {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: accountKeys.report(session?.tenant?.id, name, path),
    queryFn: async () =>
      keepPostingStatus(queryClient, session?.tenant?.id, await client.api<T>(path)),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** A report's title row with its CSV and print buttons (never printed), then what waits to be posted. */
export function ReportHeader({
  title,
  intro,
  csvPath,
  csvName,
  ready,
  children,
}: {
  title: string;
  intro?: string;
  csvPath: string;
  csvName: string;
  ready: boolean;
  children?: ReactNode;
}) {
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = useAccountsError();
  const [downloading, setDownloading] = useState(false);
  const csv = async () => {
    setDownloading(true);
    try {
      await downloadCsv(
        client,
        `${csvPath}${csvPath.includes('?') ? '&' : '?'}locale=${locale}`,
        csvName,
      );
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setDownloading(false);
    }
  };
  return (
    <>
      <div className="flex flex-col gap-3 print:hidden">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="text-xl font-semibold">{title}</h2>
            {intro && <p className="text-muted-foreground max-w-prose text-sm">{intro}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void csv()}
              disabled={!ready || downloading}
              data-testid="report-csv"
            >
              <DownloadIcon aria-hidden />
              {tCommon('csv')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.print()}
              disabled={!ready}
              data-testid="report-print"
            >
              <PrinterIcon aria-hidden />
              {tCommon('print')}
            </Button>
          </div>
        </div>
        {children}
      </div>
      {/* 3b: the fees' and donations' money not in the books yet (on paper too). */}
      <PostingBanner fromReport />
    </>
  );
}

/** The state of a report's query: loading, failed, or the body. */
export function ReportState<T>({
  query,
  children,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: unknown;
    data: T | undefined;
    refetch: () => unknown;
  };
  children: (data: T) => ReactNode;
}) {
  const tCommon = useTranslations('accounts.common');
  const describe = useAccountsError();
  if (query.isPending) return <Skeleton className="h-64 w-full" aria-busy="true" />;
  if (query.isError && !query.data) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(query.error)}`}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return query.data ? <>{children(query.data)}</> : null;
}

/** A balance with its side: "৳১,২০০ ডে." (debit) or "৳৩০০ ক্রে." (credit); never a bare minus. */
export function Balance({ paisa, className }: { paisa: number; className?: string }) {
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  if (paisa === 0)
    return <span className={`tabular-nums ${className ?? ''}`}>{formatTaka(0, locale)}</span>;
  return (
    <span className={`tabular-nums ${className ?? ''}`}>
      {formatTaka(Math.abs(paisa), locale)} {paisa > 0 ? tCommon('dr') : tCommon('cr')}
    </span>
  );
}

/** A table cell for money: right-aligned, blank for 0 when `blankZero`. */
export function MoneyCell({ paisa, blankZero = false }: { paisa: number; blankZero?: boolean }) {
  const locale = useLocale() as Locale;
  return (
    <td className="num px-3 py-2 text-end whitespace-nowrap tabular-nums">
      {blankZero && paisa === 0 ? '' : formatTaka(paisa, locale)}
    </td>
  );
}

export const TH = 'px-3 py-2 text-start font-medium';
export const TH_END = 'px-3 py-2 text-end font-medium';
export const TD = 'px-3 py-2';
