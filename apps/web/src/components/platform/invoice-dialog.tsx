'use client';

import {
  PAYMENT_METHOD_VALUES,
  formatCount,
  formatDate,
  formatTaka,
  type PaymentMethod,
  type PlatformInvoiceDetail,
  type PlatformInvoiceLine,
} from '@jantrik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BanIcon, WalletIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, TextField } from '@/components/form-kit';
import { calendarDate, usePlatformError } from '@/components/platform/institute-kit';
import { packageName, useBandText } from '@/components/platform/package-kit';
import { MoneyField } from '@/components/platform/taka-field';
import { takaToPaisa } from '@/lib/platform/plan-form';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { DateInput } from '@/components/date-input';
import type { Locale } from '@/i18n/config';
import { usePlatformToday } from '@/lib/platform/hooks';
import { platformApi } from '@/lib/platform/platform-api';
import { InvoiceStatusBadge, periodLabel } from '@/components/platform/billing-kit';
import { yearTopUpValues } from '@/components/billing/year-top-up';

// One invoice, with its payments, "Record payment" and "Void": a file of its own so the pages that
// list invoices load it only when one is opened (next/dynamic; their budgets, perf/budget.json).

const textareaClass =
  'min-h-20 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive dark:bg-input/30';

const dateOf = calendarDate;
/** A discount (negative) as "−৳1,234". */
const amount = (paisa: number, locale: Locale) =>
  paisa < 0 ? `−${formatTaka(-paisa, locale)}` : formatTaka(paisa, locale);

/** One invoice: lines, payments, and the platform's actions (record a payment, void). */
export function InvoiceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations('platformBilling');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const [mode, setMode] = useState<'view' | 'pay' | 'void'>('view');
  const q = useQuery({
    queryKey: ['platform-invoice', id],
    queryFn: () => platformApi<PlatformInvoiceDetail>(`/platform/invoices/${id}`),
  });
  const inv = q.data;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="invoice-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {inv
              ? `${inv.tenant.name} · ${
                  // A top-up invoice (SS-5a3.3): its months' top-ups alone.
                  inv.topUp
                    ? t('topUpTitle', { period: periodLabel(inv, locale) })
                    : periodLabel(inv, locale)
                }`
              : t('invoice')}
          </DialogTitle>
          {inv && (
            <DialogDescription>
              {t('issuedDue', {
                issued: formatDate(dateOf(inv.issuedOn), locale, 'medium'),
                due: formatDate(dateOf(inv.dueOn), locale, 'medium'),
              })}
              {/* A back-dated invoice: the owner's due day too (the review of #220, round 2, N-b). */}
              {inv.graceDueOn &&
                ` · ${t('graceDueOn', { date: formatDate(dateOf(inv.graceDueOn), locale, 'medium') })}`}
            </DialogDescription>
          )}
        </DialogHeader>
        {q.isPending ? (
          <Skeleton className="h-48" />
        ) : q.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{explain(q.error)}</AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-4">
            <InvoiceStatusBadge status={inv!.status} overdue={inv!.overdue} />
            <InvoiceLines invoice={inv!} locale={locale} />
            {inv!.voidReason && (
              <p className="text-muted-foreground text-sm">
                {t('voidedBecause', { reason: inv!.voidReason })}
              </p>
            )}
            <Payments invoice={inv!} locale={locale} />
            {inv!.status === 'ISSUED' && mode === 'view' && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setMode('pay')} data-testid="record-payment">
                  <WalletIcon aria-hidden />
                  {t('recordPayment')}
                </Button>
                {inv!.paidPaisa === 0 && (
                  <Button
                    variant="ghost"
                    onClick={() => setMode('void')}
                    data-testid="void-invoice"
                  >
                    <BanIcon aria-hidden />
                    {t('void')}
                  </Button>
                )}
              </div>
            )}
            {mode === 'pay' && <PaymentForm invoice={inv!} onDone={() => setMode('view')} />}
            {mode === 'void' && <VoidForm invoice={inv!} onDone={() => setMode('view')} />}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * An invoice's lines, the total and what is paid. Each detail names its count (`count`; self-serve
 * 5a-2, SS-5a2.7; the review of #217, round 1, N5): a self-serve institute's per-student and
 * package lines bill the count its invoice's rule set (`studentsRule`): the average daily active
 * students (`average`, only invoices billed from 5a-2 to 5a-4), or the students active when it
 * was billed (`invoiceDay`, a self-serve invoice since 5a-4 whose period was not over, SS-5a2.4),
 * or an average over days already over (`periodAverage`, SS-5a4.1: a month billed after it
 * ended, its own; a year billed with months over, their lowest when below today's count); a
 * catch-up or
 * true-up line, the average of its own days; a platform-made institute's or an earlier invoice's,
 * the students counted at the run (`counted`), and on such an invoice a catch-up line just
 * "students".
 */
export function InvoiceLines({
  invoice: inv,
  locale,
}: {
  invoice: PlatformInvoiceDetail;
  locale: Locale;
}) {
  const t = useTranslations('platformBilling');
  const tModules = useTranslations('platformInstitutes.modules');
  const band = useBandText();
  const own =
    inv.studentsRule === 'DAILY_AVERAGE'
      ? 'average'
      : inv.studentsRule === 'INVOICE_DAY'
        ? 'invoiceDay'
        : inv.studentsRule === 'PERIOD_AVERAGE'
          ? 'periodAverage'
          : 'counted';
  // A true-up line is always its days' average (only 5a-2 makes one). A catch-up line is too,
  // but on an invoice with no rule (a month first billed before 5a-2 and billed again after it)
  // it may be either, so it says only "students" (the review of #217, round 2, nit 4).
  const catchUp = (kind: PlatformInvoiceLine['kind']) =>
    kind === 'CATCH_UP_STUDENTS' || inv.studentsRule !== null ? 'average' : 'counted';
  return (
    <dl className="flex flex-col divide-y rounded-lg border text-sm" data-testid="invoice-lines">
      {inv.lines.map((l, n) => (
        <div key={n} className="flex items-baseline justify-between gap-3 px-3 py-2">
          <dt className="flex min-w-0 flex-col">
            <span className="font-medium">
              {l.kind === 'PACKAGE' && l.package
                ? t('linePackage', { name: packageName(l.package, locale) })
                : l.kind === 'YEAR_TOP_UP' && l.catchUp && l.yearStudents !== null
                  ? // A yearly month's own average above its year's count (SS-5a3.1).
                    t(
                      'lineYearTopUp',
                      yearTopUpValues(
                        {
                          month: l.catchUp.from,
                          students: l.activeStudents ?? 0,
                          yearStudents: l.yearStudents,
                        },
                        locale,
                      ),
                    )
                  : l.kind === 'CATCH_UP_STUDENTS' && l.catchUp
                    ? // A past month's own average above the count it billed (SS-5a2.9).
                      t('lineCatchUpStudents', {
                        from: formatDate(l.catchUp.from, locale),
                        to: formatDate(l.catchUp.to, locale),
                      })
                    : l.kind === 'CATCH_UP' && l.catchUp
                      ? // A past month's days at a dearer setting, by days (SS-5a.14).
                        t('lineCatchUp', {
                          from: formatDate(l.catchUp.from, locale),
                          to: formatDate(l.catchUp.to, locale),
                          setting:
                            l.catchUp.pricing === 'PACKAGE' &&
                            l.catchUp.packageNameBn !== null &&
                            l.catchUp.packageNameEn !== null
                              ? packageName(
                                  {
                                    nameBn: l.catchUp.packageNameBn,
                                    nameEn: l.catchUp.packageNameEn,
                                  },
                                  locale,
                                )
                              : l.catchUp.pricing === 'FLAT'
                                ? t('catchUp_FLAT')
                                : t('catchUp_PER_STUDENT'),
                        })
                      : l.kind === 'MODULE' && l.module
                        ? tModules(l.module)
                        : t(`line_${l.kind}`)}
            </span>
            {l.kind === 'PACKAGE' && l.package ? (
              // The band billed, the students counted when it was issued, the price × months.
              <span className="text-muted-foreground" data-testid="package-line-detail">
                {t('lineDetailPackage', {
                  band: band(l.package.fromStudents, l.package.toStudents, locale),
                  students: formatCount(l.activeStudents ?? 0, locale),
                  unit: formatTaka(l.unitPaisa, locale),
                  months: l.months,
                  count: own,
                })}
              </span>
            ) : l.kind === 'YEAR_TOP_UP' ? (
              // One month of the year at the average less at its count, after the discount.
              <span className="text-muted-foreground" data-testid="year-top-up-line-detail">
                {t('lineDetailYearTopUp')}
              </span>
            ) : l.kind === 'CATCH_UP' || l.kind === 'CATCH_UP_STUDENTS' ? (
              // The month more, by days, at the days' average (a true-up: the month's own).
              <span
                className="text-muted-foreground"
                data-testid={
                  l.kind === 'CATCH_UP' ? 'catch-up-line-detail' : 'catch-up-students-line-detail'
                }
              >
                {t('lineDetailCatchUp', {
                  unit: formatTaka(l.unitPaisa, locale),
                  students: formatCount(l.activeStudents ?? 0, locale),
                  count: catchUp(l.kind),
                })}
              </span>
            ) : l.activeStudents !== null ? (
              <span className="text-muted-foreground">
                {t('lineDetail', {
                  students: formatCount(l.activeStudents, locale),
                  unit: formatTaka(l.unitPaisa, locale),
                  months: l.months,
                  count: own,
                })}
              </span>
            ) : (
              (l.kind === 'FLAT' || l.kind === 'MINIMUM') &&
              l.months > 1 && (
                <span className="text-muted-foreground">
                  {t('lineDetailFlat', { unit: formatTaka(l.unitPaisa, locale), months: l.months })}
                </span>
              )
            )}
          </dt>
          <dd className="font-numeric shrink-0">{amount(l.amountPaisa, locale)}</dd>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 px-3 py-2 font-semibold">
        <dt>{t('total')}</dt>
        <dd className="font-numeric">{formatTaka(inv.totalPaisa, locale)}</dd>
      </div>
      <div className="flex items-baseline justify-between gap-3 px-3 py-2">
        <dt className="text-muted-foreground">{t('paid')}</dt>
        <dd className="font-numeric">{formatTaka(inv.paidPaisa, locale)}</dd>
      </div>
    </dl>
  );
}

function Payments({ invoice: inv, locale }: { invoice: PlatformInvoiceDetail; locale: Locale }) {
  const t = useTranslations('platformBilling');
  if (inv.payments.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t('payments')}</h3>
      <ul className="flex flex-col gap-2" data-testid="invoice-payments">
        {inv.payments.map((p) => (
          <li key={p.id} className="flex flex-col rounded-lg border px-3 py-2 text-sm">
            <span className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">
                {t(`method_${p.method}`)}
                {p.reference && (
                  <span className="text-muted-foreground font-normal" dir="ltr">
                    {' '}
                    · {p.reference}
                  </span>
                )}
              </span>
              <span className="font-numeric">{formatTaka(p.amountPaisa, locale)}</span>
            </span>
            <span className="text-muted-foreground">
              {t('paidOnBy', {
                date: formatDate(dateOf(p.paidOn), locale, 'medium'),
                name: p.recordedBy ?? '—',
              })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** After a billing change: the invoice, its institute and the lists show the new state. */
function useBillingRefresh(invoice: PlatformInvoiceDetail) {
  const queryClient = useQueryClient();
  return (next: PlatformInvoiceDetail) => {
    queryClient.setQueryData(['platform-invoice', invoice.id], next);
    for (const key of ['platform-invoices', 'platform-institutes']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
    void queryClient.invalidateQueries({ queryKey: ['platform-institute', invoice.tenant.id] });
  };
}

function PaymentForm({
  invoice: inv,
  onDone,
}: {
  invoice: PlatformInvoiceDetail;
  onDone: () => void;
}) {
  const t = useTranslations('platformBilling');
  const explain = usePlatformError();
  const refresh = useBillingRefresh(inv);
  const today = usePlatformToday();
  const left = inv.totalPaisa - inv.paidPaisa;
  const [amount, setAmount] = useState((left / 100).toString());
  const [method, setMethod] = useState<PaymentMethod>('BKASH');
  const [reference, setReference] = useState('');
  const [paidOn, setPaidOn] = useState<string>(today);
  const [invalid, setInvalid] = useState(false);
  const pay = useMutation({
    mutationFn: (body: {
      amountPaisa: number;
      method: PaymentMethod;
      reference: string | null;
      paidOn: string;
    }) =>
      platformApi<PlatformInvoiceDetail>(`/platform/invoices/${inv.id}/payments`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: (next) => {
      refresh(next);
      toast.success(next.status === 'PAID' ? t('paidInFull') : t('paymentRecorded'));
      onDone();
    },
    onError: (e) => toast.error(explain(e)),
  });
  const submit = () => {
    const paisa = takaToPaisa(amount);
    const ok = paisa !== null && paisa >= 1 && paisa <= left && Boolean(paidOn);
    setInvalid(!ok);
    if (ok)
      pay.mutate({ amountPaisa: paisa!, method, reference: reference.trim() || null, paidOn });
  };
  return (
    <form
      className="flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      data-testid="payment-form"
    >
      <MoneyField
        id="payment-amount"
        label={t('amount')}
        value={amount}
        onChange={setAmount}
        error={invalid ? t('errorAmount') : null}
        testId="payment-amount"
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{t('method')}</legend>
        <div className="flex flex-wrap gap-2">
          {PAYMENT_METHOD_VALUES.map((m) => (
            <ChoiceChip
              key={m}
              type="radio"
              name="payment-method"
              checked={method === m}
              onChange={() => setMethod(m)}
            >
              {t(`method_${m}`)}
            </ChoiceChip>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="payment-reference"
          label={t('reference')}
          hint={t('referenceHint')}
          value={reference}
          onChange={setReference}
          dir="ltr"
          maxLength={100}
        />
        <Field id="payment-date" label={t('paidOn')}>
          <DateInput id="payment-date" value={paidOn} max={today} onValueChange={setPaidOn} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pay.isPending} data-testid="save-payment">
          {t('savePayment')}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

function VoidForm({
  invoice: inv,
  onDone,
}: {
  invoice: PlatformInvoiceDetail;
  onDone: () => void;
}) {
  const t = useTranslations('platformBilling');
  const explain = usePlatformError();
  const refresh = useBillingRefresh(inv);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const voidIt = useMutation({
    mutationFn: (body: { reason: string }) =>
      platformApi<PlatformInvoiceDetail>(`/platform/invoices/${inv.id}/void`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: (next) => {
      refresh(next);
      toast.success(t('voided'));
      onDone();
    },
    onError: (e) => toast.error(explain(e)),
  });
  return (
    <form
      className="flex flex-col gap-3 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const ok = reason.trim().length >= 3;
        setInvalid(!ok);
        if (ok) voidIt.mutate({ reason: reason.trim() });
      }}
    >
      <p className="text-muted-foreground text-sm">{t('voidHint')}</p>
      <Field
        id="void-reason"
        label={t('reason')}
        error={invalid ? t('errorReason') : null}
        required
      >
        <textarea
          id="void-reason"
          className={textareaClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={invalid || undefined}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" disabled={voidIt.isPending}>
          {t('void')}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
