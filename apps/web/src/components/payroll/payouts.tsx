'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  formatCount,
  formatDate,
  formatTaka,
  PAYROLL_PAY_MANY_MAX,
  type PayrollPayManyResult,
  type PayrollPayoutMethod,
  type PayrollPayoutView,
  type PayrollRunPaymentRow,
  type PayrollRunPaymentsView,
} from '@jantrik/shared';
import { BanknoteIcon, LandmarkIcon, SmartphoneIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { LoadError, Panel } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { MoneyField } from '@/components/fees/money-field';
import { SelectField, TextField } from '@/components/form-kit';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { payManyChoice, payManyTooMany } from '@/lib/payroll/pay-many';
import { randomId } from '@/lib/uuid';
import {
  Money,
  PayStatePill,
  payrollKeys,
  usePayrollError,
  usePayrollSetup,
  usePersonName,
} from './kit';

const METHODS: PayrollPayoutMethod[] = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CHEQUE'];
const MANY_METHODS: PayrollPayoutMethod[] = ['CASH', 'BANK', 'CHEQUE'];

/**
 * An approved run's payments (build program item 4b, docs/payroll.md → Payouts): each payslip
 * paid, part paid or unpaid; a payout recorded after the money moved (Jantrik sends nothing);
 * many paid at once; voids by the owner or an admin; the bank advice and the wallet lists.
 */
export function RunPayments({ runId }: { runId: string }) {
  const t = useTranslations('payroll.payments');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const person = usePersonName();
  const setup = usePayrollSetup();
  const key = payrollKeys.payments(session?.tenant?.id, runId);
  const payments = useQuery({
    queryKey: key,
    queryFn: () => client.api<PayrollRunPaymentsView>(`/payroll/runs/${runId}/payments`),
  });
  const [paying, setPaying] = useState<PayrollRunPaymentRow | null>(null);
  const [many, setMany] = useState(false);
  const [voiding, setVoiding] = useState<PayrollPayoutView | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['payroll'] });

  if (payments.isPending) return <Skeleton className="h-40 w-full" aria-busy="true" />;
  if (payments.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(payments.error)}`}
        onRetry={() => void payments.refetch()}
      />
    );
  }
  const p = payments.data;
  const today = setup.data?.today ?? new Date().toISOString().slice(0, 10);
  const payable = p.rows.filter((r) => r.status === 'ISSUED' && r.leftPaisa > 0 && !r.own);

  return (
    <Panel
      id="payroll-payments"
      title={t('title')}
      hint={t('hint')}
      testId="payroll-payments"
      actions={
        <div className="flex flex-wrap gap-2">
          {payable.length > 0 && (
            <Button size="sm" onClick={() => setMany(true)} data-testid="payroll-pay-many">
              <BanknoteIcon aria-hidden />
              {t('payMany')}
            </Button>
          )}
          <ButtonLink
            size="sm"
            variant="outline"
            href={`/payroll/runs/${runId}/bank-advice`}
            data-testid="payroll-bank-advice"
          >
            <LandmarkIcon aria-hidden />
            {t('bankAdvice')}
          </ButtonLink>
          <ButtonLink
            size="sm"
            variant="outline"
            href={`/payroll/runs/${runId}/wallet-list?method=BKASH`}
          >
            <SmartphoneIcon aria-hidden />
            {t('bkashList')}
          </ButtonLink>
          <ButtonLink
            size="sm"
            variant="outline"
            href={`/payroll/runs/${runId}/wallet-list?method=NAGAD`}
          >
            <SmartphoneIcon aria-hidden />
            {t('nagadList')}
          </ButtonLink>
        </div>
      }
    >
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="payroll-payments-totals">
        <span className="font-medium">
          {t('paidOf', {
            paid: formatCount(p.totals.paid, locale),
            count: formatCount(p.totals.payslips, locale),
          })}
        </span>
        <span>
          {t('paid')} <Money paisa={p.totals.paidPaisa} />
        </span>
        <span>
          {t('left')} <Money paisa={p.totals.leftPaisa} testId="payroll-payments-left" />
        </span>
      </p>
      <ul className="divide-y rounded-md border">
        {p.rows.map((r) => (
          <li
            key={r.payslipId}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            data-testid={`payroll-pay-row-${r.employeeCode}`}
            data-state={r.state}
          >
            <span className="flex min-w-0 flex-col">
              <span className="font-medium break-words">
                <span className="font-mono">{r.employeeCode}</span> · {person(r)}
              </span>
              <span className="text-muted-foreground text-xs">
                {tCommon(`method.${r.payoutMethod}`)}
                {r.payoutMasked && <span className="font-mono"> ••••{r.payoutMasked}</span>}
                {r.status === 'ISSUED' && (
                  <>
                    {' · '}
                    {t('left')} {formatTaka(r.leftPaisa, locale)}
                  </>
                )}
              </span>
            </span>
            <span className="flex items-center gap-2">
              {r.status === 'ISSUED' ? (
                <PayStatePill state={r.state} />
              ) : (
                <span className="text-muted-foreground text-sm">{tCommon('slipStatus.VOID')}</span>
              )}
              {r.status === 'ISSUED' && r.leftPaisa > 0 && !r.own && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPaying(r)}
                  data-testid={`payroll-pay-${r.employeeCode}`}
                >
                  {t('pay')}
                </Button>
              )}
              {r.own && r.leftPaisa > 0 && (
                <span className="text-muted-foreground text-xs">{t('own')}</span>
              )}
            </span>
          </li>
        ))}
      </ul>

      <h3 className="font-semibold">{t('payouts')}</h3>
      {p.payouts.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noPayouts')}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm" data-testid="payroll-payout-list">
          {p.payouts.map((x) => (
            <li
              key={x.id}
              className="flex flex-wrap items-center justify-between gap-2"
              data-status={x.status}
            >
              <span className={x.status === 'VOID' ? 'line-through' : undefined}>
                <span className="font-mono">{x.employeeCode}</span> · {formatDate(x.paidOn, locale)}{' '}
                · {tCommon(`method.${x.method}`)}
                {x.reference && <span className="font-mono"> {x.reference}</span>}
                {x.recordedBy && ` · ${t('by', { name: x.recordedBy })}`}
              </span>
              <span className="flex items-center gap-2">
                <Money paisa={x.amountPaisa} />
                {x.status === 'ACTIVE' && p.canVoid && (
                  <Button size="sm" variant="ghost" onClick={() => setVoiding(x)}>
                    {t('void')}
                  </Button>
                )}
                {x.status === 'VOID' && (
                  <span className="text-muted-foreground text-xs">{x.voidReason}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {paying && (
        <PayoutDialog
          row={paying}
          today={today}
          onClose={() => setPaying(null)}
          onDone={async () => {
            setPaying(null);
            await refresh();
          }}
        />
      )}
      {many && (
        <PayManyDialog
          runId={runId}
          rows={payable}
          today={today}
          onClose={() => setMany(false)}
          onDone={async () => {
            setMany(false);
            await refresh();
          }}
          onStale={refresh}
        />
      )}
      {voiding && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setVoiding(null)}
          title={t('voidTitle')}
          description={t('voidText')}
          confirmLabel={t('void')}
          errorText={describe}
          onConfirm={async (reason) => {
            await client.api(`/payroll/payouts/${voiding.id}/void`, {
              method: 'POST',
              json: { reason },
            });
            toast.success(t('voided'));
            setVoiding(null);
            await refresh();
          }}
        />
      )}
    </Panel>
  );
}

/** The method's reference field: a TrxID for a wallet, a reference or cheque number otherwise. */
export function ReferenceField({
  method,
  value,
  onChange,
  id,
}: {
  method: PayrollPayoutMethod;
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  const t = useTranslations('payroll.payments');
  if (method === 'CASH') return null;
  return (
    <TextField
      id={id}
      label={method === 'BKASH' || method === 'NAGAD' ? t('trxId') : t('reference')}
      value={value}
      onChange={onChange}
      maxLength={60}
      autoComplete="off"
      data-testid={`${id}-input`}
      required
    />
  );
}

/** A submit that keeps its request id across a network retry (the API replays it). */
function useSubmit() {
  const requestId = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const describe = usePayrollError();
  const run = async (fn: (id: string) => Promise<void>) => {
    requestId.current ??= randomId();
    setBusy(true);
    setFailure(null);
    try {
      await fn(requestId.current);
      requestId.current = null;
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      setFailure(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run };
}

/** One payout to a payslip: what is left by default, its method, reference and day (PY-18). */
function PayoutDialog({
  row,
  today,
  onClose,
  onDone,
}: {
  row: PayrollRunPaymentRow;
  today: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const t = useTranslations('payroll.payments');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const person = usePersonName();
  const [amount, setAmount] = useState<number | null>(row.leftPaisa);
  const [method, setMethod] = useState<PayrollPayoutMethod>(row.payoutMethod);
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const { busy, failure, run } = useSubmit();
  const blocked =
    !amount || amount <= 0 || amount > row.leftPaisa || (method !== 'CASH' && !reference.trim());
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="payroll-payout-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('payTitle', { name: person(row) })}</DialogTitle>
          <DialogDescription>
            {t('payText', { left: formatTaka(row.leftPaisa, locale) })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <MoneyField
            id="payroll-payout-amount"
            label={t('amount')}
            valuePaisa={amount}
            onChange={setAmount}
            testId="payroll-payout-amount"
            required
          />
          <SelectField
            id="payroll-payout-method"
            label={t('method')}
            value={method}
            onChange={(v) => setMethod(v as PayrollPayoutMethod)}
            options={METHODS.map((m) => ({ value: m, label: tCommon(`method.${m}`) }))}
          />
          <ReferenceField
            id="payroll-payout-reference"
            method={method}
            value={reference}
            onChange={setReference}
          />
          <TextField
            id="payroll-payout-day"
            type="date"
            label={t('paidOn')}
            value={paidOn}
            onChange={setPaidOn}
            min={addDays(today, -31)}
            max={today}
            required
          />
        </div>
        {failure && (
          <p className="text-destructive text-sm" role="alert" data-testid="payroll-payout-error">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button
            disabled={busy || blocked}
            data-testid="payroll-payout-confirm"
            onClick={() =>
              void run(async (clientRequestId) => {
                await client.api<PayrollPayoutView>(`/payroll/payslips/${row.payslipId}/payouts`, {
                  method: 'POST',
                  json: {
                    clientRequestId,
                    amountPaisa: amount,
                    method,
                    reference: method === 'CASH' ? null : reference,
                    paidOn,
                  },
                });
                toast.success(t('recorded'));
                await onDone();
              })
            }
          >
            {t('pay')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Pay many at once: each chosen payslip its whole remaining net, all or nothing. */
function PayManyDialog({
  runId,
  rows,
  today,
  onClose,
  onDone,
  onStale,
}: {
  runId: string;
  rows: PayrollRunPaymentRow[];
  today: string;
  onClose: () => void;
  onDone: () => Promise<void>;
  /** What is left changed since the list was read (409 AMOUNT_CHANGED): read it again. */
  onStale: () => Promise<void>;
}) {
  const t = useTranslations('payroll.payments');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const person = usePersonName();
  const [method, setMethod] = useState<PayrollPayoutMethod>('CASH');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  // At most PAYROLL_PAY_MANY_MAX at once (review round 2 of #82): the rest in a second batch.
  const [chosen, setChosen] = useState<Set<string>>(() => payManyChoice(rows, 'CASH'));
  const { busy, failure, run } = useSubmit();
  const picked = rows.filter((r) => chosen.has(r.payslipId));
  const total = picked.reduce((s, r) => s + r.leftPaisa, 0);
  const tooMany = payManyTooMany(picked.length);
  const choose = (m: PayrollPayoutMethod) => {
    setMethod(m);
    setChosen(payManyChoice(rows, m));
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="payroll-pay-many-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('payManyTitle')}</DialogTitle>
          <DialogDescription>{t('payManyText')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <SelectField
            id="payroll-many-method"
            label={t('method')}
            value={method}
            onChange={(v) => choose(v as PayrollPayoutMethod)}
            options={MANY_METHODS.map((m) => ({ value: m, label: tCommon(`method.${m}`) }))}
          />
          <ReferenceField
            id="payroll-many-reference"
            method={method}
            value={reference}
            onChange={setReference}
          />
          <TextField
            id="payroll-many-day"
            type="date"
            label={t('paidOn')}
            value={paidOn}
            onChange={setPaidOn}
            min={addDays(today, -31)}
            max={today}
            required
          />
          <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
            {rows.map((r) => (
              <li key={r.payslipId}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={chosen.has(r.payslipId)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(r.payslipId);
                      else next.delete(r.payslipId);
                      setChosen(next);
                    }}
                    data-testid={`payroll-many-${r.employeeCode}`}
                  />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="font-mono">{r.employeeCode}</span> · {person(r)}
                    <span className="text-muted-foreground block text-xs">
                      {tCommon(`method.${r.payoutMethod}`)}
                    </span>
                  </span>
                  <Money paisa={r.leftPaisa} />
                </label>
              </li>
            ))}
          </ul>
          <p className="text-sm font-medium" data-testid="payroll-many-total">
            {t('payManyTotal', {
              count: formatCount(picked.length, locale),
              amount: formatTaka(total, locale),
            })}
          </p>
          {rows.length > PAYROLL_PAY_MANY_MAX && (
            <p
              className={tooMany ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}
              data-testid="payroll-many-max"
            >
              {t('payManyMax', { max: formatCount(PAYROLL_PAY_MANY_MAX, locale) })}
            </p>
          )}
        </div>
        {failure && (
          <p className="text-destructive text-sm" role="alert">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button
            disabled={
              busy || picked.length === 0 || tooMany || (method !== 'CASH' && !reference.trim())
            }
            data-testid="payroll-many-confirm"
            onClick={() =>
              void run(async (batchId) => {
                // The amounts shown travel with the payslips: one that changed since is refused
                // (409 AMOUNT_CHANGED) and the list is read again (review round 1 of #82).
                const res = await client
                  .api<PayrollPayManyResult>(`/payroll/runs/${runId}/pay-many`, {
                    method: 'POST',
                    json: {
                      batchId,
                      payslips: picked.map((r) => ({
                        payslipId: r.payslipId,
                        amountPaisa: r.leftPaisa,
                      })),
                      method,
                      reference: method === 'CASH' ? null : reference,
                      paidOn,
                    },
                  })
                  .catch(async (err: unknown) => {
                    if (err instanceof ApiError && err.code === 'AMOUNT_CHANGED') await onStale();
                    throw err;
                  });
                toast.success(t('payManyDone', { count: formatCount(res.payouts.length, locale) }));
                await onDone();
              })
            }
          >
            {t('payMany')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
