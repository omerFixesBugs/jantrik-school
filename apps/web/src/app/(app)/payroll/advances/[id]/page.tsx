'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  formatDate,
  formatTaka,
  type PayrollAdvanceDetail,
  type PayrollPayoutMethod,
  type PayrollRepaymentView,
} from '@jantrik/shared';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { LoadError, Panel } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { MoneyField } from '@/components/fees/money-field';
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  AdvanceStatusPill,
  Money,
  PayrollTabs,
  SlipStatus,
  payrollKeys,
  useMonth,
  usePayrollError,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { ReferenceField } from '@/components/payroll/payouts';
import { Button } from '@/components/ui/button';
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
import { NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';

export default function PayrollAdvancePage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Advance />
      </div>
    </PageGate>
  );
}

/**
 * One advance or loan (PY-20): what was given and how, what was recovered from pay and repaid,
 * what is left; a repayment recorded (ACCOUNTANT too); voids by the OWNER or an ADMIN.
 */
function Advance() {
  const t = useTranslations('payroll.advances');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const person = usePersonName();
  const month = useMonth();
  const { id } = useParams<{ id: string }>();
  const key = payrollKeys.advance(session?.tenant?.id, id);
  const advance = useQuery({
    queryKey: key,
    queryFn: () => client.api<PayrollAdvanceDetail>(`/payroll/advances/${id}`),
  });
  const [dialog, setDialog] = useState<'repay' | 'void' | PayrollRepaymentView | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['payroll'] });

  if (advance.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (advance.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(advance.error)}`}
        onRetry={() => void advance.refetch()}
      />
    );
  }
  const a = advance.data;
  return (
    <div
      className="flex max-w-3xl flex-col gap-(--section-gap)"
      data-testid="payroll-advance"
      data-status={a.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link href="/payroll/advances" className="text-link w-fit text-sm">
            {t('back')}
          </Link>
          <h2 className="text-xl font-semibold break-words">
            <span className="font-mono">{a.number}</span> · {t(`kinds.${a.kind}`)} · {person(a)}
          </h2>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <AdvanceStatusPill status={a.status} />
            <span className="text-muted-foreground">
              {formatDate(a.givenOn, locale)} · {t('firstMonth')} {month(a.firstMonth)} ·{' '}
              {t('instalmentOf', { amount: formatTaka(a.instalmentPaisa, locale) })}
            </span>
          </p>
          <p className="text-muted-foreground text-sm break-words">{a.reason}</p>
          {a.voidReason && <p className="text-sm">{a.voidReason}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {a.status === 'ACTIVE' && (
            <Button size="sm" onClick={() => setDialog('repay')} data-testid="payroll-repay">
              {t('repay')}
            </Button>
          )}
          {a.canManage && a.status !== 'VOID' && (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => setDialog('void')}
              data-testid="payroll-advance-void"
            >
              {t('void')}
            </Button>
          )}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-(--gap) sm:grid-cols-4">
        {(
          [
            ['amount', a.amountPaisa],
            ['paidOut', a.paidOutPaisa],
            ['recovered', a.recoveredPaisa],
            ['left', a.leftPaisa],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="bg-card rounded-card min-w-0 border p-3">
            <dt className="text-muted-foreground text-sm">{t(k)}</dt>
            <dd className="text-lg font-semibold">
              <Money paisa={v} testId={`payroll-advance-${k}`} />
            </dd>
          </div>
        ))}
      </dl>
      {a.opening && (
        <p className="text-muted-foreground text-sm">
          {t('opening')} · {t('openingRecovered')} {formatTaka(a.openingRecoveredPaisa, locale)}
        </p>
      )}

      <Panel id="payroll-advance-recoveries" title={t('recoveries')}>
        {a.recoveries.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noRecoveries')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {a.recoveries.map((r) => (
              <li key={r.payslipId} className="flex flex-wrap items-center justify-between gap-2">
                <span className={r.status === 'VOID' ? 'line-through' : undefined}>
                  {month(r.month)} {r.number && <span className="font-mono">· {r.number}</span>}
                </span>
                <span className="flex items-center gap-2">
                  <Money paisa={r.amountPaisa} />
                  {r.status === 'VOID' && <SlipStatus status="VOID" />}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel id="payroll-advance-repayments" title={t('repayments')}>
        {a.repayments.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noRepayments')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm" data-testid="payroll-repayment-list">
            {a.repayments.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className={r.status === 'VOID' ? 'line-through' : undefined}>
                  {formatDate(r.paidOn, locale)} · {tCommon(`method.${r.method}`)}
                  {r.reference && <span className="font-mono"> {r.reference}</span>}
                </span>
                <span className="flex items-center gap-2">
                  <Money paisa={r.amountPaisa} />
                  {r.status === 'ACTIVE' && a.canManage && (
                    <Button size="sm" variant="ghost" onClick={() => setDialog(r)}>
                      {t('voidRepayment')}
                    </Button>
                  )}
                  {r.status === 'VOID' && (
                    <span className="text-muted-foreground text-xs">{r.voidReason}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {a.payouts.length > 0 && (
        <Panel id="payroll-advance-payouts" title={t('payouts')}>
          <ul className="flex flex-col gap-1 text-sm">
            {a.payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className={p.status === 'VOID' ? 'line-through' : undefined}>
                  {formatDate(p.paidOn, locale)} · {tCommon(`method.${p.method}`)}
                  {p.reference && <span className="font-mono"> {p.reference}</span>}
                </span>
                <Money paisa={p.amountPaisa} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <p className="text-muted-foreground text-xs">{tCommon('noStore')}</p>

      {dialog === 'repay' && (
        <RepayDialog
          advance={a}
          onClose={() => setDialog(null)}
          onDone={async () => {
            setDialog(null);
            await refresh();
          }}
        />
      )}
      {dialog === 'void' && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t('voidTitle', { number: a.number })}
          description={t('voidText')}
          confirmLabel={t('void')}
          errorText={describe}
          onConfirm={async (reason) => {
            await client.api(`/payroll/advances/${a.id}/void`, {
              method: 'POST',
              json: { reason },
            });
            toast.success(t('voided'));
            setDialog(null);
            await refresh();
          }}
        />
      )}
      {dialog !== null && typeof dialog === 'object' && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t('voidRepaymentTitle')}
          confirmLabel={t('voidRepayment')}
          errorText={describe}
          onConfirm={async (reason) => {
            await client.api(`/payroll/repayments/${dialog.id}/void`, {
              method: 'POST',
              json: { reason },
            });
            toast.success(t('voided'));
            setDialog(null);
            await refresh();
          }}
        />
      )}
    </div>
  );
}

const REPAY_METHODS: PayrollPayoutMethod[] = ['CASH', 'BANK', 'BKASH', 'NAGAD'];

/** A repayment in cash, by bank or a wallet, never above what is left. */
function RepayDialog({
  advance: a,
  onClose,
  onDone,
}: {
  advance: PayrollAdvanceDetail;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const t = useTranslations('payroll.advances');
  const tPay = useTranslations('payroll.payments');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = usePayrollError();
  const setup = usePayrollSetup();
  const today = setup.data?.today ?? new Date().toISOString().slice(0, 10);
  const [amount, setAmount] = useState<number | null>(a.leftPaisa);
  const [method, setMethod] = useState<PayrollPayoutMethod>('CASH');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState(today);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const blocked =
    !amount || amount <= 0 || amount > a.leftPaisa || (method !== 'CASH' && !reference.trim());
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="payroll-repay-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('repayTitle', { number: a.number })}</DialogTitle>
          <DialogDescription>
            {t('repayText', { left: formatTaka(a.leftPaisa, locale) })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <MoneyField
            id="payroll-repay-amount"
            label={t('amount')}
            valuePaisa={amount}
            onChange={setAmount}
            required
          />
          <SelectField
            id="payroll-repay-method"
            label={tPay('method')}
            value={method}
            onChange={(v) => setMethod(v as PayrollPayoutMethod)}
            options={REPAY_METHODS.map((m) => ({ value: m, label: tCommon(`method.${m}`) }))}
          />
          <ReferenceField
            id="payroll-repay-reference"
            method={method}
            value={reference}
            onChange={setReference}
          />
          <TextField
            id="payroll-repay-day"
            type="date"
            label={tPay('paidOn')}
            value={paidOn}
            onChange={setPaidOn}
            min={addDays(today, -31)}
            max={today}
            required
          />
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
            disabled={busy || blocked}
            data-testid="payroll-repay-confirm"
            onClick={async () => {
              requestId.current ??= randomId();
              setBusy(true);
              setFailure(null);
              try {
                await client.api(`/payroll/advances/${a.id}/repayments`, {
                  method: 'POST',
                  json: {
                    clientRequestId: requestId.current,
                    amountPaisa: amount,
                    method,
                    reference: method === 'CASH' ? null : reference,
                    paidOn,
                  },
                });
                requestId.current = null;
                toast.success(t('repaid'));
                await onDone();
              } catch (err) {
                if (!(err instanceof NetworkError)) requestId.current = null;
                setFailure(describe(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('repay')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
