'use client';

import { formatTaka, type BillingInvoice, type BillingView } from '@jantrik/shared';
import { SendIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { BillingClaimList, BillingPaySteps } from '@/components/billing/billing-claims';
import { dayText } from '@/components/billing/billing-invoices';
import { Field, SectionCard, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Locale } from '@/i18n/config';
import { useClaim } from '@/lib/billing';
import {
  claimError,
  claimInput,
  claimsOf,
  dueOf,
  initialClaimForm,
  invoicesToPay,
  payState,
  type ClaimField,
  type ClaimForm,
  type ClaimProblem,
} from '@/lib/billing-claim';
import { useErrorMessage } from '@/lib/hooks';

// Paying by bKash on /billing (self-serve step 5b, docs/plans/self-serve-saas.md → SS-5b.15):
// loaded only where it shows (the page's first load stays small). Under each open invoice, the
// steps (Send Money of what is due to Jantrik's number, with the invoice's reference) and the
// claim (the TrxID, the number it was sent from, the amount sent); then its claims, waiting,
// approved or rejected. A platform admin checks each by hand (SS-5b.8).

export function BillingPay({ view }: { view: BillingView }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const toPay = invoicesToPay(view);
  // Claims of invoices no longer open (paid or void): shown below, as a record.
  const earlier = view.invoices.filter(
    (i) => i.status !== 'ISSUED' && claimsOf(view, i.id).length > 0,
  );
  return (
    <SectionCard id="billing-pay" title={t('payTitle')} hint={t('payHint')}>
      {toPay.map((invoice) => (
        <InvoicePay key={invoice.id} view={view} invoice={invoice} />
      ))}
      {earlier.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{t('claimsEarlier')}</h3>
          {earlier.map((i) => (
            <div key={i.id} className="flex flex-col gap-1.5">
              <span className="text-muted-foreground text-sm">
                {t('invoicePeriod', {
                  from: dayText(i.periodStart, locale),
                  to: dayText(i.periodEnd, locale),
                })}
              </span>
              <BillingClaimList claims={claimsOf(view, i.id)} />
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

/**
 * One open invoice: what is left, then the steps and the form, or its claim waiting. While
 * Jantrik's number is not set, no form (the invoices card says so) but its claims.
 */
function InvoicePay({ view, invoice }: { view: BillingView; invoice: BillingInvoice }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const state = payState(view, invoice);
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border p-3 sm:p-4"
      data-testid="billing-pay-invoice"
      data-state={state}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="font-medium">
          {t('invoicePeriod', {
            from: dayText(invoice.periodStart, locale),
            to: dayText(invoice.periodEnd, locale),
          })}
        </span>
        <span className="text-sm">
          {t('payDue', { amount: formatTaka(dueOf(invoice), locale) })}
        </span>
      </div>
      {state === 'form' && view.bkashNumber && (
        <>
          <BillingPaySteps
            amountPaisa={dueOf(invoice)}
            bkashNumber={view.bkashNumber}
            reference={invoice.reference}
          />
          <ClaimFormView invoice={invoice} />
        </>
      )}
      <BillingClaimList claims={claimsOf(view, invoice.id)} />
    </div>
  );
}

/** The claim: the TrxID, the number it was sent from, the amount sent (prefilled with the due). */
function ClaimFormView({ invoice }: { invoice: BillingInvoice }) {
  const t = useTranslations('billing');
  const describe = useErrorMessage();
  const claim = useClaim();
  const [form, setForm] = useState<ClaimForm>(() => initialClaimForm(invoice));
  const [problems, setProblems] = useState<Partial<Record<ClaimField, ClaimProblem>>>({});
  const [refused, setRefused] = useState<string | null>(null);
  const [fieldRefused, setFieldRefused] = useState<Partial<Record<ClaimField, string>>>({});
  const id = (field: string) => `claim-${invoice.id}-${field}`;
  const set = (field: keyof ClaimForm) => (value: string) => {
    setForm((f) => ({ ...f, [field]: value }));
    setRefused(null);
    setFieldRefused({});
  };
  const errorOf = (field: ClaimField) =>
    fieldRefused[field] ?? (problems[field] ? t(`claimProblem_${problems[field]}`) : null);
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      data-testid="billing-claim-form"
      onSubmit={(e) => {
        e.preventDefault();
        const out = claimInput(invoice, form);
        setProblems(out.problems);
        if (!out.body) return;
        claim.mutate(out.body, {
          onSuccess: () => {
            toast.success(t('claimSent'));
            setForm(initialClaimForm(invoice));
          },
          onError: (error) => {
            const known = claimError(error);
            const text = known ? t(`claimError_${known.key}`) : describe(error);
            if (known?.field) setFieldRefused({ [known.field]: text });
            else setRefused(text);
          },
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField
          id={id('trx')}
          label={t('claimTrxId')}
          hint={t('claimTrxIdHint')}
          value={form.trxId}
          onChange={set('trxId')}
          error={errorOf('trxId')}
          required
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={20}
          dir="ltr"
          data-testid="claim-trx"
        />
        <TextField
          id={id('sender')}
          label={t('claimSender')}
          value={form.senderNumber}
          onChange={set('senderNumber')}
          error={errorOf('senderNumber')}
          required
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          dir="ltr"
          data-testid="claim-sender"
        />
        <Field
          id={id('amount')}
          label={t('claimAmount')}
          hint={t('claimAmountHint')}
          error={errorOf('amountPaisa')}
          required
        >
          <div className="relative">
            <span
              aria-hidden
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
            >
              ৳
            </span>
            <Input
              id={id('amount')}
              className="pl-7"
              inputMode="decimal"
              dir="ltr"
              value={form.amount}
              onChange={(e) => set('amount')(e.target.value)}
              aria-invalid={errorOf('amountPaisa') ? true : undefined}
              aria-describedby={
                errorOf('amountPaisa') ? `${id('amount')}-error` : `${id('amount')}-hint`
              }
              data-testid="claim-amount"
            />
          </div>
        </Field>
      </div>
      {refused && (
        <Alert variant="destructive">
          <AlertDescription role="alert">{refused}</AlertDescription>
        </Alert>
      )}
      <Button
        type="submit"
        className="w-full sm:w-fit"
        disabled={claim.isPending}
        data-testid="claim-submit"
      >
        <SendIcon aria-hidden />
        {t('claimSubmit')}
      </Button>
    </form>
  );
}
