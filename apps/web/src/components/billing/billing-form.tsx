'use client';

import {
  formatCount,
  formatTaka,
  LOCKABLE_MODULES,
  type BillingView,
  type LockableModule,
} from '@jantrik/shared';
import { CheckCircle2Icon, PackageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { BillingNotices } from '@/components/billing/billing-notices';
import { BillingTotal } from '@/components/billing/billing-total';
import { dayText } from '@/components/billing/billing-invoices';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useSubscribe } from '@/lib/billing';
import {
  bandRanges,
  billingStartFor,
  choiceEstimate,
  choicePrices,
  choiceProblem,
  chosenPackage,
  firstInvoiceEstimate,
  initialChoice,
  modulesOnOffer,
  modulesRemoved,
  monthEnd,
  packageOptions,
  removalNotices,
  subscriptionBody,
  type BillingChoice,
  type BillingPackageOption,
} from '@/lib/billing-choice';
import { useErrorMessage } from '@/lib/hooks';
import { useModuleName } from '@/lib/plan';
import { cn } from '@/lib/utils';

// The owner's choice on /billing (self-serve step 5a, SS-5a.12): loaded only where it shows (the
// page's first load stays small). A package on sale (or the institute's own), or build your own;
// the modules beside it; the month's total as the invoice works it out; a confirm that says when
// billing starts. Charging by days (SS-5a.14, the owner's decisions of 29 Dec 2026): what adds to
// the plan is charged by days on the next invoice, and switching off what this month's invoice
// paid for gives no refund (BillingNotices). The database decides the rest.

const CARD =
  'flex cursor-pointer flex-col gap-1.5 rounded-lg border p-3 text-sm transition-colors has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring';
const INPUT = 'accent-primary size-5 shrink-0 disabled:cursor-not-allowed disabled:opacity-60';

export function BillingForm({ view }: { view: BillingView }) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const moduleName = useModuleName();
  const describe = useErrorMessage();
  const subscribe = useSubscribe();
  const [choice, setChoice] = useState<BillingChoice>(() => initialChoice(view));
  const [confirming, setConfirming] = useState(false);

  const options = packageOptions(view);
  const offerModules = modulesOnOffer(view);
  const pkg = chosenPackage(view, choice);
  const prices = choicePrices(view);
  const estimate = choiceEstimate(view, choice);
  // A lapsed trial (or a trial past its end): its first invoice, by days, is issued at once.
  const firstNow = firstInvoiceEstimate(view, choice);
  const problem = choiceProblem(view, choice);
  const removed = modulesRemoved(view, choice);
  const notices = removalNotices(view, choice);
  const nameOf = (p: BillingPackageOption | null) =>
    p ? (locale === 'bn' ? p.nameBn : p.nameEn) : t('buildOwn');
  const changing = view.state === 'active' && view.plan !== null;
  const start = billingStartFor(view);

  const pick = (packageId: string | null) =>
    setChoice((c) => {
      const next = options.find((p) => p.id === packageId);
      // The package's own modules are on with it: they are not ticked beside it.
      return {
        packageId,
        modules: c.modules.filter((m) => !next?.modules.includes(m)),
      };
    });
  const tick = (m: LockableModule, on: boolean) =>
    setChoice((c) => ({
      ...c,
      modules: LOCKABLE_MODULES.filter((x) => (x === m ? on : c.modules.includes(x))),
    }));

  const send = () =>
    subscribe.mutate(subscriptionBody(view, choice), {
      onSuccess: () => toast.success(t('subscribed')),
      onError: (e) =>
        toast.error(
          e instanceof ApiError && e.code === 'BILLING_CHANGED'
            ? t('changed')
            : e instanceof ApiError && e.code === 'BILLING_CLOSED'
              ? t('closedError')
              : e instanceof ApiError && e.code === 'BILLING_BAD_CHOICE'
                ? t('badChoice')
                : describe(e),
        ),
      onSettled: () => setConfirming(false),
    });

  const priceText = (m: LockableModule | 'CORE') => {
    const unit = prices.modulePrices[m] ?? 0;
    return unit > 0 ? t('perStudent', { price: formatTaka(unit, locale) }) : t('free');
  };

  return (
    <SectionCard
      id="billing-choose"
      title={changing ? t('changeTitle') : t('chooseTitle')}
      hint={t('chooseHint')}
    >
      {(options.length > 0 || offerModules) && (
        <fieldset className="grid gap-3 sm:grid-cols-2" data-testid="billing-packages">
          <legend className="sr-only">{t('packagesLegend')}</legend>
          {options.map((p) => (
            <label
              key={p.id}
              className={cn(
                CARD,
                choice.packageId === p.id
                  ? 'border-primary-ink bg-primary-soft'
                  : 'bg-card hover:border-primary/40',
              )}
              data-testid={`billing-package-${p.id}`}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="billing-package"
                  checked={choice.packageId === p.id}
                  onChange={() => pick(p.id)}
                  className={INPUT}
                />
                <PackageIcon aria-hidden className="text-primary-ink size-4 shrink-0" />
                <span className="font-semibold">{nameOf(p)}</span>
                {p.own && <Pill tone="accent">{t('ownPackage')}</Pill>}
              </span>
              <span className="text-muted-foreground">
                {t('packageIncludes', {
                  modules: [t('core'), ...p.modules.map((m) => moduleName(m))].join(', '),
                })}
              </span>
              <ul className="flex flex-col gap-0.5">
                {bandRanges(p.bands).map((b) => {
                  const values = {
                    from: b.from === null ? '' : formatCount(b.from, locale),
                    to: b.to === null ? '' : formatCount(b.to, locale),
                    price: formatTaka(b.pricePaisa, locale),
                  };
                  return (
                    <li key={`${b.from}-${b.to}`}>
                      {b.from === null && b.to === null
                        ? t('bandAny', values)
                        : b.from === null
                          ? t('bandUpTo', values)
                          : b.to === null
                            ? t('bandFrom', values)
                            : t('bandRange', values)}
                    </li>
                  );
                })}
              </ul>
            </label>
          ))}
          {offerModules && (
            <label
              className={cn(
                CARD,
                choice.packageId === null
                  ? 'border-primary-ink bg-primary-soft'
                  : 'bg-card hover:border-primary/40',
              )}
              data-testid="billing-package-own"
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="billing-package"
                  checked={choice.packageId === null}
                  onChange={() => pick(null)}
                  className={INPUT}
                />
                <span className="font-semibold">{t('buildOwn')}</span>
              </span>
              <span className="text-muted-foreground">{t('buildOwnHint')}</span>
            </label>
          )}
        </fieldset>
      )}

      {offerModules && (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-semibold">{t('modulesTitle')}</h4>
          {pkg && <p className="text-muted-foreground text-sm">{t('modulesBeside')}</p>}
          <ul className="flex flex-col divide-y rounded-lg border" data-testid="billing-modules">
            <li className="flex items-center gap-3 px-3 py-2.5 text-sm">
              <input type="checkbox" checked disabled aria-label={t('core')} className={INPUT} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{t('core')}</span>
                <span className="text-muted-foreground">
                  {pkg ? t('inPackage') : priceText('CORE')}
                </span>
              </span>
              <Pill tone="success">
                <CheckCircle2Icon aria-hidden className="size-3.5" />
                {t('alwaysOn')}
              </Pill>
            </li>
            {LOCKABLE_MODULES.map((m) => {
              const included = pkg?.modules.includes(m) ?? false;
              return (
                <li key={m}>
                  <label
                    className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm"
                    data-testid={`billing-module-${m}`}
                  >
                    <input
                      type="checkbox"
                      checked={included || choice.modules.includes(m)}
                      disabled={included}
                      onChange={(e) => tick(m, e.target.checked)}
                      className={INPUT}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{moduleName(m)}</span>
                      <span className="text-muted-foreground">
                        {included ? t('inPackage') : priceText(m)}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <BillingTotal
        estimate={estimate}
        activeStudents={view.activeStudents}
        packageName={pkg ? nameOf(pkg) : null}
        moduleName={moduleName}
      />

      {view.paid && (
        <p className="text-muted-foreground text-sm" data-testid="billing-next-run-note">
          {t('chargedByDays')}
        </p>
      )}
      <BillingNotices notices={notices} moduleName={moduleName} packageName={nameOf} />

      {problem && problem !== 'closed' && (
        <p className="text-muted-foreground text-sm" data-testid="billing-problem">
          {t(`problem_${problem}`)}
        </p>
      )}
      <Button
        className="w-fit"
        disabled={problem !== null || subscribe.isPending}
        onClick={() => setConfirming(true)}
        data-testid="billing-submit"
      >
        {changing ? t('saveChanges') : t('subscribe')}
      </Button>

      <Dialog
        open={confirming}
        onOpenChange={(open) => !subscribe.isPending && setConfirming(open)}
      >
        <DialogContent data-testid="billing-confirm">
          <DialogHeader>
            <DialogTitle>
              {changing
                ? t('confirmChangeTitle', { name: nameOf(pkg) })
                : t('confirmTitle', { name: nameOf(pkg) })}
            </DialogTitle>
            <DialogDescription>
              {t('confirmTotal', { total: formatTaka(estimate.totalPaisa, locale) })}
            </DialogDescription>
          </DialogHeader>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
            {changing ? (
              <li>{t('confirmChangeNow')}</li>
            ) : (
              <>
                <li>{t('confirmStart', { date: dayText(start, locale) })}</li>
                <li>
                  {firstNow
                    ? t('confirmFirstToday', {
                        // The part month by days (the shared estimate), not the month's total.
                        from: dayText(start, locale),
                        to: dayText(monthEnd(start), locale),
                        total: formatTaka(firstNow.totalPaisa, locale),
                      })
                    : t('confirmFirstLater', { date: dayText(start, locale) })}
                </li>
              </>
            )}
            {removed.length > 0 && (
              <li>
                {t('confirmRemoved', { modules: removed.map((m) => moduleName(m)).join(', ') })}
              </li>
            )}
          </ul>
          <BillingNotices
            notices={notices}
            moduleName={moduleName}
            packageName={nameOf}
            testId="billing-confirm-notice"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </Button>
            <Button onClick={send} disabled={subscribe.isPending} data-testid="billing-confirm-ok">
              {t('confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
