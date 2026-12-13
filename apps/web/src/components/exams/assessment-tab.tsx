'use client';

import {
  ABSENT_RULES,
  ASSESSMENT_AGGREGATIONS,
  ASSESSMENT_KINDS,
  ASSESSMENT_LIMITS,
  ASSESSMENT_NAME_MAX,
  ASSESSMENT_PRESETS,
  assessmentSchemeProblems,
  assessmentSource,
  assessmentSpecOf,
  defaultAbsentRule,
  formatCount,
  isPlainText,
  presetContent,
  type AbsentRule,
  type AssessmentAggregation,
  type AssessmentAssignmentsResponse,
  type AssessmentKind,
  type AssessmentSchemeContent,
  type AssessmentSchemeProblem,
  type AssessmentSchemesResponse,
  type AssessmentSchemeView,
  type ExamSetupSubjects,
  type SetupAcademicYear,
  type SetupClassLevel,
} from '@jantrik/shared';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  CopyIcon,
  ListChecksIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState, NativeSelect, localDigits, parseWhole } from '@/components/fees/setup/kit';
import { SectionCard, TextField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel, useMeContext } from '@/lib/hooks';
import { useExamMutation, useExamQuery } from '@/lib/exams/api';
import { ExamDialog, LoadError, useName } from './kit';

// Flexible assessment FA1 (docs/plans/flexible-assessment.md): an institute's schemes (copied from
// a preset, then edited) and which class (its default) or subject (its own) uses which in a year.
// The results do not use them yet (FA3); a class with none keeps today's result.

/** The tab: schemes, then who uses which. */
export function AssessmentTab() {
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SchemesCard />
      <AssignmentsCard />
    </div>
  );
}

// ─────────────────────────── Schemes ───────────────────────────

/** "Class tests 20 · Annual exam 80", or with terms "Half-yearly 40% · Annual 60%". */
function useSummary() {
  const name = useName();
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  return (content: AssessmentSchemeContent) =>
    content.terms.length === 1
      ? content.terms[0]!.components.map((c) => `${name(c)} ${formatCount(c.weight, locale)}`).join(
          ' · ',
        )
      : content.terms
          .map((term) =>
            t('termShare', { term: name(term), weight: formatCount(term.weight, locale) }),
          )
          .join(' · ');
}

function SchemesCard() {
  const t = useTranslations('exams.setup.assessment');
  const name = useName();
  const summary = useSummary();
  const { client } = useAuth();
  const schemes = useExamQuery<AssessmentSchemesResponse>('/assessment/schemes');
  const [copying, setCopying] = useState(false);
  const [editing, setEditing] = useState<AssessmentSchemeView | null>(null);
  const [deleting, setDeleting] = useState<AssessmentSchemeView | null>(null);
  const retire = useExamMutation(
    (s: AssessmentSchemeView) =>
      client.api(`/assessment/schemes/${s.id}`, {
        method: 'PATCH',
        json: { version: s.version, retired: !s.retired },
      }),
    { success: t('saved') },
  );
  const remove = useExamMutation(
    (id: string) => client.api(`/assessment/schemes/${id}`, { method: 'DELETE' }),
    { success: t('deleted'), onSuccess: () => setDeleting(null) },
  );
  const list = schemes.data?.schemes ?? [];
  // A row acts on the version it shows: wait while a write's answer is being fetched.
  const busy = schemes.isFetching || retire.isPending;
  return (
    <SectionCard
      id="assessment-schemes"
      title={t('schemesTitle')}
      hint={t('schemesHint')}
      actions={
        <Button onClick={() => setCopying(true)} data-testid="assessment-copy-preset">
          <CopyIcon aria-hidden />
          {t('copyPreset')}
        </Button>
      }
    >
      {schemes.isLoading ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : schemes.error ? (
        <LoadError error={schemes.error} onRetry={() => void schemes.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState icon={ListChecksIcon} title={t('noSchemes')} text={t('noSchemesHint')} />
      ) : (
        <ul className="divide-y">
          {list.map((s) => (
            <li
              key={s.id}
              className="flex flex-wrap items-center gap-3 py-2.5"
              data-testid="assessment-scheme"
            >
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {name(s)}
                  {s.retired && <Pill tone="warning">{t('retired')}</Pill>}
                  {s.assignmentCount > 0 && (
                    <Pill tone="info">{t('usedBy', { count: s.assignmentCount })}</Pill>
                  )}
                </span>
                <span className="text-muted-foreground block text-sm break-words">
                  {summary(s.content)}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setEditing(s)}
                aria-label={t('editScheme', { name: name(s) })}
              >
                <PencilIcon aria-hidden />
                {t('edit')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => retire.mutate(s)}
                aria-label={t(s.retired ? 'restoreScheme' : 'retireScheme', { name: name(s) })}
              >
                {s.retired ? <ArchiveRestoreIcon aria-hidden /> : <ArchiveIcon aria-hidden />}
                {t(s.retired ? 'restore' : 'retire')}
              </Button>
              {s.assignmentCount === 0 && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  onClick={() => setDeleting(s)}
                  aria-label={t('deleteSchemeLabel', { name: name(s) })}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {copying && (
        <PresetDialog
          onClose={() => setCopying(false)}
          onCopied={(s) => {
            setCopying(false);
            setEditing(s);
          }}
        />
      )}
      {editing && (
        <SchemeEditor key={editing.id} scheme={editing} onClose={() => setEditing(null)} />
      )}
      {deleting && (
        <ExamDialog
          onClose={() => setDeleting(null)}
          title={t('deleteScheme', { name: name(deleting) })}
          description={t('deleteSchemeBody')}
          submitLabel={t('delete')}
          pending={remove.isPending}
          onSubmit={() => remove.mutate(deleting.id)}
          destructive
        />
      )}
    </SectionCard>
  );
}

/** Copies a preset into the institute's own scheme, then opens it for editing. */
function PresetDialog({
  onClose,
  onCopied,
}: {
  onClose: () => void;
  onCopied: (s: AssessmentSchemeView) => void;
}) {
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const summary = useSummary();
  const { client } = useAuth();
  const [presetKey, setPresetKey] = useState(ASSESSMENT_PRESETS[0]!.key);
  const copy = useExamMutation(
    () =>
      client.api<AssessmentSchemeView>('/assessment/schemes', {
        method: 'POST',
        json: { presetKey },
      }),
    { success: t('copied'), onSuccess: onCopied },
  );
  return (
    <ExamDialog
      onClose={onClose}
      title={t('copyPreset')}
      description={t('copyPresetHint')}
      submitLabel={t('copy')}
      pending={copy.isPending}
      onSubmit={() => copy.mutate(undefined)}
      testId="assessment-preset-dialog"
      wide
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="sr-only">{t('presets')}</legend>
        {ASSESSMENT_PRESETS.map((p) => (
          <label
            key={p.key}
            className="has-checked:border-primary has-checked:bg-primary-soft/40 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3"
          >
            <input
              type="radio"
              name="assessment-preset"
              value={p.key}
              checked={presetKey === p.key}
              onChange={() => setPresetKey(p.key)}
              className="mt-1 size-4"
            />
            <span className="min-w-0">
              <span className="block font-medium">{p.name[locale === 'bn' ? 'bn' : 'en']}</span>
              <span className="text-muted-foreground block text-sm break-words">
                {summary(presetContent(p))}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
    </ExamDialog>
  );
}

// ─────────────────────────── The editor ───────────────────────────

interface ComponentForm {
  key: string;
  nameBn: string;
  nameEn: string;
  kind: AssessmentKind;
  fullMarks: string;
  instances: string;
  aggregation: AssessmentAggregation;
  bestN: string;
  weight: string;
  absentRule: AbsentRule;
}
interface TermForm {
  key: string;
  nameBn: string;
  nameEn: string;
  weight: string;
  components: ComponentForm[];
}

const isExam = (kind: AssessmentKind) => assessmentSource(kind) === 'EXAM';
/** A typed number, or NaN (the check names it) when it is not a whole number. */
const whole = (text: string) => parseWhole(text) ?? Number.NaN;

function toContent(terms: TermForm[]): AssessmentSchemeContent {
  return {
    terms: terms.map((term) => ({
      key: term.key,
      nameBn: term.nameBn.trim(),
      nameEn: term.nameEn.trim(),
      weight: whole(term.weight),
      components: term.components.map((c) => ({
        key: c.key,
        nameBn: c.nameBn.trim(),
        nameEn: c.nameEn.trim(),
        kind: c.kind,
        fullMarks: whole(c.fullMarks),
        instances: whole(c.instances),
        aggregation: c.aggregation,
        bestN: c.aggregation === 'BEST_N' ? whole(c.bestN) : null,
        weight: whole(c.weight),
        absentRule: c.absentRule,
      })),
    })),
  };
}

function fromContent(content: AssessmentSchemeContent, locale: string): TermForm[] {
  const n = (v: number | null) => (v === null ? '' : localDigits(String(v), locale));
  return content.terms.map((term) => ({
    key: term.key,
    nameBn: term.nameBn,
    nameEn: term.nameEn,
    weight: n(term.weight),
    components: term.components.map((c) => ({
      ...c,
      fullMarks: n(c.fullMarks),
      instances: n(c.instances),
      bestN: n(c.bestN),
      weight: n(c.weight),
    })),
  }));
}

/** A key no term or component of the scheme has yet ("term-3", "c-7"). */
function freshKey(terms: TermForm[], prefix: string): string {
  const used = new Set(terms.flatMap((term) => [term.key, ...term.components.map((c) => c.key)]));
  let i = 1;
  while (used.has(`${prefix}-${i}`)) i += 1;
  return `${prefix}-${i}`;
}

function SchemeEditor({ scheme, onClose }: { scheme: AssessmentSchemeView; onClose: () => void }) {
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [names, setNames] = useState({ nameBn: scheme.nameBn, nameEn: scheme.nameEn });
  const [terms, setTerms] = useState(() => fromContent(scheme.content, locale));
  const content = toContent(terms);
  const problems = assessmentSchemeProblems(assessmentSpecOf(content));
  const name = useName();
  // As the server: every name in both languages, printable (no control or bidi characters).
  const good = (v: string) => v.trim() !== '' && isPlainText(v, false);
  const missingName = ![
    names.nameBn,
    names.nameEn,
    ...terms.flatMap((term) => [
      term.nameBn,
      term.nameEn,
      ...term.components.flatMap((c) => [c.nameBn, c.nameEn]),
    ]),
  ].every(good);
  const save = useExamMutation(
    () =>
      client.api(`/assessment/schemes/${scheme.id}`, {
        method: 'PATCH',
        json: {
          version: scheme.version,
          nameBn: names.nameBn.trim(),
          nameEn: names.nameEn.trim(),
          content,
        },
      }),
    // Closing goes with this save only (a later editor stays open).
    { success: t('saved') },
  );

  const setTerm = (i: number, patch: Partial<TermForm>) =>
    setTerms((all) => all.map((term, j) => (j === i ? { ...term, ...patch } : term)));
  const setComponent = (i: number, k: number, next: ComponentForm) =>
    setTerm(i, { components: terms[i]!.components.map((c, j) => (j === k ? next : c)) });
  const addComponent = (i: number) =>
    setTerm(i, {
      components: [
        ...terms[i]!.components,
        {
          key: freshKey(terms, 'c'),
          nameBn: '',
          nameEn: '',
          kind: 'CLASS_TEST',
          fullMarks: localDigits('20', locale),
          instances: localDigits('1', locale),
          aggregation: 'AVERAGE',
          bestN: '',
          weight: localDigits('10', locale),
          absentRule: defaultAbsentRule('CLASS_TEST'),
        },
      ],
    });
  // Shown once every term has a share typed (a blank one is a problem listed below).
  const termTotal = content.terms.every((term) => Number.isInteger(term.weight))
    ? content.terms.reduce((n, term) => n + term.weight, 0)
    : null;

  return (
    <ExamDialog
      onClose={onClose}
      title={t('editScheme', { name: name(names) })}
      description={t('editorHint')}
      submitLabel={t('save')}
      pending={save.isPending || problems.length > 0 || missingName}
      onSubmit={() => save.mutate(undefined, { onSuccess: onClose })}
      testId="assessment-editor"
      submitTestId="assessment-editor-save"
      wide
    >
      <div className="grid gap-x-4 gap-y-3 md:grid-cols-2">
        <TextField
          id="assessment-name-bn"
          label={t('nameBn')}
          value={names.nameBn}
          maxLength={ASSESSMENT_NAME_MAX}
          onChange={(nameBn) => setNames((n) => ({ ...n, nameBn }))}
          required
        />
        <TextField
          id="assessment-name-en"
          label={t('nameEn')}
          value={names.nameEn}
          maxLength={ASSESSMENT_NAME_MAX}
          onChange={(nameEn) => setNames((n) => ({ ...n, nameEn }))}
          required
        />
      </div>
      {terms.map((term, i) => (
        <fieldset key={term.key} className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
          <legend className="px-1 font-semibold">
            {t('termN', { n: formatCount(i + 1, locale) })}
          </legend>
          <div className="grid gap-x-4 gap-y-3 md:grid-cols-3">
            <TextField
              id={`assessment-term-${i}-bn`}
              label={t('nameBn')}
              value={term.nameBn}
              maxLength={ASSESSMENT_NAME_MAX}
              onChange={(nameBn) => setTerm(i, { nameBn })}
              required
            />
            <TextField
              id={`assessment-term-${i}-en`}
              label={t('nameEn')}
              value={term.nameEn}
              maxLength={ASSESSMENT_NAME_MAX}
              onChange={(nameEn) => setTerm(i, { nameEn })}
              required
            />
            <TextField
              id={`assessment-term-${i}-weight`}
              label={t('termWeight')}
              inputMode="numeric"
              value={term.weight}
              onChange={(weight) => setTerm(i, { weight })}
            />
          </div>
          {term.components.map((c, k) => (
            <ComponentFields
              key={c.key}
              id={`assessment-${i}-${k}`}
              n={k + 1}
              value={c}
              onChange={(next) => setComponent(i, k, next)}
              onRemove={() => setTerm(i, { components: term.components.filter((_, j) => j !== k) })}
            />
          ))}
          <div className="flex flex-wrap gap-2">
            {term.components.length < ASSESSMENT_LIMITS.componentsPerTerm && (
              <Button variant="outline" size="sm" onClick={() => addComponent(i)}>
                <PlusIcon aria-hidden />
                {t('addComponent')}
              </Button>
            )}
            {terms.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setTerms((all) => all.filter((_, j) => j !== i))}
              >
                <XIcon aria-hidden />
                {t('removeTerm', { n: formatCount(i + 1, locale) })}
              </Button>
            )}
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {terms.length < ASSESSMENT_LIMITS.terms && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setTerms((all) => [
                ...all,
                {
                  key: freshKey(all, 'term'),
                  nameBn: '',
                  nameEn: '',
                  weight: '',
                  components: [],
                },
              ])
            }
          >
            <PlusIcon aria-hidden />
            {t('addTerm')}
          </Button>
        )}
        {terms.length > 1 && termTotal !== null && (
          <span className="text-muted-foreground text-sm">
            {t('termTotal', { total: formatCount(termTotal, locale) })}
          </span>
        )}
      </div>
      <ProblemList problems={problems} missingName={missingName} content={content} />
    </ExamDialog>
  );
}

function ComponentFields({
  id,
  n,
  value: c,
  onChange,
  onRemove,
}: {
  id: string;
  n: number;
  value: ComponentForm;
  onChange: (next: ComponentForm) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const name = useName();
  const exam = isExam(c.kind);
  const title = c.nameBn || c.nameEn ? name(c) : t('componentN', { n: formatCount(n, locale) });
  const set = (patch: Partial<ComponentForm>) => onChange({ ...c, ...patch });
  const setKind = (kind: AssessmentKind) =>
    set(
      isExam(kind)
        ? {
            kind,
            // Not shown for an exam (its subject total counts); kept valid, as in the presets.
            fullMarks: localDigits('100', locale),
            instances: localDigits('1', locale),
            aggregation: 'LATEST',
            bestN: '',
            absentRule: 'ZERO',
          }
        : {
            kind,
            absentRule: defaultAbsentRule(kind),
            aggregation: exam ? 'AVERAGE' : c.aggregation,
          },
    );
  const select = (
    key: string,
    label: string,
    value: string,
    options: { value: string; label: string }[],
    onPick: (v: string) => void,
    disabled = false,
  ) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      {disabled ? (
        // Fixed for an exam: shown as text, not a control.
        <>
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground py-2">
            {options.find((o) => o.value === value)?.label}
          </span>
        </>
      ) : (
        <>
          <label htmlFor={`${id}-${key}`} className="font-medium">
            {label}
          </label>
          <NativeSelect id={`${id}-${key}`} value={value} onChange={onPick} options={options} />
        </>
      )}
    </div>
  );
  return (
    <fieldset
      className="bg-muted/40 flex min-w-0 flex-col gap-3 rounded-lg p-3"
      data-testid="assessment-component"
    >
      <legend className="sr-only">{title}</legend>
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium" aria-hidden>
          {title}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onRemove}
          aria-label={t('removeComponent', { name: title })}
        >
          <Trash2Icon aria-hidden />
        </Button>
      </div>
      <div className="grid gap-x-4 gap-y-3 md:grid-cols-3">
        <TextField
          id={`${id}-bn`}
          label={t('nameBn')}
          value={c.nameBn}
          maxLength={ASSESSMENT_NAME_MAX}
          onChange={(nameBn) => set({ nameBn })}
          required
        />
        <TextField
          id={`${id}-en`}
          label={t('nameEn')}
          value={c.nameEn}
          maxLength={ASSESSMENT_NAME_MAX}
          onChange={(nameEn) => set({ nameEn })}
          required
        />
        {select(
          'kind',
          t('kindLabel'),
          c.kind,
          ASSESSMENT_KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) })),
          (v) => setKind(v as AssessmentKind),
        )}
        <TextField
          id={`${id}-weight`}
          label={t('weight')}
          hint={t('weightHint')}
          inputMode="numeric"
          value={c.weight}
          onChange={(weight) => set({ weight })}
        />
        {/* An exam counts its subject total, so it has no full marks or instances to set. */}
        {!exam && (
          <TextField
            id={`${id}-full`}
            label={t('fullMarks')}
            inputMode="numeric"
            value={c.fullMarks}
            onChange={(fullMarks) => set({ fullMarks })}
          />
        )}
        {!exam && (
          <TextField
            id={`${id}-instances`}
            label={t('instances')}
            hint={t('instancesHint')}
            inputMode="numeric"
            value={c.instances}
            onChange={(instances) => set({ instances })}
          />
        )}
        {select(
          'aggregation',
          t('aggregationLabel'),
          c.aggregation,
          ASSESSMENT_AGGREGATIONS.map((a) => ({ value: a, label: t(`aggregation.${a}`) })),
          (v) =>
            set({
              aggregation: v as AssessmentAggregation,
              bestN: v === 'BEST_N' ? c.bestN || c.instances : '',
            }),
          exam,
        )}
        {c.aggregation === 'BEST_N' && (
          <TextField
            id={`${id}-best`}
            label={t('bestN')}
            inputMode="numeric"
            value={c.bestN}
            onChange={(bestN) => set({ bestN })}
          />
        )}
        {select(
          'absent',
          t('absentLabel'),
          c.absentRule,
          ABSENT_RULES.map((r) => ({ value: r, label: t(`absent.${r}`) })),
          (v) => set({ absentRule: v as AbsentRule }),
          exam,
        )}
      </div>
      {exam && <p className="text-muted-foreground text-sm">{t('examHint')}</p>}
    </fieldset>
  );
}

/** What stops a save, in words, naming the term or component. */
function ProblemList({
  problems,
  missingName,
  content,
}: {
  problems: AssessmentSchemeProblem[];
  missingName: boolean;
  content: AssessmentSchemeContent;
}) {
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const name = useName();
  if (problems.length === 0 && !missingName) return null;
  const where = (p: AssessmentSchemeProblem) => {
    const term = p.term === undefined ? undefined : content.terms[p.term];
    const c = p.component === undefined ? undefined : term?.components[p.component];
    if (c) {
      return c.nameBn || c.nameEn
        ? name(c)
        : t('componentN', { n: formatCount(p.component! + 1, locale) });
    }
    if (term) {
      return term.nameBn || term.nameEn
        ? name(term)
        : t('termN', { n: formatCount(p.term! + 1, locale) });
    }
    return '';
  };
  const lines = [
    ...(missingName ? [t('problem.NAMES')] : []),
    ...problems.map((p) => t(`problem.${p.code}`, { where: where(p) })),
  ];
  return (
    <div
      className="border-warning/40 bg-warning-soft rounded-lg border p-3 text-sm"
      aria-live="polite"
      data-testid="assessment-problems"
    >
      <p className="font-medium">{t('problemsTitle')}</p>
      <ul className="mt-1 list-disc ps-5">
        {[...new Set(lines)].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

// ─────────────────────────── Who uses which ───────────────────────────

function AssignmentsCard() {
  const t = useTranslations('exams.setup.assessment');
  const { data: context } = useMeContext();
  const years = useExamQuery<SetupAcademicYear[]>('/setup/academic-years');
  const levels = useExamQuery<SetupClassLevel[]>('/setup/class-levels');
  const schemes = useExamQuery<AssessmentSchemesResponse>('/assessment/schemes');
  const [picked, setPicked] = useState<string | null>(null);
  const yearId =
    picked ??
    context?.academicYear?.id ??
    years.data?.find((y) => y.isCurrent)?.id ??
    years.data?.[0]?.id ??
    null;
  const assignments = useExamQuery<AssessmentAssignmentsResponse>(
    yearId ? `/assessment/assignments?academicYearId=${yearId}` : null,
  );
  const error = years.error ?? levels.error ?? schemes.error ?? assignments.error;
  const loading = years.isLoading || levels.isLoading || schemes.isLoading;
  // A deactivated class still shows while it has a scheme this year, so it can be removed.
  const active = (levels.data ?? []).filter(
    (l) => l.isActive || assignments.data?.assignments.some((a) => a.classLevelId === l.id),
  );
  return (
    <SectionCard id="assessment-assignments" title={t('assignTitle')} hint={t('assignHint')}>
      {loading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : error ? (
        <LoadError
          error={error}
          onRetry={() =>
            void Promise.all([
              years.refetch(),
              levels.refetch(),
              schemes.refetch(),
              assignments.refetch(),
            ])
          }
        />
      ) : !yearId || active.length === 0 ? (
        <p className="text-muted-foreground">{t('noClasses')}</p>
      ) : (
        <>
          <div className="flex max-w-sm flex-col gap-1.5">
            <label htmlFor="assessment-year" className="font-medium">
              {t('year')}
            </label>
            <NativeSelect
              id="assessment-year"
              value={yearId}
              onChange={setPicked}
              options={(years.data ?? []).map((y) => ({ value: y.id, label: y.name }))}
            />
          </div>
          {/* The year picker stays while another year's list loads (focus is kept). */}
          {assignments.isLoading ? (
            <Skeleton className="h-40 rounded-xl" />
          ) : (
            <ul className="divide-y">
              {active.map((level) => (
                <ClassRow
                  key={level.id}
                  level={level}
                  yearId={yearId}
                  schemes={schemes.data?.schemes ?? []}
                  assignments={assignments.data?.assignments ?? []}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </SectionCard>
  );
}

/** A scheme picker's choices: the active schemes, and the one in use even when retired. */
function useSchemeOptions(schemes: AssessmentSchemeView[]) {
  const t = useTranslations('exams.setup.assessment');
  const name = useName();
  return (current: string | undefined, none: string) => [
    { value: '', label: none },
    ...schemes
      .filter((s) => !s.retired || s.id === current)
      .map((s) => ({
        value: s.id,
        label: s.retired ? `${name(s)} (${t('retired')})` : name(s),
      })),
  ];
}

/**
 * Sets a class's or a subject's scheme. The PUT answers with the year's assignments, which go
 * straight into the list, and a picker shows what was picked while it saves.
 */
function useAssign(yearId: string) {
  const t = useTranslations('exams.setup.assessment');
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const mutation = useExamMutation(
    (input: { classLevelId: string; subjectId: string | null; schemeId: string | null }) =>
      client.api<AssessmentAssignmentsResponse>('/assessment/assignments', {
        method: 'PUT',
        json: { academicYearId: yearId, ...input },
      }),
    {
      success: t('saved'),
      onSuccess: (out) =>
        queryClient.setQueryData(
          ['exams', session?.tenant?.id, `/assessment/assignments?academicYearId=${yearId}`],
          out,
        ),
    },
  );
  return {
    pick: (input: { classLevelId: string; subjectId: string | null; schemeId: string | null }) => {
      if (!mutation.isPending) mutation.mutate(input);
    },
    /** The picker's value: the one being saved, else what is stored. */
    shown: (subjectId: string | null, stored: string | undefined) =>
      mutation.isPending && mutation.variables?.subjectId === subjectId
        ? (mutation.variables.schemeId ?? '')
        : (stored ?? ''),
  };
}

function ClassRow({
  level,
  yearId,
  schemes,
  assignments,
}: {
  level: SetupClassLevel;
  yearId: string;
  schemes: AssessmentSchemeView[];
  assignments: AssessmentAssignmentsResponse['assignments'];
}) {
  const t = useTranslations('exams.setup.assessment');
  const label = useLabel();
  const name = useName();
  const options = useSchemeOptions(schemes);
  const assign = useAssign(yearId);
  const [open, setOpen] = useState(false);
  const current = assignments.find((a) => a.classLevelId === level.id && a.subjectId === null);
  const own = assignments.filter((a) => a.classLevelId === level.id && a.subjectId !== null);
  const id = `assessment-class-${level.id}`;
  return (
    <li className="flex flex-col gap-2 py-3" data-testid="assessment-class">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1.5">
          <label htmlFor={id} className="font-medium">
            {name(level)}
          </label>
          <NativeSelect
            id={id}
            value={assign.shown(null, current?.schemeId)}
            onChange={(v) =>
              assign.pick({ classLevelId: level.id, subjectId: null, schemeId: v || null })
            }
            options={options(current?.schemeId, t('noScheme'))}
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={`${id}-subjects`}
          onClick={() => setOpen((o) => !o)}
        >
          <ChevronDownIcon aria-hidden className={open ? 'rotate-180' : undefined} />
          {t('subjectsOwn', {
            subjects: label('subject', t('subjects')),
            count: own.length,
          })}
        </Button>
      </div>
      {open && (
        <SubjectRows
          id={`${id}-subjects`}
          level={level}
          yearId={yearId}
          schemes={schemes}
          own={own}
        />
      )}
    </li>
  );
}

function SubjectRows({
  id,
  level,
  yearId,
  schemes,
  own,
}: {
  id: string;
  level: SetupClassLevel;
  yearId: string;
  schemes: AssessmentSchemeView[];
  own: AssessmentAssignmentsResponse['assignments'];
}) {
  const t = useTranslations('exams.setup.assessment');
  const name = useName();
  const options = useSchemeOptions(schemes);
  const assign = useAssign(yearId);
  const subjects = useExamQuery<ExamSetupSubjects>(
    `/exams/setup/subjects?classLevelId=${level.id}`,
  );
  if (subjects.isLoading) return <Skeleton className="h-24 rounded-lg" />;
  if (subjects.error)
    return <LoadError error={subjects.error} onRetry={() => void subjects.refetch()} />;
  // An inactive subject still shows while it has a scheme of its own, so it can be removed.
  const list = (subjects.data?.subjects ?? []).filter(
    (s) => s.isActive || own.some((a) => a.subjectId === s.id),
  );
  return (
    <div id={id} className="grid gap-x-4 gap-y-3 ps-3 sm:grid-cols-2 xl:grid-cols-3">
      {list.length === 0 && <p className="text-muted-foreground">{t('noSubjects')}</p>}
      {list.map((s) => {
        const mine = own.find((a) => a.subjectId === s.id);
        return (
          <div key={s.id} className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={`${id}-${s.id}`} className="font-medium break-words">
              {name(s)}
            </label>
            <NativeSelect
              id={`${id}-${s.id}`}
              value={assign.shown(s.id, mine?.schemeId)}
              onChange={(v) =>
                assign.pick({ classLevelId: level.id, subjectId: s.id, schemeId: v || null })
              }
              options={options(mine?.schemeId, t('classDefault'))}
            />
          </div>
        );
      })}
    </div>
  );
}
