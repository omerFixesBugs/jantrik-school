'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  canTransferFrom,
  formatTaka,
  type DonationFundsResponse,
  type FundTransferView,
} from '@jantrik/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { canSee, navItem } from '@/lib/navigation';
import { randomId } from '@/lib/uuid';

/** OWNER/ADMIN only (MD-15); the API refuses anyone else too. */
export default function TransferPage() {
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
          <TransferForm />
        </Suspense>
      </div>
    </ContextGate>
  );
}

/**
 * Move money from one fund to another. Only active, unrestricted funds are offered as the source:
 * zakat and lillah never let money out (the database refuses it too, review focus 1).
 */
function TransferForm() {
  const t = useTranslations('donations.transfer');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const name = useFundName();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [fromId, setFromId] = useState(params.get('from') ?? '');
  const [toId, setToId] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);

  if (funds.isPending) return <Skeleton className="h-80 w-full max-w-xl" />;
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const sources = funds.data.funds.filter(canTransferFrom);
  const from = sources.find((f) => f.id === fromId);
  const targets = funds.data.funds.filter((f) => f.isActive && f.id !== fromId);
  const to = targets.find((f) => f.id === toId);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!from || !to || amount === null || amount <= 0 || reason.trim().length < 3) {
      setError(tCommon('required'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const row = await client.api<FundTransferView>('/donations/transfers', {
        method: 'POST',
        json: {
          fromFundId: from.id,
          toFundId: to.id,
          amountPaisa: amount,
          reason,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      await queryClient.invalidateQueries({ queryKey: ['donations'] });
      toast.success(t('done', { amount: formatTaka(row.amountPaisa, locale), fund: name(to) }));
      router.push(`/donations/funds/${from.id}`);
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
      <SectionCard id="donation-transfer" title={t('title')} hint={t('restrictedAbsent')}>
        <SelectField
          id="transfer-from"
          label={t('from')}
          value={fromId}
          onChange={(v) => {
            setFromId(v);
            if (v === toId) setToId('');
          }}
          placeholder="—"
          options={sources.map((f) => ({
            value: f.id,
            label: `${name(f)} · ${formatTaka(f.balancePaisa, locale)}`,
          }))}
          required
        />
        <SelectField
          id="transfer-to"
          label={t('to')}
          value={toId}
          onChange={setToId}
          placeholder="—"
          options={targets.map((f) => ({ value: f.id, label: name(f) }))}
          required
        />
        <MoneyField
          id="transfer-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={setAmount}
          required
        />
        <TextField
          id="transfer-reason"
          label={t('reason')}
          value={reason}
          onChange={setReason}
          required
        />
      </SectionCard>
      {error && (
        <p className="text-destructive" role="alert" data-testid="transfer-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="transfer-submit">
        {saving ? tCommon('saving') : t('submit')}
      </Button>
    </form>
  );
}
