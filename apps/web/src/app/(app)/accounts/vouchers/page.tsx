'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  VOUCHER_TYPES,
  formatDate,
  monthSoFar,
  reportRangeOk,
  type VoucherType,
  type VouchersPage,
} from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  AccountsTabs,
  Money,
  NotStarted,
  PeriodFields,
  accountKeys,
  useAccountsError,
  useSetup,
} from '@/components/accounts/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function VouchersPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <VoucherList />
      </div>
    </PageGate>
  );
}

const PAGE_SIZE = 50;

/** The vouchers of a period (this month by default), newest first, by type; void ones marked. */
function VoucherList() {
  const t = useTranslations('accounts.vouchers');
  const tCommon = useTranslations('accounts.common');
  const tTypes = useTranslations('accounts.types');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useAccountsError();
  const setup = useSetup();
  const today = setup.data?.today ?? '';
  const month = today ? monthSoFar(today) : { from: '', to: '' };
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const from = period?.from ?? month.from;
  const to = period?.to ?? month.to;
  const [type, setType] = useState<VoucherType | ''>('');
  const [page, setPage] = useState(1);
  const ok = !!from && !!to && reportRangeOk(from, to) && to <= today;
  const query = `from=${from}&to=${to}${type ? `&type=${type}` : ''}&page=${page}&pageSize=${PAGE_SIZE}`;
  const list = useQuery({
    queryKey: accountKeys.vouchers(session?.tenant?.id, query),
    queryFn: () => client.api<VouchersPage>(`/accounts/vouchers?${query}`),
    enabled: ok,
    placeholderData: keepPreviousData,
  });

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
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="vouchers">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <ButtonLink href="/accounts/vouchers/new" data-testid="vouchers-new">
          <PlusIcon aria-hidden />
          {t('new')}
        </ButtonLink>
      </div>
      <div className="flex flex-col gap-(--gap) sm:flex-row sm:items-end">
        <PeriodFields
          idPrefix="vouchers"
          from={from}
          to={to}
          today={today}
          onChange={(f, tt) => {
            setPeriod({ from: f, to: tt });
            setPage(1);
          }}
          error={ok ? null : tCommon('badPeriod')}
        />
        <SelectField
          id="vouchers-type"
          label={t('type')}
          value={type}
          onChange={(v) => {
            setType(v as VoucherType | '');
            setPage(1);
          }}
          placeholder={t('allTypes')}
          options={VOUCHER_TYPES.map((v) => ({ value: v, label: tTypes(v) }))}
        />
      </div>
      {!ok ? null : list.isPending ? (
        <Skeleton className="h-64 w-full" aria-busy="true" />
      ) : list.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(list.error)}`}
          onRetry={() => void list.refetch()}
        />
      ) : list.data.items.length === 0 ? (
        <p className="text-muted-foreground">{t('empty')}</p>
      ) : (
        <>
          <ul className="bg-card rounded-card divide-y border" data-testid="vouchers-list">
            {list.data.items.map((v) => (
              <li
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                data-testid="voucher-row"
                data-status={v.status}
              >
                <div className="flex min-w-0 flex-col">
                  <Link href={`/accounts/vouchers/${v.id}`} className="text-link font-mono text-sm">
                    {v.number}
                  </Link>
                  <span className="break-words">{v.narration}</span>
                  <span className="text-muted-foreground text-sm">
                    {formatDate(v.date, locale)} · {tTypes(v.type)}
                    {v.purpose !== 'ORDINARY' ? ` · ${t(`purpose.${v.purpose}`)}` : ''}
                    {v.posted ? ` · ${t('posted')}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {v.status === 'VOID' && <StatusPill kind="void">{tCommon('void')}</StatusPill>}
                  <Money
                    paisa={v.totalPaisa}
                    className={`font-semibold ${v.status === 'VOID' ? 'line-through' : ''}`}
                  />
                </div>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="flex items-center justify-between gap-2">
              <Button variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                {tCommon('previous')}
              </Button>
              <span className="text-sm">{t('page', { page, pages })}</span>
              <Button
                variant="outline"
                disabled={page >= pages}
                onClick={() => setPage((p) => p + 1)}
              >
                {tCommon('next')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
