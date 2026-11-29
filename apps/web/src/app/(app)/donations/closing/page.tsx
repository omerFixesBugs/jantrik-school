'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatTaka,
  type DonationClosing,
  type DonationFundsResponse,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { SectionCard, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';

export default function DonationsClosingPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Closing />
      </div>
    </PageGate>
  );
}

/**
 * One day's donations per collector (an accountant sees their own): received, voids made that
 * day (deducted that day, so a closed day never changes), kept, cash in hand, by method and fund.
 */
function Closing() {
  const t = useTranslations('donations.closing');
  const tCommon = useTranslations('donations.common');
  const tMethod = useTranslations('donations.method');
  const locale = useLocale() as Locale;
  const name = useFundName();
  const describe = useDonationError();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [date, setDate] = useState('');
  const day = date || funds.data?.today || '';
  const closing = useQuery({
    queryKey: donationKeys.closing(tenantId, day),
    queryFn: () => client.api<DonationClosing>(`/donations/closing?date=${day}`),
    enabled: !!day,
  });
  const taka = (paisa: number) => formatTaka(paisa, locale);
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="donations-closing">
      <div className="max-w-xs">
        <TextField
          id="closing-date"
          label={t('date')}
          type="date"
          value={day}
          onChange={setDate}
          max={funds.data?.today}
        />
      </div>
      {closing.isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : closing.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(closing.error)}`}
          onRetry={() => void closing.refetch()}
        />
      ) : closing.data.collectors.length === 0 ? (
        <p className="text-muted-foreground">{t('none')}</p>
      ) : (
        <>
          {closing.data.collectors.map((c) => (
            <SectionCard
              key={c.collector.id}
              id={`closing-${c.collector.id}`}
              title={pick(locale, { nameBn: c.collector.nameBn, nameEn: c.collector.name })}
            >
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Figure
                  label={t('collected')}
                  value={`${taka(c.collected.amountPaisa)} · ${formatCount(c.collected.count, locale)}`}
                />
                <Figure label={t('voided')} value={taka(c.collected.amountPaisa - c.netPaisa)} />
                <Figure label={t('net')} value={taka(c.netPaisa)} />
                <Figure label={t('cash')} value={taka(c.cashInHandPaisa)} />
              </dl>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <h4 className="mb-1 text-sm font-semibold">{t('byMethod')}</h4>
                  <ul className="text-sm">
                    {c.byMethod.map((m) => (
                      <li key={m.method} className="flex justify-between gap-2">
                        <span>{tMethod(m.method)}</span>
                        <span className="tabular-nums">{taka(m.amountPaisa)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="mb-1 text-sm font-semibold">{t('byFund')}</h4>
                  <ul className="text-sm">
                    {c.byFund.map((f) => (
                      <li key={f.fundId} className="flex justify-between gap-2">
                        <span>{name(f)}</span>
                        <span className="tabular-nums">{taka(f.amountPaisa)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              {c.voided.length > 0 && (
                <ul className="text-muted-foreground text-sm">
                  {c.voided.map((v) => (
                    <li key={v.id}>
                      <span className="font-mono">{v.receiptNumber}</span> · {taka(v.amountPaisa)} ·{' '}
                      {v.reason}
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>
          ))}
          {closing.data.collectors.length > 1 && (
            <SectionCard id="closing-total" title={t('total')}>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Figure label={t('collected')} value={taka(closing.data.total.collectedPaisa)} />
                <Figure label={t('voided')} value={taka(closing.data.total.voidedPaisa)} />
                <Figure label={t('net')} value={taka(closing.data.total.netPaisa)} />
                <Figure label={t('cash')} value={taka(closing.data.total.cashInHandPaisa)} />
              </dl>
            </SectionCard>
          )}
        </>
      )}
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
