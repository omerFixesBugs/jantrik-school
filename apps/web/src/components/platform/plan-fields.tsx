'use client';

import { PRICED_MODULES, type PlatformSettings } from '@jantrik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ListRestartIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, TextField } from '@/components/form-kit';
import { ModuleNeedsWarning } from '@/components/plan/module-needs-warning';
import { usePlatformError } from '@/components/platform/institute-kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { hiddenPricePaths, paisaToTaka, pricesAs, type PlanForm } from '@/lib/platform/plan-form';
import { platformApi } from '@/lib/platform/platform-api';

/** The plan's fields: name, pricing (per module or flat), cycle and discount, days to pay. */
export function PlanFields({
  form,
  onChange,
  err,
  modules,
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
}) {
  const t = useTranslations('platformInstitutes');
  const tModules = useTranslations('platformInstitutes.modules');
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
          {(['PER_STUDENT', 'FLAT'] as const).map((p) => (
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
        {hiddenPricePaths(form).some((path) => err(path, '') !== null) && (
          <p className="text-destructive text-sm" role="alert" data-testid="other-pricing-error">
            {t('errorOtherPricing', {
              pricing: t(form.pricing === 'FLAT' ? 'pricing_PER_STUDENT' : 'pricing_FLAT'),
            })}
          </p>
        )}
      </fieldset>
      {form.pricing === 'PER_STUDENT' ? (
        <>
          <fieldset className="flex flex-col gap-3" data-testid="plan-module-prices">
            <legend className="text-sm font-medium">{t('modulePrices')}</legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-muted-foreground max-w-prose text-sm">{t('modulePricesHint')}</p>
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
                  value={form.modulePrices[m]}
                  onChange={(v) => set('modulePrices', { ...form.modulePrices, [m]: v })}
                  error={err(`plan.modulePrices.${m}`, t('errorMoney'))}
                />
              ))}
            </div>
          </fieldset>
          <MoneyField
            id="price-minimum"
            label={t('minimum')}
            hint={t('minimumHint')}
            value={form.minimum}
            onChange={(v) => set('minimum', v)}
            error={err('plan.minimumPaisa', t('errorMoney'))}
          />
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
      {/* A module on without the module it needs is not billed (the owner, 28 Dec 2026). */}
      {modules && <ModuleNeedsWarning enabled={modules} name={(m) => tModules(m)} />}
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
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  describedBy?: (string | null)[];
  /** An accessible name when there is no <label for={id}>. */
  label?: string;
  testId?: string;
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
        placeholder="0"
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
