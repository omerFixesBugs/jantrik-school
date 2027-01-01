'use client';

import {
  formatTaka,
  type LockableModule,
  type SignupOptions,
  type SignupSubmitResponse,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ModulePicker } from '@/components/billing/module-picker';
import { PackageBands } from '@/components/billing/package-bands';
import { ChoiceChip, Field } from '@/components/form-fields';
import { ModuleNeedsWarning } from '@/components/plan/module-needs-warning';
import { StartAlert, useStepProblem, type ShownProblem } from '@/components/signup/start-kit';
import { Turnstile } from '@/components/turnstile';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { Locale } from '@/i18n/config';
import { moduleName } from '@/lib/module-names';
import {
  localProblems,
  nameEnChanged,
  signupProblem,
  slugChanged,
  startEstimate,
  submitBody,
  TERMS_PATH,
  tickModule,
  typePicked,
  type FieldProblem,
  type FieldProblems,
  type StartEnd,
  type StartField,
  type StartValues,
} from '@/lib/signup';
import { submitSignup } from '@/lib/signup-api';

// The sign-up form (/start's third step, self-serve step 6b), loaded only when that step is
// reached: the person's name, the institute's two names, its type, its link name, the modules
// (CORE always on; the type's starting set ticked), roughly how many students, the Terms, the
// honeypot and the robot check (`signup-submit`). Every value lives in the page, so a new code
// after an expiry sends the same form.

/** The fields in the form's order: the first with a problem takes the focus. */
const ORDER: StartField[] = [
  'ownerName',
  'nameBn',
  'nameEn',
  'kind',
  'slug',
  'modules',
  'students',
  'terms',
];

export function StartForm({
  options,
  values,
  onValues,
  token,
  ticket,
  expiresAt,
  onAnswer,
  onExpired,
  onUnfinished,
  onEnd,
}: {
  options: SignupOptions;
  values: StartValues;
  onValues: (update: (v: StartValues) => StartValues) => void;
  token: string;
  ticket: string;
  expiresAt: number;
  onAnswer: (answer: SignupSubmitResponse) => void;
  onExpired: () => void;
  onUnfinished: () => void;
  onEnd: (end: StartEnd) => void;
}) {
  const t = useTranslations('signup');
  const tModules = useTranslations('modules');
  const tNav = useTranslations('nav');
  const locale = useLocale() as Locale;
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<FieldProblems>({});
  const [robot, setRobot] = useState('');
  const [robotKey, setRobotKey] = useState(0);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const { message, show, blocked } = useStepProblem();
  const onRobot = useCallback((value: string) => setRobot(value), []);

  const name = (m: LockableModule) =>
    moduleName(
      m,
      (key) => tModules(key),
      (key) => tNav(key),
    );
  const { prices } = options;
  const priced = prices.onSale && prices.models !== 'PACKAGES';
  const packages = prices.onSale && prices.models !== 'MODULES' ? prices.packages : [];
  const estimate = startEstimate(options, values);
  const priceLine = (m: LockableModule | 'CORE') => {
    const unit = prices.modulePrices[m] ?? 0;
    return unit > 0 ? t('perStudent', { price: formatTaka(unit, locale) }) : t('free');
  };

  const fieldText = (field: StartField, problem: FieldProblem): string => {
    switch (problem) {
      case 'required':
        return field === 'kind'
          ? t('kindRequired')
          : field === 'terms'
            ? t('termsRequired')
            : t('required');
      case 'taken':
        return t('slugTaken');
      case 'unknown':
        return t('kindUnknown');
      case 'changed':
        return t('termsChanged');
      case 'invalid':
        switch (field) {
          case 'ownerName':
            return t('ownerNameInvalid');
          case 'nameBn':
          case 'nameEn':
            return t('instituteNameInvalid');
          case 'slug':
            return t('slugInvalid');
          case 'students':
            return t('studentsInvalid');
          case 'kind':
            return t('kindRequired');
          case 'terms':
            return t('termsRequired');
          case 'modules':
            return t('modulesInvalid');
        }
    }
  };
  const error = (field: StartField) => {
    const problem = errors[field];
    return problem ? fieldText(field, problem) : null;
  };
  const fieldId = (field: StartField) => `${id}-${field}`;
  /** An input's links to its hint or error (the error wins, as Field shows one). */
  const described = (field: StartField, hint: boolean) =>
    errors[field] ? `${fieldId(field)}-error` : hint ? `${fieldId(field)}-hint` : undefined;

  const set = (update: (v: StartValues) => StartValues, ...cleared: StartField[]) => {
    onValues(update);
    if (cleared.some((f) => errors[f])) {
      setErrors((e) => {
        const next = { ...e };
        for (const f of cleared) delete next[f];
        return next;
      });
    }
  };

  const focusFirst = (problems: FieldProblems) => {
    const first = ORDER.find((f) => problems[f]);
    if (!first) return;
    const box = form.current?.querySelector<HTMLElement>(`[data-field="${first}"]`);
    box?.querySelector<HTMLElement>('input, [tabindex="-1"]')?.focus();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const local = localProblems(values, options);
    setErrors(local);
    if (Object.keys(local).length > 0) {
      show(t('fixFields'));
      focusFirst(local);
      return;
    }
    // Past its 30 minutes by this page's clock: prove the phone again (the values are kept).
    if (Date.now() >= expiresAt) return onExpired();
    if (!robot) return show(t('robotNeeded'));
    setBusy(true);
    show(null);
    try {
      const answer = await submitSignup(
        token,
        submitBody(values, {
          ticket,
          robot,
          website,
          locale,
          termsVersion: options.termsVersion,
        }),
      );
      // Busy until the page moves on (a second press could only be refused).
      onAnswer(answer);
    } catch (err) {
      setBusy(false);
      setRobot('');
      setRobotKey((k) => k + 1);
      const p = signupProblem(err);
      switch (p.kind) {
        case 'fields':
          setErrors(p.fields);
          show(t('fixFields'));
          focusFirst(p.fields);
          break;
        case 'expired':
          onExpired();
          break;
        case 'unfinished':
          onUnfinished();
          break;
        case 'end':
          onEnd(p.end);
          break;
        default:
          show(p as ShownProblem);
      }
    }
  };

  const section = (title: string, children: ReactNode, hint?: string) => (
    <fieldset className="flex min-w-0 flex-col gap-4">
      <legend className="mb-1 flex flex-col gap-0.5">
        <span className="text-base font-semibold">{title}</span>
        {hint && <span className="text-muted-foreground text-sm font-normal">{hint}</span>}
      </legend>
      {children}
    </fieldset>
  );

  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-7"
      data-testid="start-form"
    >
      {section(
        t('youTitle'),
        <div data-field="ownerName">
          <Field
            id={fieldId('ownerName')}
            label={t('ownerName')}
            hint={t('ownerNameHint')}
            error={error('ownerName')}
            required
          >
            <Input
              id={fieldId('ownerName')}
              autoComplete="name"
              value={values.ownerName}
              onChange={(e) => set((v) => ({ ...v, ownerName: e.target.value }), 'ownerName')}
              aria-invalid={errors.ownerName ? true : undefined}
              aria-describedby={described('ownerName', true)}
              required
            />
          </Field>
        </div>,
      )}

      {section(
        t('instituteTitle'),
        <>
          <div data-field="nameBn">
            <Field id={fieldId('nameBn')} label={t('nameBn')} error={error('nameBn')} required>
              <Input
                id={fieldId('nameBn')}
                lang="bn"
                autoComplete="organization"
                value={values.nameBn}
                onChange={(e) => set((v) => ({ ...v, nameBn: e.target.value }), 'nameBn')}
                aria-invalid={errors.nameBn ? true : undefined}
                aria-describedby={described('nameBn', false)}
                required
              />
            </Field>
          </div>
          <div data-field="nameEn">
            <Field id={fieldId('nameEn')} label={t('nameEn')} error={error('nameEn')} required>
              <Input
                id={fieldId('nameEn')}
                lang="en"
                dir="ltr"
                autoComplete="off"
                value={values.nameEn}
                onChange={(e) => {
                  const typed = e.target.value;
                  set((v) => nameEnChanged(v, typed), 'nameEn', 'slug');
                }}
                aria-invalid={errors.nameEn ? true : undefined}
                aria-describedby={described('nameEn', false)}
                required
              />
            </Field>
          </div>
          <fieldset
            data-field="kind"
            className="flex min-w-0 flex-col gap-1.5"
            aria-describedby={errors.kind ? `${fieldId('kind')}-error` : `${fieldId('kind')}-hint`}
          >
            <legend className="mb-1.5 text-sm font-medium">
              {t('kind')}
              <span aria-hidden className="text-destructive">
                *
              </span>
            </legend>
            <div className="flex flex-wrap gap-2" data-testid="start-kinds">
              {options.types.map((type) => (
                <ChoiceChip
                  key={type.key}
                  type="radio"
                  name={`${id}-kind`}
                  checked={values.kind === type.key}
                  onChange={() => set((v) => typePicked(v, options, type.key), 'kind', 'modules')}
                >
                  {locale === 'bn' ? type.nameBn : type.nameEn}
                </ChoiceChip>
              ))}
            </div>
            {errors.kind ? (
              <p id={`${fieldId('kind')}-error`} className="text-destructive text-sm" role="alert">
                {error('kind')}
              </p>
            ) : (
              <p id={`${fieldId('kind')}-hint`} className="text-muted-foreground text-sm">
                {t('kindHint')}
              </p>
            )}
          </fieldset>
          <div data-field="slug">
            <Field
              id={fieldId('slug')}
              label={t('slug')}
              hint={t('slugHint')}
              error={error('slug')}
              required
            >
              <Input
                id={fieldId('slug')}
                dir="ltr"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={40}
                value={values.slug}
                onChange={(e) => {
                  const typed = e.target.value;
                  set((v) => slugChanged(v, typed), 'slug');
                }}
                aria-invalid={errors.slug ? true : undefined}
                aria-describedby={described('slug', true)}
                required
              />
            </Field>
          </div>
        </>,
      )}

      {section(
        t('modulesTitle'),
        <div data-field="modules" className="flex flex-col gap-3">
          {errors.modules && (
            <p className="text-destructive text-sm" role="alert" tabIndex={-1}>
              {error('modules')}
            </p>
          )}
          <ModulePicker
            testIdPrefix="start"
            coreName={t('core')}
            alwaysOn={t('alwaysOn')}
            name={name}
            lines={(m) => [tModules(`about.${m}`), ...(priced ? [priceLine(m)] : [])]}
            isOn={(m) => values.modules.includes(m)}
            onTick={(m, on) => set((v) => tickModule(v, m, on), 'modules')}
          />
          <ModuleNeedsWarning enabled={values.modules} name={name} />
          {packages.length > 0 && (
            <div className="flex flex-col gap-2" data-testid="start-packages">
              <h3 className="text-sm font-semibold">{t('packagesTitle')}</h3>
              <p className="text-muted-foreground text-sm">{t('packagesHint')}</p>
              <ul className="grid gap-3 sm:grid-cols-2">
                {packages.map((p) => (
                  <li
                    key={p.id}
                    className="bg-card flex flex-col gap-1.5 rounded-lg border p-3 text-sm"
                  >
                    <span className="font-semibold">{locale === 'bn' ? p.nameBn : p.nameEn}</span>
                    <span className="text-muted-foreground">
                      {t('packageIncludes', {
                        modules: [t('core'), ...p.modules.map((m) => name(m))].join(', '),
                      })}
                    </span>
                    <PackageBands bands={p.bands} locale={locale} text={(k, v) => t(k, v)} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>,
        t('modulesHint'),
      )}

      <div data-field="students">
        <Field
          id={fieldId('students')}
          label={t('students')}
          hint={t('studentsHint')}
          error={error('students')}
        >
          <Input
            id={fieldId('students')}
            inputMode="numeric"
            autoComplete="off"
            className="max-w-40 tabular-nums"
            value={values.students}
            onChange={(e) => set((v) => ({ ...v, students: e.target.value }), 'students')}
            aria-invalid={errors.students ? true : undefined}
            aria-describedby={described('students', true)}
          />
        </Field>
        <p aria-live="polite" className="mt-2 text-sm font-medium" data-testid="start-estimate">
          {estimate !== null && t('estimate', { total: formatTaka(estimate, locale) })}
        </p>
      </div>

      <div data-field="terms" className="flex flex-col gap-1.5">
        <div className="flex items-start gap-3">
          <input
            id={fieldId('terms')}
            type="checkbox"
            checked={values.terms}
            onChange={(e) => {
              const on = e.target.checked;
              set((v) => ({ ...v, terms: on }), 'terms');
            }}
            className="accent-primary mt-0.5 size-5 shrink-0"
            aria-invalid={errors.terms ? true : undefined}
            aria-describedby={errors.terms ? `${fieldId('terms')}-error` : undefined}
            data-testid="start-terms"
          />
          <label htmlFor={fieldId('terms')} className="text-sm">
            {t.rich('terms', {
              terms: (chunks) => (
                <a
                  href={TERMS_PATH}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary-ink font-medium underline underline-offset-4"
                >
                  {chunks}
                  <span className="sr-only"> {t('termsNewTab')}</span>
                </a>
              ),
            })}
          </label>
        </div>
        {errors.terms && (
          <p id={`${fieldId('terms')}-error`} className="text-destructive text-sm" role="alert">
            {error('terms')}
          </p>
        )}
      </div>

      {/* The honeypot: hidden from people, filled by naive bots (6a refuses the form then). */}
      <div aria-hidden className="absolute -left-[9999px] h-0 overflow-hidden">
        <label htmlFor={`${id}-website`}>{t('website')}</label>
        <input
          id={`${id}-website`}
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div className="flex flex-col gap-4">
        <Turnstile
          action="signup-submit"
          onToken={onRobot}
          resetKey={robotKey}
          label={t('robotCheck')}
        />
        <StartAlert message={message} testId="start-form-problem" />
        <Button type="submit" size="lg" disabled={busy || blocked} data-testid="start-submit">
          {busy ? t('submitting') : t('submit')}
        </Button>
      </div>
    </form>
  );
}
