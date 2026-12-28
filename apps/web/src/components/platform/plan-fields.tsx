'use client';

import {
  PLAN_PRICING_VALUES,
  PRICED_MODULES,
  type PlatformPackage,
  type PlatformSettings,
  type PlatformSubscriptionPackage,
} from '@jantrik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ListRestartIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, SelectField, TextField } from '@/components/form-kit';
import { ModuleNeedsWarning } from '@/components/plan/module-needs-warning';
import { usePlatformError } from '@/components/platform/institute-kit';
import {
  PackageModulesOffWarning,
  PackageSummary,
  packageName,
} from '@/components/platform/package-kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import {
  choosePackage,
  hiddenPricePaths,
  modulesInPackage,
  packageChoices,
  packageShown,
  paisaToTaka,
  pricesAs,
  pricingOfPath,
  withListPackage,
  type PlanForm,
} from '@/lib/platform/plan-form';
import { platformApi } from '@/lib/platform/platform-api';

/**
 * The plan's fields: name, pricing (per module, flat, or a package), cycle and discount, days to
 * pay.
 */
export function PlanFields({
  form,
  onChange,
  err,
  modules,
  current = null,
}: {
  form: PlanForm;
  onChange: (form: PlanForm) => void;
  /** The message when `path` (e.g. `plan.dueDays`) is not right, else null. */
  err: (path: string, message: string) => string | null;
  /**
   * The institute's modules that are on: a module without its required one warns here. Left out
   * where the page already warns next to its own module choice (the new-institute form), so the
   * warning shows once.
   */
  modules?: readonly string[];
  /** The institute's package as copied (self-serve step 2c); null: none (a new institute too). */
  current?: PlatformSubscriptionPackage | null;
}) {
  const t = useTranslations('platformInstitutes');
  const tModules = useTranslations('platformInstitutes.modules');
  const tPackages = useTranslations('platformPackages');
  const locale = useLocale() as Locale;
  const onPackage = form.pricing === 'PACKAGE';
  // The list on /platform/packages (SS-2c.3): read while the package pricing is chosen.
  const packages = useQuery({
    queryKey: ['platform-packages'],
    queryFn: () => platformApi<PlatformPackage[]>('/platform/packages'),
    enabled: onPackage,
  });
  const shown = packageShown(form, packages.data, current);
  // CORE among them: never billed beside a package, so its price is not "outside" it.
  const inPackage = modulesInPackage(form, shown);
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const set = <K extends keyof PlanForm>(key: K, value: PlanForm[K]) =>
    onChange({ ...form, [key]: value });
  // The list on /platform/settings (SS-2b.1): copied into the form, saved only with the plan.
  const fillFromList = async () => {
    setLoading(true);
    try {
      const list = await queryClient.fetchQuery({
        queryKey: ['platform-settings'],
        queryFn: () => platformApi<PlatformSettings>('/platform/settings'),
      });
      const byModule = new Map(list.modulePrices.map((p) => [p.module, p.unitPaisa]));
      onChange({
        ...form,
        modulePrices: pricesAs((m) => paisaToTaka(byModule.get(m) ?? 0)),
        minimum: paisaToTaka(list.monthlyMinimumPaisa),
      });
      toast.success(t('listPricesUsed'));
    } catch (e) {
      toast.error(explain(e));
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <TextField
        id="plan-name"
        label={t('planName')}
        value={form.planName}
        onChange={(v) => set('planName', v)}
        required
        error={err('plan.planName', t('errorRequired'))}
      />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{t('pricing')}</legend>
        <div className="flex flex-wrap gap-2">
          {PLAN_PRICING_VALUES.map((p) => (
            <ChoiceChip
              key={p}
              type="radio"
              name="pricing"
              checked={form.pricing === p}
              onChange={() => set('pricing', p)}
            >
              {t(`pricing_${p}`)}
            </ChoiceChip>
          ))}
        </div>
        {/* A price of the other pricing is kept and sent: one not right is said here. */}
        {(() => {
          const wrong = hiddenPricePaths(form).find((path) => err(path, '') !== null);
          return (
            wrong && (
              <p
                className="text-destructive text-sm"
                role="alert"
                data-testid="other-pricing-error"
              >
                {t('errorOtherPricing', { pricing: t(`pricing_${pricingOfPath(wrong)}`) })}
              </p>
            )
          );
        })()}
      </fieldset>
      {onPackage && (
        <fieldset className="flex flex-col gap-3" data-testid="plan-package">
          <legend className="text-sm font-medium">{tPackages('package')}</legend>
          {packages.isPending ? (
            <Skeleton className="h-10" />
          ) : packages.isError ? (
            <p className="text-destructive text-sm" role="alert">
              {explain(packages.error)}
            </p>
          ) : (
            <>
              <SelectField
                id="plan-package"
                label={tPackages('choosePackage')}
                hint={tPackages('choosePackageHint')}
                value={form.packageId ?? ''}
                onChange={(id) => onChange(choosePackage(form, id || null, packages.data, current))}
                placeholder={tPackages('noPackageChosen')}
                error={err('plan.packageId', tPackages('errorChoosePackage'))}
                options={packageChoices(packages.data, current).map((c) => ({
                  value: c.id,
                  label: c.current
                    ? tPackages('currentChoice', { name: packageName(c, locale) })
                    : packageName(c, locale),
                }))}
              />
              {packages.data.every((p) => !p.onSale) && !current && (
                <p className="text-muted-foreground text-sm" data-testid="no-packages-on-sale">
                  {tPackages('noneOnSale')}
                </p>
              )}
              {form.packageId !== null &&
                form.packageId === current?.id &&
                form.packageListUpdatedAt === null &&
                packages.data.some((p) => p.id === current.id) && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-muted-foreground max-w-prose text-sm">
                      {tPackages('copyKeptHint')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        onChange(withListPackage(form, packages.data));
                        toast.success(tPackages('listPackageUsed'));
                      }}
                      data-testid="use-list-package"
                    >
                      <ListRestartIcon aria-hidden />
                      {tPackages('useListPackage')}
                    </Button>
                  </div>
                )}
              {shown && <PackageSummary pkg={shown} locale={locale} testId="plan-package-shown" />}
              {/* Setting a package switches no module (SS-2c.5). */}
              {shown && modules && (
                <PackageModulesOffWarning included={shown.modules} enabled={modules} />
              )}
            </>
          )}
        </fieldset>
      )}
      {form.pricing !== 'FLAT' ? (
        <>
          <fieldset className="flex flex-col gap-3" data-testid="plan-module-prices">
            <legend className="text-sm font-medium">
              {onPackage ? tPackages('modulesOutside') : t('modulePrices')}
            </legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-muted-foreground max-w-prose text-sm">
                {onPackage ? tPackages('modulesOutsideHint') : t('modulePricesHint')}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void fillFromList()}
                disabled={loading}
                data-testid="use-list-prices"
              >
                <ListRestartIcon aria-hidden />
                {t('useListPrices')}
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {PRICED_MODULES.map((m) => (
                <MoneyField
                  key={m}
                  id={`price-${m}`}
                  label={tModules(m)}
                  hint={inPackage.has(m) ? tPackages('inPackage') : undefined}
                  value={form.modulePrices[m]}
                  onChange={(v) => set('modulePrices', { ...form.modulePrices, [m]: v })}
                  error={err(`plan.modulePrices.${m}`, t('errorMoney'))}
                />
              ))}
            </div>
          </fieldset>
          {!onPackage && (
            <MoneyField
              id="price-minimum"
              label={t('minimum')}
              hint={t('minimumHint')}
              value={form.minimum}
              onChange={(v) => set('minimum', v)}
              error={err('plan.minimumPaisa', t('errorMoney'))}
            />
          )}
        </>
      ) : (
        <MoneyField
          id="price-flat"
          label={t('priceFlat')}
          value={form.flat}
          onChange={(v) => set('flat', v)}
          error={err('plan.flatPaisa', t('errorMoney'))}
        />
      )}
      {/* A module on without the module it needs is not billed (the owner, 28 Dec 2026); one
          inside the package is paid for by the package, and only does not work. */}
      {modules && (
        <ModuleNeedsWarning enabled={modules} inPackage={inPackage} name={(m) => tModules(m)} />
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{t('cycle')}</legend>
        <div className="flex flex-wrap gap-2">
          {(['MONTHLY', 'YEARLY'] as const).map((c) => (
            <ChoiceChip
              key={c}
              type="radio"
              name="cycle"
              checked={form.cycle === c}
              onChange={() => set('cycle', c)}
            >
              {t(`cycle_${c}`)}
            </ChoiceChip>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        {form.cycle === 'YEARLY' && (
          <TextField
            id="yearly-discount"
            label={t('yearlyDiscount')}
            hint={t('yearlyDiscountHint')}
            value={form.yearlyDiscountPercent}
            onChange={(v) => set('yearlyDiscountPercent', v)}
            inputMode="numeric"
            error={err('plan.yearlyDiscountPercent', t('errorPercent'))}
          />
        )}
        <TextField
          id="due-days"
          label={t('dueDays')}
          hint={t('dueDaysHint')}
          value={form.dueDays}
          onChange={(v) => set('dueDays', v)}
          inputMode="numeric"
          error={err('plan.dueDays', t('errorDueDays'))}
        />
      </div>
    </>
  );
}

/** A taka amount (up to 2 decimals). */
export function MoneyField({
  id,
  label,
  hint,
  value,
  onChange,
  error,
  testId,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  testId?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <TakaInput
        id={id}
        value={value}
        onChange={onChange}
        invalid={error !== null}
        describedBy={[error ? `${id}-error` : hint ? `${id}-hint` : null]}
        testId={testId}
      />
    </Field>
  );
}

/** The input of a taka amount, with ৳ in front; labelled by its caller. */
export function TakaInput({
  id,
  value,
  onChange,
  invalid,
  describedBy = [],
  label,
  testId,
  placeholder = '0',
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  describedBy?: (string | null)[];
  /** An accessible name when there is no <label for={id}>. */
  label?: string;
  testId?: string;
  /** '' where an empty field is not ৳0 (a package's band prices must be typed). */
  placeholder?: string;
}) {
  const described = describedBy.filter(Boolean).join(' ');
  return (
    <div className="relative">
      <span
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
      >
        ৳
      </span>
      <Input
        id={id}
        className="pl-7"
        inputMode="decimal"
        dir="ltr"
        placeholder={placeholder || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={described || undefined}
        data-testid={testId}
      />
    </div>
  );
}
