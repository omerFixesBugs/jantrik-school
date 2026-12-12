'use client';

import { useQuery } from '@tanstack/react-query';
import {
  PLEDGE_FIRST_MONTH_SPAN,
  addMonths,
  continuationFirstMonth,
  formatMonth,
  lastAmount,
  monthRange,
  type DonorView,
  type PledgeDetail,
} from '@jantrik/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useRef, useState, type FormEvent } from 'react';
import {
  MonthSelect,
  useCollectorName,
  useCollectors,
  useFunds,
  useInstituteToday,
} from '@/components/donations/chanda-kit';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { monthsAround } from '@/lib/chanda';
import { canSee, navItem } from '@/lib/navigation';
import { randomId } from '@/lib/uuid';

/** A new regular donor: OWNER/ADMIN only (the API refuses anyone else too). */
export default function NewPledgePage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('donations'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <NewPledgeAfter />
        </Suspense>
      </div>
    </ContextGate>
  );
}

/**
 * `?after=<pledge>`: a new pledge continuing an ended one (DC-31: an end set to the wrong past
 * month is mended this way, never undone): the same donor, fund, amount and collector, from the
 * month after its last month (12 months back at the earliest, DC-6). Everything can be changed.
 */
function NewPledgeAfter() {
  const after = useSearchParams().get('after');
  const tCommon = useTranslations('donations.common');
  const { client, session } = useAuth();
  const describe = useDonationError();
  const old = useQuery({
    queryKey: donationKeys.pledge(session?.tenant?.id, after ?? ''),
    queryFn: () => client.api<PledgeDetail>(`/donations/pledges/${after}`),
    enabled: after !== null,
  });
  if (after === null) return <NewPledge />;
  if (old.isPending) return <Skeleton className="h-96 w-full max-w-xl" />;
  if (old.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(old.error)}`}
        onRetry={() => void old.refetch()}
      />
    );
  }
  return <NewPledge after={old.data} />;
}

/** How far ahead the form offers a last month (the API has no limit; a pledge may be open). */
const LAST_MONTH_SPAN = 60;

/**
 * A regular donor's monthly chanda (DC-5…DC-8): the donor (found, or new), the fund, the amount a
 * month, the first month (this month by default, at most a year either way), an optional last
 * month and the collector. A retry after a lost answer reuses the request id.
 */
function NewPledge({ after }: { after?: PledgeDetail }) {
  const t = useTranslations('donations.pledgeNew');
  const locale = useLocale() as Locale;
  const tReceive = useTranslations('donations.receive');
  const tCommon = useTranslations('donations.common');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const router = useRouter();
  const describe = useDonationError();
  const fundName = useFundName();
  const collectorName = useCollectorName();
  const today = useInstituteToday();
  const funds = useFunds();
  const collectors = useCollectors();
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [q, setQ] = useState('');
  const [donor, setDonor] = useState<Pick<DonorView, 'id' | 'name'> | null>(
    after ? { id: after.donor.id, name: after.donor.name } : null,
  );
  const [donorName, setDonorName] = useState('');
  const [donorPhone, setDonorPhone] = useState('');
  const [donorAddress, setDonorAddress] = useState('');
  const [fundId, setFundId] = useState(after?.fund.isActive ? after.fund.id : '');
  const [amount, setAmount] = useState<number | null>(after ? lastAmount(after) : null);
  const [firstMonth, setFirstMonth] = useState(
    after?.lastMonth ? continuationFirstMonth(after.lastMonth, after.currentMonth) : '',
  );
  const [lastMonth, setLastMonth] = useState('');
  const [collectorId, setCollectorId] = useState(
    after?.collector?.isActive ? after.collector.id : '',
  );
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);

  const term = q.trim();
  const search = useQuery({
    queryKey: donationKeys.donors(tenantId, term),
    queryFn: () => client.api<DonorView[]>(`/donations/donors?q=${encodeURIComponent(term)}`),
    enabled: mode === 'existing' && !donor && term.length >= 2,
  });

  if (!today || funds.isPending) return <Skeleton className="h-96 w-full max-w-xl" />;
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const first = firstMonth || today.month;
  const changed = () => {
    // Other details: a new request.
    requestId.current = null;
    setError(null);
    setExisting(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setExisting(null);
    if (!fundId || amount === null || amount <= 0) {
      setError(tCommon('required'));
      return;
    }
    if (mode === 'existing' && !donor) {
      setError(t('chooseDonor'));
      return;
    }
    if (mode === 'new' && donorName.trim() === '') {
      setError(tCommon('required'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const pledge = await client.api<PledgeDetail>('/donations/pledges', {
        method: 'POST',
        json: {
          donorId: mode === 'existing' ? donor!.id : null,
          newDonor:
            mode === 'new' ? { name: donorName, phone: donorPhone, address: donorAddress } : null,
          fundId,
          amountPaisa: amount,
          firstMonth: first,
          lastMonth: lastMonth && lastMonth >= first ? lastMonth : null,
          collectorId: collectorId || null,
          note,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      router.push(`/donations/chanda/${pledge.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      if (err instanceof ApiError && err.code === 'PLEDGE_EXISTS') {
        setExisting((err.body as { pledgeId?: string } | undefined)?.pledgeId ?? null);
      }
      if (err instanceof ApiError && err.status === 400) setError(tCommon('required'));
      else setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex max-w-xl flex-col gap-(--gap)"
      noValidate
    >
      {after?.lastMonth && (
        <p
          className="bg-muted rounded-card px-4 py-3 text-sm"
          role="status"
          data-testid="pledge-continues"
        >
          {t('continues', {
            name: after.donor.name,
            last: formatMonth(after.lastMonth, locale),
          })}
        </p>
      )}
      <SectionCard id="pledge-donor" title={t('donor')}>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('donor')}>
          {(['existing', 'new'] as const).map((m) => (
            <ChoiceChip
              key={m}
              type="radio"
              name="pledge-donor-mode"
              checked={mode === m}
              onChange={() => {
                setMode(m);
                changed();
              }}
            >
              {tReceive(m)}
            </ChoiceChip>
          ))}
        </div>
        {mode === 'existing' &&
          (donor ? (
            <p className="flex flex-wrap items-center gap-2" data-testid="pledge-donor-chosen">
              {tReceive('chosen', { name: donor.name })}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDonor(null);
                  changed();
                }}
              >
                {tReceive('change')}
              </Button>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <TextField
                id="pledge-donor-search"
                label={tReceive('search')}
                hint={tReceive('searchHint')}
                value={q}
                onChange={setQ}
                autoComplete="off"
              />
              {term.length >= 2 && search.data && search.data.length === 0 && (
                <p className="text-muted-foreground text-sm">{tReceive('noMatch')}</p>
              )}
              {search.data && search.data.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {search.data.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        className="hover:bg-muted flex min-h-(--control-h) w-full flex-col items-start px-3 py-2 text-start"
                        onClick={() => {
                          setDonor(d);
                          changed();
                        }}
                      >
                        <span className="font-medium">{d.name}</span>
                        {d.phone && (
                          <span className="text-muted-foreground font-mono text-sm">{d.phone}</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        {mode === 'new' && (
          <div className="grid gap-(--gap) sm:grid-cols-2">
            <TextField
              id="pledge-donor-name"
              label={tReceive('name')}
              value={donorName}
              onChange={(v) => {
                setDonorName(v);
                changed();
              }}
              required
              className="sm:col-span-2"
            />
            <TextField
              id="pledge-donor-phone"
              label={tReceive('phone')}
              value={donorPhone}
              onChange={(v) => {
                setDonorPhone(v);
                changed();
              }}
              inputMode="tel"
              autoComplete="off"
            />
            <TextField
              id="pledge-donor-address"
              label={tReceive('address')}
              value={donorAddress}
              onChange={(v) => {
                setDonorAddress(v);
                changed();
              }}
            />
          </div>
        )}
      </SectionCard>

      <SectionCard id="pledge-terms" title={t('title')} hint={t('hint')}>
        <SelectField
          id="pledge-fund"
          label={t('fund')}
          value={fundId}
          onChange={(v) => {
            setFundId(v);
            changed();
          }}
          placeholder={tReceive('chooseFund')}
          options={funds.data.funds
            .filter((f) => f.isActive)
            .map((f) => ({ value: f.id, label: fundName(f) }))}
          required
        />
        <MoneyField
          id="pledge-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={(v) => {
            setAmount(v);
            changed();
          }}
          required
          testId="pledge-amount"
        />
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <MonthSelect
            id="pledge-first-month"
            label={t('firstMonth')}
            hint={t('firstMonthHint')}
            value={first}
            onChange={(v) => {
              setFirstMonth(v);
              changed();
            }}
            months={monthsAround(today.month, PLEDGE_FIRST_MONTH_SPAN, PLEDGE_FIRST_MONTH_SPAN)}
            required
          />
          <MonthSelect
            id="pledge-last-month"
            label={t('lastMonth')}
            hint={t('lastMonthHint')}
            value={lastMonth && lastMonth >= first ? lastMonth : ''}
            onChange={(v) => {
              setLastMonth(v);
              changed();
            }}
            placeholder={t('noLastMonth')}
            months={monthRange(first, addMonths(first, LAST_MONTH_SPAN))}
          />
        </div>
        <SelectField
          id="pledge-collector"
          label={t('collector')}
          hint={t('collectorHint')}
          value={collectorId}
          onChange={(v) => {
            setCollectorId(v);
            changed();
          }}
          placeholder={t('noCollector')}
          options={(collectors.data ?? [])
            .filter((c) => c.isActive)
            .map((c) => ({ value: c.id, label: collectorName(c) }))}
        />
        <TextField
          id="pledge-note"
          label={tReceive('note')}
          value={note}
          onChange={(v) => {
            setNote(v);
            changed();
          }}
        />
      </SectionCard>

      {error && (
        <p className="text-destructive" role="alert" data-testid="pledge-error">
          {error}{' '}
          {existing && (
            <Link href={`/donations/chanda/${existing}`} className="text-link font-medium">
              {t('openExisting')}
            </Link>
          )}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="pledge-submit">
        {saving ? tCommon('saving') : t('submit')}
      </Button>
    </form>
  );
}
