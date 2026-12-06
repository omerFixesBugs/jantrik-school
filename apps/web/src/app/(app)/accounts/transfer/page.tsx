'use client';

import { useQueryClient } from '@tanstack/react-query';
import { formatTaka, type AccountsSetup, type VoucherView } from '@jantrik/shared';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  AccountsTabs,
  LockNote,
  NotStarted,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';

export default function TransferPage() {
  return (
    <PageGate page="accounts">
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <Transfer />
      </div>
    </PageGate>
  );
}

function Transfer() {
  const tCommon = useTranslations('accounts.common');
  const describe = useAccountsError();
  const setup = useSetup();
  if (setup.isPending) return <Skeleton className="h-80 w-full max-w-xl" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  if (!setup.data.settings) return <NotStarted />;
  return <TransferForm setup={setup.data} />;
}

/**
 * Money from one fund to another (a journal through the fund transfers account, AC-4): from one
 * fund's cash or bank account to another fund's. A restricted fund is never a source (the API and
 * the database refuse it too).
 */
function TransferForm({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.transfer');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const cash = setup.accounts.find((a) => a.systemKey === 'CASH')?.id ?? '';
  const [fromFund, setFromFund] = useState('');
  const [toFund, setToFund] = useState('');
  const [fromAccount, setFromAccount] = useState(cash);
  const [toAccount, setToAccount] = useState(cash);
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(setup.today);
  const [narration, setNarration] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);

  const books = setup.accounts.filter((a) => a.book && a.isActive);
  const sources = setup.funds.filter((f) => f.isActive && !f.restricted);
  const targets = setup.funds.filter((f) => f.isActive && f.id !== fromFund);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!fromFund || !toFund || !fromAccount || !toAccount || !amount || !narration.trim()) {
      setError(tCommon('required'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const v = await client.api<VoucherView>('/accounts/fund-transfers', {
        method: 'POST',
        json: {
          fromFundId: fromFund,
          toFundId: toFund,
          fromAccountId: fromAccount,
          toAccountId: toAccount,
          amountPaisa: amount,
          date,
          narration: narration.trim(),
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(t('done', { number: v.number }));
      router.push(`/accounts/vouchers/${v.id}`);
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
      <SectionCard id="accounts-transfer" title={t('title')} hint={t('hint')}>
        <SelectField
          id="transfer-from-fund"
          label={t('fromFund')}
          value={fromFund}
          onChange={(v) => {
            setFromFund(v);
            if (v === toFund) setToFund('');
          }}
          placeholder="—"
          options={sources.map((f) => ({
            value: f.id,
            label: `${name(f)} · ${formatTaka(f.moneyPaisa, locale)}`,
          }))}
          required
        />
        <SelectField
          id="transfer-from-account"
          label={t('fromAccount')}
          value={fromAccount}
          onChange={setFromAccount}
          placeholder="—"
          options={books.map((a) => ({ value: a.id, label: label(a) }))}
          required
        />
        <SelectField
          id="transfer-to-fund"
          label={t('toFund')}
          value={toFund}
          onChange={setToFund}
          placeholder="—"
          options={targets.map((f) => ({ value: f.id, label: name(f) }))}
          required
        />
        <SelectField
          id="transfer-to-account"
          label={t('toAccount')}
          value={toAccount}
          onChange={setToAccount}
          placeholder="—"
          options={books.map((a) => ({ value: a.id, label: label(a) }))}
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
          id="transfer-date"
          type="date"
          label={t('date')}
          value={date}
          max={setup.today}
          min={setup.settings?.booksStartDate}
          onChange={setDate}
          required
        />
        <LockNote settings={setup.settings} />
        <TextField
          id="transfer-narration"
          label={t('narration')}
          value={narration}
          onChange={setNarration}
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
