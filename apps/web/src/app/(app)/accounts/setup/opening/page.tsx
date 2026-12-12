'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  SYSTEM_ACCOUNTS,
  formatDate,
  formatTaka,
  fundNets,
  type AccountsSetup,
  type OpeningPayrollView,
  type VoucherSide,
  type VoucherView,
} from '@jantrik/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  AccountsTabs,
  NotStarted,
  accountKeys,
  useAccountLabel,
  useAccountsError,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SectionCard, SelectField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { canSee, navItem } from '@/lib/navigation';
import { randomId } from '@/lib/uuid';

/** OWNER/ADMIN only (AC-9). */
export default function OpeningPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('accounts'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <OpeningScreen />
      </div>
    </ContextGate>
  );
}

function OpeningScreen() {
  const tCommon = useTranslations('accounts.common');
  const describe = useAccountsError();
  const { client, session } = useAuth();
  const setup = useSetup();
  const openingId = setup.data?.openingVoucherId ?? null;
  const live = useQuery({
    queryKey: accountKeys.voucher(session?.tenant?.id, openingId ?? ''),
    queryFn: () => client.api<VoucherView>(`/accounts/vouchers/${openingId}`),
    enabled: !!openingId,
  });
  if (setup.isPending || (openingId && live.isPending)) {
    return <Skeleton className="h-96 w-full max-w-3xl" aria-busy="true" />;
  }
  const error = setup.error ?? live.error;
  if (setup.isError || live.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(error)}`}
        onRetry={() => void (setup.isError ? setup.refetch() : live.refetch())}
      />
    );
  }
  if (!setup.data?.settings) return <NotStarted />;
  return (
    <>
      <OpeningPayroll setup={setup.data} />
      <OpeningForm setup={setup.data} live={openingId ? (live.data ?? null) : null} />
    </>
  );
}

/**
 * Payroll's part of the opening balances (review rounds 1 and 2 of #84, PB-69, PB-82, PB-83):
 * staff advances and salaries payable outstanding at the books' start, per fund, with the
 * account each goes on, to enter below; and the opening advances a voucher by hand settles.
 * Nothing when there is none.
 */
function OpeningPayroll({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.opening');
  const locale = useLocale() as Locale;
  const name = useName();
  const label = useAccountLabel();
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['accounts', 'opening-payroll', session?.tenant?.id],
    queryFn: () => client.api<OpeningPayrollView>('/accounts/postings/opening-payroll'),
  });
  const v = q.data;
  if (!v || (!v.advances.funds.length && !v.payable.funds.length && !v.byHand.length)) {
    return null;
  }
  const account = (id: string | null) => {
    const a = id ? setup.accounts.find((x) => x.id === id) : undefined;
    return a ? label(a) : t('payrollNoAccount');
  };
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const day = (d: string) => formatDate(d, locale, 'long');
  return (
    <aside
      className="bg-muted/40 flex max-w-3xl flex-col gap-3 rounded-md border p-4 text-sm"
      data-testid="opening-payroll"
    >
      <h3 className="font-medium">{t('payrollTitle')}</h3>
      <p className="text-muted-foreground">{t('payrollHint')}</p>
      {v.advances.funds.length > 0 && (
        <section className="flex flex-col gap-1" data-testid="opening-payroll-advances">
          <h4 className="font-medium">
            {t('payrollAdvances', { account: account(v.advances.accountId) })}
          </h4>
          <ul className="flex flex-col gap-1">
            {v.advances.funds.map((f) => (
              <li key={f.fund.id}>
                {t('payrollAdvancesFund', {
                  fund: name(f.fund),
                  amount: taka(f.outstandingPaisa),
                  count: f.advances,
                })}
              </li>
            ))}
          </ul>
        </section>
      )}
      {v.payable.funds.length > 0 && (
        <section className="flex flex-col gap-1" data-testid="opening-payroll-payable">
          <h4 className="font-medium">
            {t('payrollPayable', { account: account(v.payable.accountId) })}
          </h4>
          <ul className="flex flex-col gap-1">
            {v.payable.funds.map((f) => (
              <li key={f.fund.id}>
                {t('payrollPayableFund', {
                  fund: name(f.fund),
                  amount: taka(f.payablePaisa),
                  count: f.payslips,
                })}
              </li>
            ))}
          </ul>
        </section>
      )}
      {v.byHand.length > 0 && (
        <section className="flex flex-col gap-1" data-testid="opening-payroll-by-hand">
          <h4 className="font-medium">{t('payrollByHand')}</h4>
          <ul className="flex list-disc flex-col gap-1 ps-5">
            {v.byHand.map((a) => {
              const values = {
                number: a.number,
                code: a.employeeCode,
                fund: name(a.fund),
                amount: taka(a.amountPaisa),
              };
              return (
                <li key={a.advanceId}>
                  {a.reason === 'GIVEN_AFTER_START' ? (
                    <>
                      {t('payrollGivenAfterStart', { ...values, date: day(a.givenOn) })}
                      {a.recoveredBeforePaisa > 0 &&
                        ` ${t('payrollRecoveredBefore', { amount: taka(a.recoveredBeforePaisa) })}`}
                      {a.voidedOn && ` ${t('payrollGivenVoided', { date: day(a.voidedOn) })}`}
                    </>
                  ) : (
                    t('payrollVoidedAfterStart', { ...values, date: day(a.voidedOn ?? a.givenOn) })
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </aside>
  );
}

interface Row {
  key: string;
  accountId: string;
  fundId: string;
  side: VoucherSide;
  amount: number | null;
}

/**
 * The opening balances on the books' start: each asset (cash, bank, advances) as a debit, each
 * liability as a credit, in its fund. The API balances each fund against the opening balance
 * account and replaces the live opening journal (a void and a new one), while the start is not
 * locked.
 */
function OpeningForm({ setup, live }: { setup: AccountsSetup; live: VoucherView | null }) {
  const t = useTranslations('accounts.opening');
  const tVoucher = useTranslations('accounts.voucher');
  const tCommon = useTranslations('accounts.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();
  const opening = setup.accounts.find((a) => a.systemKey === SYSTEM_ACCOUNTS.openingBalance);
  const general = setup.funds.find((f) => f.isGeneral)?.id ?? '';
  const [rows, setRows] = useState<Row[]>(() => {
    const kept = (live?.lines ?? []).filter((l) => l.account.id !== opening?.id);
    return kept.length > 0
      ? kept.map((l) => ({
          key: randomId(),
          accountId: l.account.id,
          fundId: l.fund.id,
          side: l.side,
          amount: l.amountPaisa,
        }))
      : [{ key: randomId(), accountId: '', fundId: general, side: 'DEBIT', amount: null }];
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);

  const accounts = setup.accounts.filter(
    (a) =>
      a.isActive &&
      (a.kind === 'ASSET' || a.kind === 'LIABILITY' || a.kind === 'EQUITY') &&
      a.systemKey !== SYSTEM_ACCOUNTS.openingBalance &&
      a.systemKey !== SYSTEM_ACCOUNTS.fundTransfers,
  );
  const funds = setup.funds.filter((f) => f.isActive);
  const lines = rows
    .filter((r) => r.accountId && r.fundId && r.amount)
    .map((r) => ({
      accountId: r.accountId,
      fundId: r.fundId,
      side: r.side,
      amountPaisa: r.amount!,
    }));
  const nets = fundNets(lines);
  const setRow = (key: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (lines.length === 0 || lines.length !== rows.length) {
      setError(tCommon('required'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const v = await client.api<VoucherView>('/accounts/opening', {
        method: 'PUT',
        json: { lines, clientRequestId: requestId.current },
      });
      requestId.current = null;
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(t('saved'));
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
      className="flex max-w-3xl flex-col gap-(--gap)"
      noValidate
    >
      <SectionCard
        id="accounts-opening-lines"
        title={t('title', { date: formatDate(setup.settings!.booksStartDate, locale, 'long') })}
        hint={t('hint')}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                { key: randomId(), accountId: '', fundId: general, side: 'DEBIT', amount: null },
              ])
            }
            disabled={rows.length >= 150}
          >
            <PlusIcon aria-hidden />
            {tVoucher('addLine')}
          </Button>
        }
      >
        <ol className="flex flex-col gap-3">
          {rows.map((r, i) => (
            <li key={r.key} className="rounded-md border p-3" data-testid="opening-line">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{tVoucher('lineNo', { n: i + 1 })}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  disabled={rows.length <= 1}
                  aria-label={tVoucher('removeLine', { n: i + 1 })}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
              <div className="grid gap-(--gap) sm:grid-cols-2">
                <SelectField
                  id={`opening-${r.key}-account`}
                  label={tVoucher('account')}
                  value={r.accountId}
                  onChange={(v) => {
                    const kind = accounts.find((a) => a.id === v)?.kind;
                    setRow(r.key, { accountId: v, side: kind === 'ASSET' ? 'DEBIT' : 'CREDIT' });
                  }}
                  placeholder="—"
                  options={accounts.map((a) => ({ value: a.id, label: label(a) }))}
                  required
                />
                <SelectField
                  id={`opening-${r.key}-fund`}
                  label={tVoucher('fund')}
                  value={r.fundId}
                  onChange={(v) => setRow(r.key, { fundId: v })}
                  placeholder="—"
                  options={funds.map((f) => ({ value: f.id, label: name(f) }))}
                  required
                />
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium" aria-hidden>
                    {tVoucher('side')}
                  </span>
                  <SegmentedControl
                    label={tVoucher('side')}
                    value={r.side}
                    onChange={(v) => setRow(r.key, { side: v })}
                    options={[
                      { value: 'DEBIT', label: tVoucher('debit') },
                      { value: 'CREDIT', label: tVoucher('credit') },
                    ]}
                  />
                </div>
                <MoneyField
                  id={`opening-${r.key}-amount`}
                  label={tVoucher('amount')}
                  valuePaisa={r.amount}
                  onChange={(v) => setRow(r.key, { amount: v })}
                  required
                />
              </div>
            </li>
          ))}
        </ol>
        {nets.size > 0 && (
          <ul className="text-sm" data-testid="opening-balancing">
            {[...nets.entries()]
              .filter(([, net]) => net !== 0)
              .map(([fundId, net]) => {
                const fund = funds.find((f) => f.id === fundId);
                return (
                  <li key={fundId}>
                    {t('balancing', {
                      fund: fund ? name(fund) : '',
                      amount: formatTaka(Math.abs(net), locale),
                      side: net > 0 ? tVoucher('credit') : tVoucher('debit'),
                    })}
                  </li>
                );
              })}
          </ul>
        )}
      </SectionCard>
      {error && (
        <p className="text-destructive" role="alert" data-testid="opening-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="opening-submit">
        {saving ? tCommon('saving') : live ? t('replace') : t('submit')}
      </Button>
    </form>
  );
}
