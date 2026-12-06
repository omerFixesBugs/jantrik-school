'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatDate, type AccountsOverview } from '@jantrik/shared';
import {
  ArrowDownToLineIcon,
  ArrowLeftRightIcon,
  ArrowUpFromLineIcon,
  NotebookPenIcon,
  RepeatIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  AccountsTabs,
  LockNote,
  Money,
  NotStarted,
  accountKeys,
  keepPostingStatus,
  useAccountLabel,
  useAccountsError,
  useName,
} from '@/components/accounts/kit';
import { PostingBanner } from '@/components/accounts/posting';
import { LoadError } from '@/components/fees/counter/kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function AccountsPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Overview />
      </div>
    </PageGate>
  );
}

/** The books at a glance: what to enter, each fund's money, each cash and bank account, the month. */
function Overview() {
  const t = useTranslations('accounts.overview');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useAccountsError();
  const name = useName();
  const label = useAccountLabel();
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: accountKeys.overview(session?.tenant?.id),
    queryFn: async () =>
      keepPostingStatus(
        queryClient,
        session?.tenant?.id,
        await client.api<AccountsOverview>('/accounts/overview'),
      ),
  });

  if (overview.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (overview.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(overview.error)}`}
        onRetry={() => void overview.refetch()}
      />
    );
  }
  const o = overview.data;
  if (!o.settings) return <NotStarted />;

  const actions = [
    { href: '/accounts/vouchers/new?type=RECEIPT', icon: ArrowDownToLineIcon, key: 'receipt' },
    { href: '/accounts/vouchers/new?type=PAYMENT', icon: ArrowUpFromLineIcon, key: 'payment' },
    { href: '/accounts/vouchers/new?type=CONTRA', icon: RepeatIcon, key: 'contra' },
    { href: '/accounts/vouchers/new?type=JOURNAL', icon: NotebookPenIcon, key: 'journal' },
    { href: '/accounts/transfer', icon: ArrowLeftRightIcon, key: 'transfer' },
  ] as const;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="accounts-overview">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <p className="text-muted-foreground text-sm">
          {t('since', { date: formatDate(o.settings.booksStartDate, locale, 'long') })}
        </p>
        <LockNote settings={o.settings} />
      </div>
      <PostingBanner fromReport />

      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <ButtonLink
            key={a.key}
            href={a.href}
            variant="outline"
            data-testid={`accounts-new-${a.key}`}
          >
            <a.icon aria-hidden />
            {t(a.key)}
          </ButtonLink>
        ))}
      </div>

      <section className="flex flex-col gap-2" aria-labelledby="accounts-funds">
        <h3 id="accounts-funds" className="font-semibold">
          {t('funds')}
        </h3>
        <ul className="grid gap-(--gap) sm:grid-cols-2 lg:grid-cols-3" data-testid="accounts-funds">
          {o.funds
            .filter((f) => f.isActive || f.moneyPaisa !== 0)
            .map((f) => (
              <li key={f.id} className="bg-card rounded-card border p-3">
                <p className="text-muted-foreground text-sm">
                  {name(f)}
                  {f.restricted ? ` · ${tCommon('restricted')}` : ''}
                </p>
                <Money
                  paisa={f.moneyPaisa}
                  className="text-lg font-semibold"
                  testId={`fund-money-${f.id}`}
                />
              </li>
            ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="accounts-books">
        <h3 id="accounts-books" className="font-semibold">
          {t('books')}
        </h3>
        <ul className="bg-card rounded-card divide-y border" data-testid="accounts-books">
          {o.books.map((b) => (
            <li key={b.account.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <Link
                href={`/accounts/reports/ledger?account=${b.account.id}`}
                className="text-link min-w-0 break-words"
              >
                {label(b.account)}
              </Link>
              <Money paisa={b.balancePaisa} className="font-semibold" />
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="accounts-month">
        <h3 id="accounts-month" className="font-semibold">
          {t('month')}
        </h3>
        <dl className="grid gap-(--gap) sm:grid-cols-3">
          {(
            [
              ['income', o.month.incomePaisa],
              ['expense', o.month.expensePaisa],
              ['surplus', o.month.incomePaisa - o.month.expensePaisa],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="bg-card rounded-card min-w-0 border p-3">
              <dt className="text-muted-foreground text-sm">{t(key)}</dt>
              <dd className="text-lg font-semibold">
                <Money paisa={value} />
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
