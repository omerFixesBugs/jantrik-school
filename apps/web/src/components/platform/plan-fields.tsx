'use client';

import {
  PRICED_MODULES,
  type PlatformPlanInput,
  type PlatformSettings,
  type PlatformSubscription,
  type PricedModule,
} from '@jantrik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ListRestartIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, Field, TextField } from '@/components/form-kit';
import { paisaToTaka, takaToPaisa, usePlatformError } from '@/components/platform/institute-kit';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { platformApi } from '@/lib/platform/platform-api';

/** The most a price or the minimum may be: ৳10,00,000 (the API's and the database's limit). */
export const MAX_PRICE_PAISA = 100_000_000;

/** A price as typed: '' is ৳0; null when it is not an amount from ৳0 to ৳10,00,000. */
export function priceOf(raw: string): number | null {
  if (raw.trim() === '') return 0;
  const paisa = takaToPaisa(raw);
  return paisa !== null && paisa <= MAX_PRICE_PAISA ? paisa : null;
}

/** A plan as typed (taka amounts and numbers as text). */
export interface PlanForm {
  planName: string;
  pricing: 'PER_STUDENT' | 'FLAT';
  /** Per active student a month, for every module (CORE first): self-serve step 2b. */
  modulePrices: Record<PricedModule, string>;
  minimum: string;
  flat: string;
  cycle: 'MONTHLY' | 'YEARLY';
  yearlyDiscountPercent: string;
  dueDays: string;
}

const pricesAs = (price: (m: PricedModule) => string) =>
  Object.fromEntries(PRICED_MODULES.map((m) => [m, price(m)])) as Record<PricedModule, string>;

export const newPlanForm = (): PlanForm => ({
  planName: 'Standard',
  pricing: 'PER_STUDENT',
  modulePrices: pricesAs(() => ''),
  minimum: '',
  flat: '',
  cycle: 'MONTHLY',
  yearlyDiscountPercent: '0',
  dueDays: '10',
});

export const planFormOf = (s: PlatformSubscription): PlanForm => ({
  planName: s.planName ?? 'Standard',
  pricing: s.pricing,
  modulePrices: pricesAs((m) => paisaToTaka(s.modulePrices[m] ?? 0)),
  minimum: paisaToTaka(s.minimumPaisa),
  flat: paisaToTaka(s.flatPaisa),
  cycle: s.cycle,
  yearlyDiscountPercent: String(s.yearlyDiscountPercent),
  dueDays: String(s.dueDays),
});

/**
 * The plan to send; adds the paths of fields that are not right (`plan.<field>`, the API's paths
 * too, e.g. `plan.modulePrices.CORE`) to `invalid`. A flat plan has no module prices and no
 * minimum: they are sent as 0, as before step 2b.
 */
export function planFromForm(form: PlanForm, invalid: Set<string>): PlatformPlanInput {
  if (!form.planName.trim()) invalid.add('plan.planName');
  const price = (raw: string, path: string) => {
    const paisa = priceOf(raw);
    if (paisa === null) invalid.add(path);
    return paisa ?? 0;
  };
  const prices =
    form.pricing === 'FLAT'
      ? { flatPaisa: price(form.flat, 'plan.flatPaisa') }
      : {
          modulePrices: Object.fromEntries(
            PRICED_MODULES.map((m) => [m, price(form.modulePrices[m], `plan.modulePrices.${m}`)]),
          ) as Record<PricedModule, number>,
          minimumPaisa: price(form.minimum, 'plan.minimumPaisa'),
        };
  const discount = Number(form.yearlyDiscountPercent);
  if (!Number.isInteger(discount) || discount < 0 || discount > 100) {
    invalid.add('plan.yearlyDiscountPercent');
  }
  const due = Number(form.dueDays);
  if (!Number.isInteger(due) || due < 1 || due > 90) invalid.add('plan.dueDays');
  return {
    planName: form.planName.trim(),
    pricing: form.pricing,
    ...prices,
    cycle: form.cycle,
    yearlyDiscountPercent: form.cycle === 'YEARLY' ? discount : 0,
    dueDays: due,
  };
}

/** The plan's fields: name, pricing (per module or flat), cycle and discount, days to pay. */
export function PlanFields({
  form,
  onChange,
  err,
}: {
  form: PlanForm;
  onChange: (form: PlanForm) => void;
  /** The message when `path` (e.g. `plan.dueDays`) is not right, else null. */
  err: (path: string, message: string) => string | null;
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
