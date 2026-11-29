'use client';

import { useQuery } from '@tanstack/react-query';
import {
  DONATION_METHODS,
  DONATION_METHODS_WITH_TRX,
  type DonationFundsResponse,
  type DonationMethod,
  type DonationReceipt,
  type DonorView,
} from '@jantrik/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useRef, useState, type FormEvent } from 'react';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';

export default function ReceiveDonationPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <ReceiveForm />
        </Suspense>
      </div>
    </PageGate>
  );
}

type DonorMode = 'existing' | 'new' | 'anonymous';

/**
 * Receive a donation (phone first): fund, amount (Bangla digits accepted), the donor (found by
 * name or a whole mobile number, new, or anonymous), how it was given, then the receipt. A retry
 * after a lost answer reuses the request id, so it never records the donation twice.
 */
function ReceiveForm() {
  const t = useTranslations('donations.receive');
  const tCommon = useTranslations('donations.common');
  const tMethod = useTranslations('donations.method');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const router = useRouter();
  const params = useSearchParams();
  const describe = useDonationError();
  const name = useFundName();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [fundId, setFundId] = useState(params.get('fund') ?? '');
  const [amount, setAmount] = useState<number | null>(null);
  const [mode, setMode] = useState<DonorMode>('existing');
  const [q, setQ] = useState('');
  const [donor, setDonor] = useState<DonorView | null>(null);
  const [donorName, setDonorName] = useState('');
  const [donorPhone, setDonorPhone] = useState('');
  const [donorAddress, setDonorAddress] = useState('');
  const [method, setMethod] = useState<DonationMethod>('CASH');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The same id for a retry after no answer; a new one once the server has answered.
  const requestId = useRef<string | null>(null);

  const term = q.trim();
  const search = useQuery({
    queryKey: donationKeys.donors(tenantId, term),
    queryFn: () => client.api<DonorView[]>(`/donations/donors?q=${encodeURIComponent(term)}`),
    enabled: mode === 'existing' && !donor && term.length >= 2,
  });

  if (funds.isPending) return <Skeleton className="h-96 w-full max-w-xl" />;
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const open = funds.data.funds.filter((f) => f.isActive);
  const needsRef = DONATION_METHODS_WITH_TRX.includes(method);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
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
      const receipt = await client.api<DonationReceipt>('/donations/receipts', {
        method: 'POST',
        json: {
          fundId,
          amountPaisa: amount,
          method,
          reference: method === 'CASH' ? null : reference,
          donorId: mode === 'existing' ? donor!.id : null,
          newDonor:
            mode === 'new' ? { name: donorName, phone: donorPhone, address: donorAddress } : null,
          note,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      router.push(`/donations/receipts/${receipt.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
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
      <SectionCard id="donation-receive" title={t('title')}>
        <SelectField
          id="donation-fund"
          label={t('fund')}
          value={fundId}
          onChange={setFundId}
          placeholder={t('chooseFund')}
          options={open.map((f) => ({ value: f.id, label: name(f) }))}
          required
        />
        <MoneyField
          id="donation-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={setAmount}
          required
          testId="donation-amount"
        />
      </SectionCard>

      <SectionCard id="donation-donor" title={t('donor')}>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('donor')}>
          {(['existing', 'new', 'anonymous'] as const).map((m) => (
            <ChoiceChip
              key={m}
              type="radio"
              name="donor-mode"
              checked={mode === m}
              onChange={() => {
                setMode(m);
                setError(null);
              }}
            >
              {t(m)}
            </ChoiceChip>
          ))}
        </div>
        {mode === 'existing' &&
          (donor ? (
            <p className="flex flex-wrap items-center gap-2" data-testid="donor-chosen">
              {t('chosen', { name: donor.name })}
              <Button type="button" size="sm" variant="ghost" onClick={() => setDonor(null)}>
                {t('change')}
              </Button>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <TextField
                id="donor-search"
                label={t('search')}
                hint={t('searchHint')}
                value={q}
                onChange={setQ}
                autoComplete="off"
              />
              {term.length >= 2 && search.data && search.data.length === 0 && (
                <p className="text-muted-foreground text-sm">{t('noMatch')}</p>
              )}
              {search.data && search.data.length > 0 && (
                <ul className="divide-y rounded-md border" data-testid="donor-results">
                  {search.data.map((d) => (
                    <li key={d.id}>
                      <button
                        type="button"
                        className="hover:bg-muted flex min-h-(--control-h) w-full flex-col items-start px-3 py-2 text-start"
                        onClick={() => setDonor(d)}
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
              id="donor-name"
              label={t('name')}
              value={donorName}
              onChange={setDonorName}
              required
              className="sm:col-span-2"
            />
            <TextField
              id="donor-phone"
              label={t('phone')}
              value={donorPhone}
              onChange={setDonorPhone}
              inputMode="tel"
              autoComplete="off"
            />
            <TextField
              id="donor-address"
              label={t('address')}
              value={donorAddress}
              onChange={setDonorAddress}
            />
          </div>
        )}
      </SectionCard>

      <SectionCard id="donation-method" title={t('method')}>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('method')}>
          {DONATION_METHODS.map((m) => (
            <ChoiceChip
              key={m}
              type="radio"
              name="donation-method"
              checked={method === m}
              onChange={() => setMethod(m)}
            >
              {tMethod(m)}
            </ChoiceChip>
          ))}
        </div>
        {method !== 'CASH' && (
          <TextField
            id="donation-reference"
            label={t('reference')}
            hint={t('referenceHint')}
            value={reference}
            onChange={setReference}
            required={needsRef}
            autoComplete="off"
            className="font-mono"
          />
        )}
        <TextField id="donation-note" label={t('note')} value={note} onChange={setNote} />
      </SectionCard>

      {error && (
        <p className="text-destructive" role="alert" data-testid="donation-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="donation-submit">
        {saving ? tCommon('saving') : t('submit')}
      </Button>
    </form>
  );
}
