'use client';

import {
  addMonths,
  formatDate,
  formatMonth,
  type IsoDate,
  type PlatformInstituteDetail,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { DateInput } from '@/components/date-input';
import { Field, SelectField } from '@/components/form-kit';
import { fieldErrorsOf, useInstituteAction } from '@/components/platform/institute-kit';
import { PlanFields } from '@/components/platform/plan-fields';
import { FormDialog } from '@/components/setup/setup-kit';
import type { Locale } from '@/i18n/config';
import { usePlatformToday } from '@/lib/platform/hooks';
import { newPlanForm, planFormOf, planFromForm, type PlanForm } from '@/lib/platform/plan-form';
import { platformApi } from '@/lib/platform/platform-api';

/**
 * The institute page's "Set plan" / "Edit plan" dialog: the plan (pricing, prices, the package),
 * the trial's end and the first billed month. Its own file so the page loads it only when opened
 * (next/dynamic; the page's first-load budget, perf/budget.json).
 */
export function InstitutePlanDialog({
  d,
  modules,
  onClose,
}: {
  d: PlatformInstituteDetail;
  /** The modules switched on (CORE among them). */
  modules: string[];
  onClose: () => void;
}) {
  const today = usePlatformToday();
  const t = useTranslations('platformInstitutes');
  const locale = useLocale() as Locale;
  const s = d.subscription;
  const [plan, setPlan] = useState<PlanForm>(() => (s?.planName ? planFormOf(s) : newPlanForm()));
  const [trialEndsOn, setTrialEndsOn] = useState<string>(s?.trialEndsOn ?? '');
  const [billingStartsOn, setBillingStartsOn] = useState<string>(s?.billingStartsOn ?? '');
  const [problems, setProblems] = useState<Set<string>>(new Set());
  const thisMonth = today.slice(0, 7);
  const months = Array.from({ length: 19 }, (_, i) => `${addMonths(thisMonth, i - 12)}-01`);
  // A self-serve subscriber's start may be any day (its first invoice by days, SS-5a.6): kept as
  // it is, shown as its date; a platform-made institute's is always the 1st of a month.
  if (billingStartsOn && !months.includes(billingStartsOn)) months.unshift(billingStartsOn);
  const save = useInstituteAction(
    d.id,
    (body: Record<string, unknown>) =>
      platformApi<PlatformInstituteDetail>(`/platform/institutes/${d.id}/plan`, {
        method: 'PUT',
        json: body,
      }),
    t('planSaved'),
    onClose,
  );
  const err = (path: string, message: string) => (problems.has(path) ? message : null);
  const submit = () => {
    const invalid = new Set<string>();
    const built = planFromForm(plan, invalid);
    setProblems(invalid);
    if (invalid.size > 0) return;
    save.mutate(
      {
        ...built,
        trialEndsOn: (trialEndsOn || null) as IsoDate | null,
        billingStartsOn: (billingStartsOn || null) as IsoDate | null,
      },
      {
        // The body is flat (`modulePrices.CORE`); the fields are named `plan.modulePrices.CORE`.
        onError: (e) =>
          setProblems(
            new Set(
              [...fieldErrorsOf(e)].map((path) =>
                path.startsWith('plan.') ? path : `plan.${path}`,
              ),
            ),
          ),
      },
    );
  };
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('editPlanTitle', { name: d.name })}
      description={t('editPlanHint')}
      submitLabel={t('savePlan')}
      pending={save.isPending}
      onSubmit={submit}
      testId="plan-dialog"
    >
      <PlanFields
        form={plan}
        onChange={setPlan}
        err={err}
        modules={modules}
        current={s?.package ?? null}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="plan-trial-ends" label={t('trialEndsOn')}>
          <DateInput id="plan-trial-ends" value={trialEndsOn} onValueChange={setTrialEndsOn} />
        </Field>
        <SelectField
          id="plan-billing-start"
          label={t('billingStartsOn')}
          hint={t('billingStartsHint')}
          value={billingStartsOn}
          onChange={setBillingStartsOn}
          placeholder={t('notBilledYet')}
          options={months.map((m) => ({
            value: m,
            label: m.endsWith('-01')
              ? formatMonth(m.slice(0, 7), locale)
              : formatDate(new Date(`${m}T12:00:00Z`), locale, 'medium'),
          }))}
        />
      </div>
    </FormDialog>
  );
}
