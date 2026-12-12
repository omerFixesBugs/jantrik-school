'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  NO_STRUCTURE,
  PAID_ALREADY,
  formatCount,
  formatDate,
  formatTaka,
  type PayrollPayslipView,
  type PayrollRunFlag,
  type PayrollRunView,
} from '@jantrik/shared';
import { FileSpreadsheetIcon, PrinterIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { LoadError, Panel } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { MoneyField } from '@/components/fees/money-field';
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  PayrollTabs,
  RunStatus,
  SlipStatus,
  payrollKeys,
  useLabel,
  useMonth,
  usePayrollError,
  usePayrollRoles,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { RunPayments } from '@/components/payroll/payouts';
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
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { fundById, payslipFundChoices, type FundChoice } from '@/lib/payroll/funds';

export default function PayrollRunPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Run />
      </div>
    </PageGate>
  );
}

type Act = (path: string, init?: { method?: string; json?: unknown }) => Promise<void>;

/**
 * One pay run (PY1 → Monthly runs, the approval screen): a draft is checked here (flags, arrears
 * proposals, lines added by hand with a reason, people left out) and approved by the OWNER with
 * the token the screen showed (PY-4, PB-7); an approved run shows numbers, voids and prints.
 */
function Run() {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const tKind = useTranslations('payroll.common.kind');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const month = useMonth();
  const { id } = useParams<{ id: string }>();
  const key = payrollKeys.run(session?.tenant?.id, id);
  const run = useQuery({
    queryKey: key,
    queryFn: () => client.api<PayrollRunView>(`/payroll/runs/${id}`),
  });
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [approving, setApproving] = useState(false);

  /** A change to the draft: the answer is the run as it is now. */
  const act: Act = async (path, init = { method: 'POST' }) => {
    const next = await client.api<PayrollRunView>(path, {
      method: init.method ?? 'POST',
      json: init.json,
    });
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: payrollKeys.runs(session?.tenant?.id) });
  };

  if (run.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (run.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(run.error)}`}
        onRetry={() => void run.refetch()}
      />
    );
  }
  const r = run.data;
  const draft = r.status === 'DRAFT';
  const toIssue = r.payslipList.filter((p) => p.status === 'DRAFT' && p.grossPaisa > 0);

  return (
    <div
      className="flex flex-col gap-(--section-gap)"
      data-testid="payroll-run"
      data-status={r.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link href="/payroll" className="text-link w-fit text-sm">
            {t('back')}
          </Link>
          <h2 className="text-xl font-semibold">
            {month(r.month)} · {tKind(r.kind)}
            {r.title ? ` · ${r.title}` : ''}
          </h2>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <RunStatus status={r.status} />
            {r.approvedAt && (
              <span className="text-muted-foreground">
                {t('approvedBy', { date: formatDate(r.approvedAt.slice(0, 10), locale) })}
              </span>
            )}
            {r.cancelReason && <span className="text-muted-foreground">{r.cancelReason}</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {draft && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await act(`/payroll/runs/${r.id}/recompute`);
                    toast.success(t('recomputed'));
                  } catch (err) {
                    toast.error(describe(err));
                  } finally {
                    setBusy(false);
                  }
                }}
                data-testid="payroll-run-recompute"
              >
                <RefreshCwIcon aria-hidden />
                {t('recompute')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCancelling(true)}
                data-testid="payroll-run-cancel"
              >
                {t('cancelRun')}
              </Button>
            </>
          )}
          {r.status === 'APPROVED' && (
            <>
              <ButtonLink
                variant="outline"
                size="sm"
                href={`/payroll/runs/${r.id}/print`}
                data-testid="payroll-run-print"
              >
                <PrinterIcon aria-hidden />
                {t('printAll')}
              </ButtonLink>
              <ButtonLink
                variant="outline"
                size="sm"
                href={`/payroll/runs/${r.id}/sheet`}
                data-testid="payroll-run-sheet"
              >
                <FileSpreadsheetIcon aria-hidden />
                {t('sheet')}
              </ButtonLink>
            </>
          )}
        </div>
      </div>

      <dl className="grid gap-(--gap) sm:grid-cols-3">
        {(
          [
            ['gross', r.grossPaisa],
            ['deductions', r.grossPaisa - r.netPaisa],
            ['net', r.netPaisa],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="bg-card rounded-card min-w-0 border p-3">
            <dt className="text-muted-foreground text-sm">{tCommon(k)}</dt>
            <dd className="text-lg font-semibold">
              <Money paisa={v} testId={`payroll-run-${k}`} />
            </dd>
          </div>
        ))}
      </dl>

      {draft && (
        <div className="flex flex-col gap-2" data-testid="payroll-run-approve-area">
          {r.approveBlocked && (
            <p className="text-muted-foreground text-sm" data-testid="payroll-run-blocked">
              {t(`blocked.${r.approveBlocked}`)}
            </p>
          )}
          <Button
            size="lg"
            className="w-fit"
            disabled={r.approveBlocked !== null}
            onClick={() => setApproving(true)}
            data-testid="payroll-run-approve"
          >
            {t('approve')}
          </Button>
        </div>
      )}

      {r.status === 'APPROVED' && <RunPayments runId={r.id} />}

      {draft && r.flags.length > 0 && <Flags run={r} />}
      {draft && r.proposals.length > 0 && <Proposals run={r} act={act} />}

      <section className="flex flex-col gap-2" aria-labelledby="payroll-payslips">
        <h3 id="payroll-payslips" className="font-semibold">
          {t('payslips')} ({formatCount(r.payslipList.length, locale)})
        </h3>
        <ul className="flex flex-col gap-2" data-testid="payroll-payslip-list">
          {r.payslipList.map((p) => (
            <PayslipRow key={p.id} run={r} payslip={p} act={act} />
          ))}
        </ul>
      </section>

      {cancelling && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setCancelling(false)}
          title={t('cancelTitle')}
          description={t('cancelText')}
          confirmLabel={t('cancelRun')}
          errorText={describe}
          confirmTestId="payroll-run-cancel-confirm"
          onConfirm={async (reason) => {
            await act(`/payroll/runs/${r.id}/cancel`, { json: { reason } });
            toast.success(t('cancelled'));
            setCancelling(false);
          }}
        />
      )}
      {approving && r.previewToken && (
        <ApproveDialog
          count={toIssue.length}
          netPaisa={toIssue.reduce((s, p) => s + p.netPaisa, 0)}
          onClose={() => setApproving(false)}
          onConfirm={async () => {
            try {
              await act(`/payroll/runs/${r.id}/approve`, {
                json: { previewToken: r.previewToken },
              });
            } catch (err) {
              if (!(err instanceof ApiError && err.code === 'RUN_CHANGED')) throw err;
              // PB-35: the run, or what it is computed from, moved since it was shown. It is
              // computed again here and shown; the approver checks it and approves again.
              await act(`/payroll/runs/${r.id}/recompute`);
              setApproving(false);
              toast.warning(t('changedRecomputed'));
              return;
            }
            toast.success(t('approved'));
            setApproving(false);
          }}
        />
      )}
    </div>
  );
}

function ApproveDialog({
  count,
  netPaisa,
  onClose,
  onConfirm,
}: {
  count: number;
  netPaisa: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const describe = usePayrollError();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="payroll-approve-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('approveTitle')}</DialogTitle>
          <DialogDescription>
            {t('approveText', {
              count: formatCount(count, locale),
              net: formatTaka(netPaisa, locale),
            })}
          </DialogDescription>
        </DialogHeader>
        {failure && (
          <p className="text-destructive text-sm" role="alert" data-testid="payroll-approve-error">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button
            disabled={busy}
            data-testid="payroll-approve-confirm"
            onClick={async () => {
              setBusy(true);
              setFailure(null);
              try {
                await onConfirm();
              } catch (err) {
                setFailure(describe(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('approve')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What deserves a second look, person by person (PY1 → The approval screen). */
function Flags({ run }: { run: PayrollRunView }) {
  const t = useTranslations('payroll.run');
  const tFlags = useTranslations('payroll.run.flags');
  const locale = useLocale() as Locale;
  const person = usePersonName();
  const byPayslip = new Map<string, PayrollRunFlag[]>();
  for (const f of run.flags) byPayslip.set(f.payslipId, [...(byPayslip.get(f.payslipId) ?? []), f]);
  return (
    <Panel id="payroll-flags" title={t('flagsTitle')} testId="payroll-flags">
      <ul className="flex flex-col gap-2 text-sm">
        {[...byPayslip.entries()].map(([payslipId, flags]) => {
          const p = run.payslipList.find((x) => x.id === payslipId);
          if (!p) return null;
          return (
            <li key={payslipId} data-testid={`payroll-flags-${p.employeeCode}`}>
              <span className="font-medium">
                <span className="font-mono">{p.employeeCode}</span> {person(p)}
              </span>
              <ul className="text-muted-foreground ms-4 list-disc">
                {flags.map((f) => (
                  <li key={f.kind} data-flag={f.kind}>
                    {tFlags(f.kind, {
                      previous: formatTaka(f.previousNetPaisa ?? 0, locale),
                    })}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** Arrears a back-dated increment left due (PB-4): each added to the payslip by a tap. */
function Proposals({ run, act }: { run: PayrollRunView; act: Act }) {
  const t = useTranslations('payroll.run');
  const locale = useLocale() as Locale;
  const describe = usePayrollError();
  const person = usePersonName();
  const month = useMonth();
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <Panel id="payroll-proposals" title={t('proposals')} testId="payroll-proposals">
      <ul className="flex flex-col gap-2">
        {run.proposals.map((x) => {
          const p = run.payslipList.find((s) => s.id === x.payslipId);
          return (
            <li
              key={`${x.payslipId}-${x.month}`}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-sm">
                {t('proposal', {
                  name: p ? person(p) : '',
                  amount: formatTaka(x.amountPaisa, locale),
                  month: month(x.month),
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                data-testid={`payroll-proposal-accept-${x.month}`}
                onClick={async () => {
                  setBusy(x.payslipId);
                  try {
                    await act(`/payroll/payslips/${x.payslipId}/arrears`, {
                      json: { month: x.month },
                    });
                  } catch (err) {
                    toast.error(describe(err));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {t('accept')}
              </Button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** One payslip in the run: its lines, and what may be done to it in this state. */
function PayslipRow({
  run,
  payslip: p,
  act,
}: {
  run: PayrollRunView;
  payslip: PayrollPayslipView;
  act: Act;
}) {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const person = usePersonName();
  const label = useLabel();
  const month = useMonth();
  const { owns } = usePayrollRoles();
  const draft = run.status === 'DRAFT';
  const [dialog, setDialog] = useState<'line' | 'exclude' | 'void' | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      className="bg-card rounded-card border"
      data-testid={`payroll-payslip-${p.employeeCode}`}
      data-status={p.status}
    >
      <details>
        <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-3 py-3">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium break-words">
              <span className="font-mono">{p.employeeCode}</span> · {person(p)}
            </span>
            <span className="text-muted-foreground text-sm">
              {p.number && <span className="font-mono">{p.number} · </span>}
              {tCommon('days', {
                paid: formatCount(p.daysPaid, locale),
                total: formatCount(p.daysInMonth, locale),
              })}
              {p.excludeReason &&
                ` · ${
                  p.excludeReason === NO_STRUCTURE
                    ? tCommon('noStructure')
                    : p.excludeReason === PAID_ALREADY
                      ? tCommon('paidAlready')
                      : p.excludeReason === 'NOTHING_TO_PAY'
                        ? tCommon('nothingToPay')
                        : p.excludeReason
                }`}
            </span>
          </span>
          <span className="flex items-center gap-3">
            <Money
              paisa={p.netPaisa}
              className="font-semibold"
              testId={`payroll-net-${p.employeeCode}`}
            />
            <SlipStatus status={p.status} />
          </span>
        </summary>
        <div className="flex flex-col gap-3 border-t px-3 py-3">
          <table className="w-full text-sm">
            <tbody className="divide-y">
              {p.lines.map((l) => (
                <tr key={l.id}>
                  <td className="py-1.5 pe-2">
                    <span className="break-words">
                      {l.arrearsMonth
                        ? t('arrears', { month: month(l.arrearsMonth) })
                        : label(l.labelBn, l.labelEn)}
                    </span>
                    {l.source === 'MANUAL' && (
                      <span className="text-muted-foreground block text-xs">
                        {t('manual')}: {l.reason}
                      </span>
                    )}
                  </td>
                  <td className="text-muted-foreground py-1.5 pe-2 text-xs">
                    {tCommon(`componentKind.${l.kind}`)}
                  </td>
                  <td className="py-1.5 text-end whitespace-nowrap">
                    <Money paisa={l.kind === 'DEDUCTION' ? -l.amountPaisa : l.amountPaisa} />
                  </td>
                  {draft && (
                    <td className="w-10 py-1.5 text-end">
                      {(l.source === 'MANUAL' || l.source === 'ARREARS') && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('removeLine')}
                          disabled={busy}
                          onClick={() =>
                            void attempt(() =>
                              act(`/payroll/payslips/${p.id}/lines/${l.id}`, { method: 'DELETE' }),
                            )
                          }
                        >
                          <Trash2Icon aria-hidden />
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="flex flex-wrap justify-end gap-x-4 gap-y-1 text-sm">
            <span>
              {tCommon('gross')} <Money paisa={p.grossPaisa} />
            </span>
            <span>
              {tCommon('deductions')} <Money paisa={p.deductionsPaisa} />
            </span>
            <span className="font-semibold">
              {tCommon('net')} <Money paisa={p.netPaisa} />
            </span>
          </p>
          {p.shortfallPaisa > 0 && (
            <p className="text-warning text-sm">
              {t('shortfall', { amount: formatTaka(p.shortfallPaisa, locale) })}
            </p>
          )}
          {p.voidReason && <p className="text-sm">{p.voidReason}</p>}
          <PayslipFund run={run} payslip={p} act={act} />
          <div className="flex flex-wrap gap-2">
            {draft && p.status === 'DRAFT' && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDialog('line')}
                  data-testid={`payroll-add-line-${p.employeeCode}`}
                >
                  {t('addLine')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDialog('exclude')}
                  data-testid={`payroll-exclude-${p.employeeCode}`}
                >
                  {t('exclude')}
                </Button>
              </>
            )}
            {draft &&
              p.status === 'EXCLUDED' &&
              p.excludeReason !== NO_STRUCTURE &&
              p.excludeReason !== PAID_ALREADY && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void attempt(() => act(`/payroll/payslips/${p.id}/include`))}
                  data-testid={`payroll-include-${p.employeeCode}`}
                >
                  {t('include')}
                </Button>
              )}
            {(p.status === 'ISSUED' || p.status === 'VOID') && (
              <ButtonLink
                size="sm"
                variant="outline"
                href={`/payroll/payslips/${p.id}/print`}
                data-testid={`payroll-print-${p.employeeCode}`}
              >
                <PrinterIcon aria-hidden />
                {tCommon('print')}
              </ButtonLink>
            )}
            {owns && p.status === 'ISSUED' && (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setDialog('void')}
                data-testid={`payroll-void-${p.employeeCode}`}
              >
                {t('void')}
              </Button>
            )}
          </div>
        </div>
      </details>

      {dialog === 'line' && (
        <LineDialog
          payslip={p}
          onClose={() => setDialog(null)}
          onAdd={async (body) => {
            await act(`/payroll/payslips/${p.id}/lines`, { json: body });
            toast.success(t('lineAdded'));
            setDialog(null);
          }}
        />
      )}
      {dialog === 'exclude' && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t('excludeTitle', { name: person(p) })}
          description={t('excludeText')}
          confirmLabel={t('exclude')}
          errorText={describe}
          confirmTestId="payroll-exclude-confirm"
          onConfirm={async (reason) => {
            await act(`/payroll/payslips/${p.id}/exclude`, { json: { reason } });
            setDialog(null);
          }}
        />
      )}
      {dialog === 'void' && (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          title={t('voidTitle', { number: p.number ?? '' })}
          description={t('voidText')}
          confirmLabel={t('void')}
          errorText={describe}
          confirmTestId="payroll-void-confirm"
          onConfirm={async (reason) => {
            await client.api(`/payroll/payslips/${p.id}/void`, {
              method: 'POST',
              json: { reason },
            });
            toast.success(t('voided'));
            setDialog(null);
            await queryClient.invalidateQueries({
              queryKey: payrollKeys.run(session?.tenant?.id, run.id),
            });
          }}
        />
      )}
    </li>
  );
}

/**
 * Which fund pays a payslip (4c, docs/accounts.md → Posting): the person's own fund unless one is
 * chosen here on the draft (flagged for the approver); once issued, the fund it was paid from.
 * Every fund that may pay salaries is offered but the person's own (so General whenever theirs is
 * another); a fund that can no longer pay shows as itself, marked (review round 1 of #84). Shown
 * when the books have a fund other than General that may pay salaries, or the payslip's is another.
 */
function PayslipFund({
  run,
  payslip: p,
  act,
}: {
  run: PayrollRunView;
  payslip: PayrollPayslipView;
  act: Act;
}) {
  const t = useTranslations('payroll.run');
  const describe = usePayrollError();
  const label = useLabel();
  const setup = usePayrollSetup();
  const [busy, setBusy] = useState(false);
  const all = setup.data?.funds ?? [];
  const named = (f: FundChoice) =>
    f.mark === 'CLOSED'
      ? t('fundMarkedClosed', { fund: label(f.nameBn, f.nameEn) })
      : f.mark === 'NOT_PAYING'
        ? t('fundMarkedNotPaying', { fund: label(f.nameBn, f.nameEn) })
        : label(f.nameBn, f.nameEn);
  if (run.status !== 'DRAFT' || p.status !== 'DRAFT') {
    if (p.status !== 'ISSUED' && p.status !== 'VOID') return null;
    const f = fundById(all, p.fundId);
    // Paid from General while no other fund may pay salaries: nothing to say.
    if (!f || (f.isGeneral && !all.some((x) => x.canPaySalaries && !x.isGeneral))) return null;
    return (
      <p className="text-muted-foreground text-sm" data-testid={`payroll-fund-${p.employeeCode}`}>
        {t('fundPaidFrom', { fund: label(f.nameBn, f.nameEn) })}
      </p>
    );
  }
  const choices = payslipFundChoices(all, p);
  if (!choices) return null;
  return (
    <SelectField
      id={`payroll-fund-${p.id}`}
      label={t('fund')}
      hint={p.fundChosen ? t('fundChosenHint') : t('fundOwnHint')}
      value={p.fundChosen ? (p.fundId ?? '') : ''}
      disabled={busy}
      placeholder={choices.own ? t('fundOwn', { fund: named(choices.own) }) : t('fundOwnPlain')}
      options={choices.options.map((f) => ({ value: f.id, label: named(f) }))}
      className="max-w-sm"
      onChange={(v) => {
        setBusy(true);
        act(`/payroll/payslips/${p.id}/fund`, {
          method: 'PUT',
          json: { fundId: v === '' ? null : v },
        })
          .catch((err: unknown) => toast.error(describe(err)))
          .finally(() => setBusy(false));
      }}
    />
  );
}

/** A line added by hand (PY-12): earning or deduction, an amount and always a reason. */
function LineDialog({
  payslip,
  onClose,
  onAdd,
}: {
  payslip: PayrollPayslipView;
  onClose: () => void;
  onAdd: (body: {
    kind: 'EARNING' | 'DEDUCTION';
    labelBn: string;
    labelEn?: string;
    amountPaisa: number;
    reason: string;
  }) => Promise<void>;
}) {
  const t = useTranslations('payroll.run');
  const tCommon = useTranslations('payroll.common');
  const describe = usePayrollError();
  const person = usePersonName();
  const [kind, setKind] = useState<'EARNING' | 'DEDUCTION'>('EARNING');
  const [labelBn, setLabelBn] = useState('');
  const [labelEn, setLabelEn] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const blocked = !labelBn.trim() || !amount || amount <= 0;
  return (
    <ReasonDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`${t('addLine')} · ${person(payslip)}`}
      confirmLabel={t('addLine')}
      errorText={describe}
      blocked={blocked}
      testId="payroll-line-dialog"
      reasonTestId="payroll-line-reason"
      confirmTestId="payroll-line-confirm"
      onConfirm={async (reason) =>
        onAdd({
          kind,
          labelBn: labelBn.trim(),
          labelEn: labelEn.trim() || undefined,
          amountPaisa: amount!,
          reason,
        })
      }
    >
      <SelectField
        id="payroll-line-kind"
        label={t('lineKind')}
        value={kind}
        onChange={(v) => setKind(v as 'EARNING' | 'DEDUCTION')}
        options={[
          { value: 'EARNING', label: tCommon('componentKind.EARNING') },
          { value: 'DEDUCTION', label: tCommon('componentKind.DEDUCTION') },
        ]}
      />
      <TextField
        id="payroll-line-label-bn"
        label={t('labelBn')}
        value={labelBn}
        onChange={setLabelBn}
        maxLength={80}
        required
      />
      <TextField
        id="payroll-line-label-en"
        label={t('labelEn')}
        value={labelEn}
        onChange={setLabelEn}
        maxLength={80}
      />
      <MoneyField
        id="payroll-line-amount"
        label={t('amount')}
        valuePaisa={amount}
        onChange={setAmount}
        testId="payroll-line-amount"
        required
      />
    </ReasonDialog>
  );
}
