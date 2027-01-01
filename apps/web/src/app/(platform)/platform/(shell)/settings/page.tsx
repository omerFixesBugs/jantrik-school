'use client';

import {
  BILLING_MODELS_VALUES,
  SIGNUP_DAILY_CAP_MAX,
  SIGNUP_MODES,
  TRIAL_DAYS_MAX,
  TRIAL_DAYS_MIN,
  TRIAL_SMS_DAILY_CAP_MAX,
  formatBdPhone,
  formatDate,
  formatTime,
  normalizeBdPhone,
  toAsciiDigits,
  type BillingModels as BillingModelsValue,
  type PlatformSettings,
  type PricedModule,
  type SignupMode,
} from '@jantrik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, SectionCard, TextField } from '@/components/form-kit';
import { usePlatformError } from '@/components/platform/institute-kit';
import { MoneyField, TakaInput } from '@/components/platform/taka-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import {
  listPriceChanges,
  listPriceInputs,
  listPricesLoaded,
  paisaToTaka,
  priceOf,
  takaToPaisa,
} from '@/lib/platform/plan-form';
import { platformApi } from '@/lib/platform/platform-api';
import { signupSettingsError, signupSettingsInput } from '@/lib/platform/signup-requests';

/**
 * Platform settings (every change audited): the list price of every module and the monthly
 * minimum (self-serve step 2b: a plan starts from them, a change never touches a plan), what
 * one SMS segment costs Jantrik, a self-serve trial's length and SMS a day (step 4a), sign-up's
 * mode and daily cap (step 6c), and Jantrik's bKash number the owners pay to (step 5b).
 */
export default function PlatformSettingsPage() {
  const t = useTranslations('platformSettings');
  const explain = usePlatformError();
  const q = useQuery({
    queryKey: ['platform-settings'],
    queryFn: () => platformApi<PlatformSettings>('/platform/settings'),
  });
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-prose">{t('hint')}</p>
      </div>
      {q.isPending ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(q.error)}</AlertDescription>
        </Alert>
      ) : (
        <>
          <ModulePrices settings={q.data} />
          <MonthlyMinimum settings={q.data} />
          <BillingModels settings={q.data} />
          <SmsCost settings={q.data} />
          <TrialSettings settings={q.data} />
          <SignupSettings settings={q.data} />
          <BkashNumber settings={q.data} />
        </>
      )}
    </div>
  );
}

/** "Last changed by …, 28 Dec 2026 · 4:05 pm", or "Not changed yet." */
function useChangedLine() {
  const t = useTranslations('platformSettings');
  const locale = useLocale() as Locale;
  return (by: string | null, at: string | null) => {
    if (!by || !at) return t('notChangedYet');
    const d = new Date(at);
    return t('updatedBy', {
      name: by,
      date: `${formatDate(d, locale, 'medium')} · ${formatTime(d, locale)}`,
    });
  };
}

/**
 * Saves a settings change and puts the answer in the page's query; `saved` resets the form's
 * inputs from the answer (another admin's change made meanwhile shows then); `refused` shows a
 * card's own refusals (true: shown), the rest as a toast.
 */
function useSettingsSave<T>(
  path: string,
  body: (value: T) => unknown,
  message: string,
  saved?: (next: PlatformSettings) => void,
  refused?: (e: unknown) => boolean,
) {
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (value: T) =>
      platformApi<PlatformSettings>(path, { method: 'PUT', json: body(value) }),
    onSuccess: (next) => {
      queryClient.setQueryData(['platform-settings'], next);
      saved?.(next);
      toast.success(message);
    },
    onError: (e) => {
      if (!refused?.(e)) toast.error(explain(e));
    },
  });
}

function ModulePrices({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const tModules = useTranslations('platformInstitutes.modules');
  const changedLine = useChangedLine();
  // The inputs and the prices they were loaded with: a save sends only what differs from these,
  // never from the page's latest list (another admin's change would be sent back), and resets
  // both from the answer (review round 1 of #209).
  const [values, setValues] = useState(() => listPriceInputs(settings.modulePrices));
  const [loaded, setLoaded] = useState(() => listPricesLoaded(settings.modulePrices));
  const [invalid, setInvalid] = useState<Set<PricedModule>>(new Set());
  const save = useSettingsSave(
    '/platform/settings/module-prices',
    (prices: Partial<Record<PricedModule, number>>) => ({ prices }),
    t('pricesSaved'),
    (next) => {
      setValues(listPriceInputs(next.modulePrices));
      setLoaded(listPricesLoaded(next.modulePrices));
    },
  );
  return (
    <SectionCard id="settings-module-prices" title={t('pricesTitle')} hint={t('pricesHint')}>
      <form
        className="flex flex-col gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { changed, invalid: bad } = listPriceChanges(loaded, values);
          setInvalid(new Set(bad));
          if (bad.length > 0) return;
          // Only the prices that changed are sent (and audited).
          if (Object.keys(changed).length === 0) toast.info(t('noChanges'));
          else save.mutate(changed);
        }}
      >
        <ul className="flex flex-col divide-y rounded-lg border" data-testid="module-price-list">
          {settings.modulePrices.map((p) => {
            const id = `list-price-${p.module}`;
            const wrong = invalid.has(p.module);
            return (
              <li
                key={p.module}
                className="flex items-start justify-between gap-3 px-3 py-2.5"
                data-testid={`module-price-${p.module}`}
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <label htmlFor={id} className="font-medium">
                    {tModules(p.module)}
                  </label>
                  <span className="text-muted-foreground text-sm">
                    {changedLine(p.updatedBy, p.updatedAt)}
                  </span>
                  {wrong && (
                    <span id={`${id}-error`} className="text-destructive text-sm" role="alert">
                      {t('errorPrice')}
                    </span>
                  )}
                </div>
                <div className="w-32 shrink-0">
                  <TakaInput
                    id={id}
                    value={values[p.module] ?? ''}
                    onChange={(v) => setValues({ ...values, [p.module]: v })}
                    invalid={wrong}
                    describedBy={[wrong ? `${id}-error` : null]}
                  />
                </div>
              </li>
            );
          })}
        </ul>
        <Button
          type="submit"
          className="w-fit"
          disabled={save.isPending}
          data-testid="save-module-prices"
        >
          {t('savePrices')}
        </Button>
      </form>
    </SectionCard>
  );
}

function MonthlyMinimum({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const changedLine = useChangedLine();
  const [value, setValue] = useState(paisaToTaka(settings.monthlyMinimumPaisa));
  const [invalid, setInvalid] = useState(false);
  const save = useSettingsSave(
    '/platform/settings/monthly-minimum',
    (paisa: number) => ({ monthlyMinimumPaisa: paisa }),
    t('minimumSaved'),
    (next) => setValue(paisaToTaka(next.monthlyMinimumPaisa)),
  );
  return (
    <SectionCard id="settings-minimum" title={t('minimumTitle')} hint={t('minimumHint')}>
      <form
        className="flex flex-col gap-3 sm:max-w-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const paisa = priceOf(value);
          setInvalid(paisa === null);
          if (paisa !== null) save.mutate(paisa);
        }}
      >
        <MoneyField
          id="monthly-minimum"
          label={t('minimum')}
          value={value}
          onChange={setValue}
          error={invalid ? t('errorPrice') : null}
          testId="monthly-minimum"
        />
        <Button
          type="submit"
          className="w-fit"
          disabled={save.isPending}
          data-testid="save-minimum"
        >
          {t('save')}
        </Button>
      </form>
      {/* The settings row has one "last changed": the SMS cost's or the minimum's. */}
      <p className="text-muted-foreground text-sm" data-testid="minimum-updated">
        {settings.updatedBy
          ? `${changedLine(settings.updatedBy, settings.updatedAt)} ${t('updatedShared')}`
          : t('notChangedYet')}
      </p>
    </SectionCard>
  );
}

/**
 * Which ways an owner may pay on /billing (self-serve step 2c, SS-2c.7): by modules, by package or
 * both. Audited; nothing reads it until the owner's billing page (step 4b).
 */
function BillingModels({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformPackages');
  const tSettings = useTranslations('platformSettings');
  const [value, setValue] = useState<BillingModelsValue>(settings.billingModels);
  const save = useSettingsSave(
    '/platform/settings/billing-models',
    (billingModels: BillingModelsValue) => ({ billingModels }),
    t('billingModelsSaved'),
    (next) => setValue(next.billingModels),
  );
  return (
    <SectionCard
      id="settings-billing-models"
      title={t('billingModelsTitle')}
      hint={t('billingModelsHint')}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (value === settings.billingModels) toast.info(tSettings('noChanges'));
          else save.mutate(value);
        }}
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t('billingModelsTitle')}</legend>
          <div className="flex flex-wrap gap-2" data-testid="billing-models">
            {BILLING_MODELS_VALUES.map((m) => (
              <ChoiceChip
                key={m}
                type="radio"
                name="billing-models"
                checked={value === m}
                onChange={() => setValue(m)}
              >
                {t(`billingModels_${m}`)}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
        <Button
          type="submit"
          className="w-fit"
          disabled={save.isPending}
          data-testid="save-billing-models"
        >
          {tSettings('save')}
        </Button>
      </form>
    </SectionCard>
  );
}

function SmsCost({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const changedLine = useChangedLine();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(paisaToTaka(settings.smsCostPerSegmentPaisa));
  const [invalid, setInvalid] = useState(false);
  const save = useSettingsSave(
    '/platform/settings',
    (paisa: number) => ({ smsCostPerSegmentPaisa: paisa }),
    t('saved'),
  );
  return (
    <SectionCard id="settings-sms-cost" title={t('smsCostTitle')} hint={t('smsCostHint')}>
      <form
        className="flex flex-col gap-3 sm:max-w-sm"
        onSubmit={(e) => {
          e.preventDefault();
          const paisa = takaToPaisa(value);
          const ok = paisa !== null && paisa <= 10_000;
          setInvalid(!ok);
          if (ok) {
            save.mutate(paisa!, {
              onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['platform-usage'] }),
            });
          }
        }}
      >
        <MoneyField
          id="sms-cost"
          label={t('smsCost')}
          value={value}
          onChange={setValue}
          error={invalid ? t('errorCost') : null}
          testId="sms-cost"
        />
        <Button
          type="submit"
          className="w-fit"
          disabled={save.isPending}
          data-testid="save-sms-cost"
        >
          {t('save')}
        </Button>
      </form>
      <p className="text-muted-foreground text-sm" data-testid="settings-updated">
        {settings.updatedBy
          ? `${changedLine(settings.updatedBy, settings.updatedAt)} ${t('updatedShared')}`
          : t('updatedDefault')}
      </p>
    </SectionCard>
  );
}

/** A whole number from `min` to `max` (Bangla digits too), or null. */
function wholeIn(value: string, min: number, max: number): number | null {
  const v = toAsciiDigits(value.trim());
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

/**
 * A self-serve trial (self-serve step 4a, SS-4a.2): its length and its SMS a day, saved together.
 * Sign-up (step 6) reads them; a trial already running keeps its end date.
 */
function TrialSettings({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const [days, setDays] = useState(String(settings.trialDays));
  const [sms, setSms] = useState(String(settings.trialSmsDailyCap));
  const [invalid, setInvalid] = useState<{ days: boolean; sms: boolean }>({
    days: false,
    sms: false,
  });
  const save = useSettingsSave(
    '/platform/settings/trial',
    (value: { trialDays: number; trialSmsDailyCap: number }) => value,
    t('trialSaved'),
    (next) => {
      setDays(String(next.trialDays));
      setSms(String(next.trialSmsDailyCap));
    },
  );
  return (
    <SectionCard id="settings-trial" title={t('trialTitle')} hint={t('trialHint')}>
      <form
        className="flex flex-col gap-3 sm:max-w-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const trialDays = wholeIn(days, TRIAL_DAYS_MIN, TRIAL_DAYS_MAX);
          const trialSmsDailyCap = wholeIn(sms, 0, TRIAL_SMS_DAILY_CAP_MAX);
          setInvalid({ days: trialDays === null, sms: trialSmsDailyCap === null });
          if (trialDays === null || trialSmsDailyCap === null) return;
          if (trialDays === settings.trialDays && trialSmsDailyCap === settings.trialSmsDailyCap) {
            toast.info(t('noChanges'));
          } else save.mutate({ trialDays, trialSmsDailyCap });
        }}
      >
        <TextField
          id="trial-days"
          label={t('trialDays')}
          hint={t('trialDaysHint')}
          value={days}
          onChange={setDays}
          inputMode="numeric"
          error={invalid.days ? t('errorTrialDays') : null}
          data-testid="trial-days"
        />
        <TextField
          id="trial-sms"
          label={t('trialSms')}
          hint={t('trialSmsHint')}
          value={sms}
          onChange={setSms}
          inputMode="numeric"
          error={invalid.sms ? t('errorTrialSms') : null}
          data-testid="trial-sms"
        />
        <Button type="submit" className="w-fit" disabled={save.isPending} data-testid="save-trial">
          {t('save')}
        </Button>
      </form>
    </SectionCard>
  );
}

/**
 * Sign-up from the website (self-serve step 6c, SS-6c.1, SS-6c.2): open, needs approval, or
 * closed, and how many sign-ups a day go ahead without an admin (more wait for one). Saved
 * together; only "Closed" until the approved Terms are published.
 */
function SignupSettings({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const [mode, setMode] = useState<SignupMode>(settings.signupMode);
  const [cap, setCap] = useState(String(settings.signupDailyCap));
  const [problem, setProblem] = useState<'cap' | 'termsNotPublished' | null>(null);
  const save = useSettingsSave(
    '/platform/settings/signup',
    (value: { signupMode: SignupMode; signupDailyCap: number }) => value,
    t('signupSaved'),
    (next) => {
      setMode(next.signupMode);
      setCap(String(next.signupDailyCap));
    },
    (e) => {
      const known = signupSettingsError(e);
      if (known === 'termsNotPublished') setProblem('termsNotPublished');
      else if (known === 'settings') toast.error(t('errorSignupSettings'));
      return known !== null;
    },
  );
  return (
    <SectionCard id="settings-signup" title={t('signupTitle')} hint={t('signupHint')}>
      <form
        className="flex flex-col gap-3 sm:max-w-md"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const out = signupSettingsInput(mode, cap, settings.signupTermsPublished);
          setProblem('problem' in out ? out.problem : null);
          if ('problem' in out) return;
          if (
            out.signupMode === settings.signupMode &&
            out.signupDailyCap === settings.signupDailyCap
          ) {
            toast.info(t('noChanges'));
          } else save.mutate(out);
        }}
      >
        {!settings.signupTermsPublished && (
          <Alert data-testid="signup-terms-unpublished">
            <AlertDescription>{t('signupTermsUnpublished')}</AlertDescription>
          </Alert>
        )}
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('signupMode')}</legend>
          <div className="flex flex-wrap gap-2" data-testid="signup-mode">
            {SIGNUP_MODES.map((m) => (
              <ChoiceChip
                key={m}
                type="radio"
                name="signup-mode"
                checked={mode === m}
                onChange={() => setMode(m)}
              >
                {t(`signupMode_${m}`)}
              </ChoiceChip>
            ))}
          </div>
          <p className="text-muted-foreground text-sm">{t(`signupModeHint_${mode}`)}</p>
          {problem === 'termsNotPublished' && (
            <p className="text-destructive text-sm" role="alert">
              {t('errorSignupTerms')}
            </p>
          )}
        </fieldset>
        <TextField
          id="signup-cap"
          label={t('signupCap')}
          hint={t('signupCapHint', { max: SIGNUP_DAILY_CAP_MAX })}
          value={cap}
          onChange={setCap}
          inputMode="numeric"
          error={problem === 'cap' ? t('errorSignupCap') : null}
          data-testid="signup-cap"
        />
        <Button type="submit" className="w-fit" disabled={save.isPending} data-testid="save-signup">
          {t('save')}
        </Button>
      </form>
    </SectionCard>
  );
}

/**
 * Jantrik's bKash number (self-serve step 5b, SS-5b.1): the owners pay to it on /billing. Empty
 * until set; while empty, no owner can claim a payment. Clearing it closes new claims; the ones
 * already waiting are still checked on "Payments to check".
 */
function BkashNumber({ settings }: { settings: PlatformSettings }) {
  const t = useTranslations('platformSettings');
  const shown = (n: string | null) => (n ? formatBdPhone(n) : '');
  const [number, setNumber] = useState(shown(settings.bkashNumber));
  const [invalid, setInvalid] = useState(false);
  const save = useSettingsSave(
    '/platform/settings/bkash-number',
    (bkashNumber: string | null) => ({ bkashNumber }),
    t('bkashSaved'),
    (next) => setNumber(shown(next.bkashNumber)),
  );
  return (
    <SectionCard id="settings-bkash" title={t('bkashTitle')} hint={t('bkashHint')}>
      <form
        className="flex flex-col gap-3 sm:max-w-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const typed = number.trim();
          const next = typed === '' ? null : normalizeBdPhone(typed);
          setInvalid(typed !== '' && next === null);
          if (typed !== '' && next === null) return;
          if (next === settings.bkashNumber) toast.info(t('noChanges'));
          else save.mutate(next);
        }}
      >
        <TextField
          id="bkash-number"
          label={t('bkashNumber')}
          hint={settings.bkashNumber ? t('bkashNumberHint') : t('bkashNumberUnset')}
          value={number}
          onChange={setNumber}
          type="tel"
          inputMode="tel"
          dir="ltr"
          error={invalid ? t('errorBkashNumber') : null}
          data-testid="bkash-number"
        />
        <Button type="submit" className="w-fit" disabled={save.isPending} data-testid="save-bkash">
          {t('save')}
        </Button>
      </form>
    </SectionCard>
  );
}
