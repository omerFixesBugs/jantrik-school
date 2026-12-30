'use client';

import { addDays, type BillingView } from '@jantrik/shared';
import { InfoIcon, ReceiptTextIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { BillingInvoices, dayText } from '@/components/billing/billing-invoices';
import { unpaidStanding } from '@/components/billing/unpaid';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useBilling } from '@/lib/billing';
import { showsPay } from '@/lib/billing-claim';
import { canChoose } from '@/lib/billing-choice';
import { useErrorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

// The choice and paying by bKash load only where they show (the page's first load stays small).
const BillingForm = dynamic(
  () => import('@/components/billing/billing-form').then((m) => m.BillingForm),
  { loading: () => <Skeleton className="h-64" /> },
);
const BillingPay = dynamic(
  () => import('@/components/billing/billing-pay').then((m) => m.BillingPay),
  { loading: () => <Skeleton className="h-48" /> },
);

/**
 * The owner's billing (self-serve step 5a, docs/plans/self-serve-saas.md → SS-5a.12): where the
 * institute stands, the choice of plan (a package on sale or build your own, the month's total,
 * then Subscribe or Save changes), and Jantrik's invoices. A self-serve institute's owners only;
 * a lapsed trial's read-only owner chooses here too, and pays its first invoice by bKash (step
 * 5b, SS-5b.15: the claim a platform admin checks by hand). An invoice not paid in time (step 5c,
 * SS-5c.11): the day read-only starts under it, then the `unpaid` state, paid here to lift it.
 */
export default function BillingPage() {
  const describe = useErrorMessage();
  const q = useBilling();
  return (
    <PageGate page="billing">
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(q.error)}</AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-5">
          <Standing view={q.data} />
          <PlanCard view={q.data} />
          {/* A key of its version: a reload after any change starts the form from the new state. */}
          {canChoose(q.data) && <BillingForm key={q.data.version} view={q.data} />}
          <Invoices view={q.data} />
          {showsPay(q.data) && <BillingPay view={q.data} />}
        </div>
      )}
    </PageGate>
  );
}

/** Where the institute stands: its state, when billing starts, the next invoice. */
function Standing({ view }: { view: BillingView }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const day = (d: string) => dayText(d, locale);
  const planName =
    view.plan?.package && locale === 'bn' ? view.plan.package.nameBn : (view.plan?.name ?? '');
  // A platform-made institute never gets here: PageGate hides /billing as the sidebar does.
  const unpaid = unpaidStanding(view);
  const text = unpaid
    ? t(unpaid.key, { date: day(unpaid.date) })
    : view.state === 'trial'
      ? view.trialEndsOn && view.trialEndsOn >= view.today
        ? t('state_trial', {
            date: day(view.trialEndsOn),
            start: day(addDays(view.trialEndsOn, 1)),
          })
        : view.trialEndsOn
          ? t('state_trialEnded')
          : t('state_trialNoEnd')
      : view.state === 'active'
        ? t('state_active', { name: planName })
        : t(`state_${view.state}`);
  const warn = view.state === 'lapsed' || view.state === 'waiting' || view.state === 'unpaid';
  return (
    <div
      className={cn(
        'flex gap-3 rounded-xl border px-4 py-3',
        warn ? 'border-warning/40 bg-warning-soft' : 'border-primary/30 bg-primary-soft',
      )}
      role="status"
      data-testid="billing-standing"
      data-state={view.state}
    >
      <InfoIcon
        aria-hidden
        className={cn('mt-0.5 size-5 shrink-0', warn ? 'text-warning' : 'text-primary-ink')}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{text}</span>
        {view.state === 'active' && view.billingStartsOn && view.billingStartsOn > view.today && (
          <span className="text-muted-foreground text-sm">
            {t('billingStarts', { date: day(view.billingStartsOn) })}
          </span>
        )}
        {view.nextInvoiceOn && (
          <span className="text-muted-foreground text-sm">
            {t('nextInvoice', { date: day(view.nextInvoiceOn) })}
          </span>
        )}
        {view.selfServe &&
          (view.state === 'trial' || view.state === 'lapsed' || view.state === 'active') &&
          view.offer !== null &&
          !view.offer.onSale && (
            <span className="text-muted-foreground text-sm">{t('notOnSale')}</span>
          )}
      </div>
    </div>
  );
}

/** The institute's plan as it is now: its name, how it is priced, monthly or yearly. */
function PlanCard({ view }: { view: BillingView }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const plan = view.plan;
  if (!plan) return null;
  const name = plan.package
    ? locale === 'bn'
      ? plan.package.nameBn
      : plan.package.nameEn
    : plan.name;
  return (
    <SectionCard id="billing-plan" title={t('planTitle')}>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-muted-foreground">{t('planName')}</dt>
        <dd className="font-medium">{name}</dd>
        <dt className="text-muted-foreground">{t('planPricing')}</dt>
        <dd>
          {t(`pricing_${plan.pricing}`)} · {t(`cycle_${plan.cycle}`)}
        </dd>
      </dl>
    </SectionCard>
  );
}

function Invoices({ view }: { view: BillingView }) {
  const t = useTranslations('billing');
  if (!view.selfServe && view.invoices.length === 0) return null;
  return (
    <SectionCard id="billing-invoices-card" title={t('invoicesTitle')}>
      <BillingInvoices invoices={view.invoices} today={view.today} />
      {/* Until Jantrik's bKash number is set, no claim (SS-5b.1): the owner contacts Jantrik. */}
      {view.selfServe &&
        view.bkashNumber === null &&
        view.invoices.some((i) => i.status === 'ISSUED') && (
          <p
            className="text-muted-foreground flex items-start gap-2 text-sm"
            data-testid="billing-bkash-not-open"
          >
            <ReceiptTextIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {t('bkashNotOpen')}
          </p>
        )}
    </SectionCard>
  );
}
