'use client';

import {
  ABSENT_RULES,
  ASSESSMENT_AGGREGATIONS,
  ASSESSMENT_KINDS,
  ASSESSMENT_NAME_MAX,
  DEFAULT_FEED_POINTS,
  assessmentSource,
  defaultAbsentRule,
  formatCount,
  isFeed,
  type AbsentRule,
  type AssessmentAggregation,
  type AssessmentKind,
  type AssessmentSchemeContent,
  type AssessmentSchemeProblem,
  type LessonMark,
} from '@jantrik/shared';
import { Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { NativeSelect, localDigits, parseWhole } from '@/components/fees/setup/kit';
import { TextField } from '@/components/form-kit';
import { useMarkWords } from '@/components/lesson-eval/text';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useName } from './kit';

// An assessment scheme as a form (flexible assessment FA1c): the office's scheme editor
// (assessment-tab.tsx) and a teacher's numbers for their section (FA3b-1, override-card.tsx).

export interface ComponentForm {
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
  /** A feed's points table (FA4), typed: mark → points; null for any other part. */
  points: Record<string, string> | null;
}
export interface TermForm {
  key: string;
  nameBn: string;
  nameEn: string;
  weight: string;
  components: ComponentForm[];
}

export const isExam = (kind: AssessmentKind) => assessmentSource(kind) === 'EXAM';
export const isFeedKind = (kind: AssessmentKind) => isFeed(assessmentSource(kind));
/** A typed number, or NaN (the check names it) when it is not a whole number. */
const whole = (text: string) => parseWhole(text) ?? Number.NaN;

export function toContent(terms: TermForm[]): AssessmentSchemeContent {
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
        ...(c.points
          ? { points: Object.fromEntries(Object.entries(c.points).map(([m, v]) => [m, whole(v)])) }
          : {}),
      })),
    })),
  };
}

export function fromContent(content: AssessmentSchemeContent, locale: string): TermForm[] {
  const n = (v: number | null) => (v === null ? '' : localDigits(String(v), locale));
  return content.terms.map((term) => ({
    key: term.key,
    nameBn: term.nameBn,
    nameEn: term.nameEn,
    weight: n(term.weight),
    components: term.components.map((c) => {
      const source = assessmentSource(c.kind);
      if (!isFeed(source)) {
        return {
          ...c,
          fullMarks: n(c.fullMarks),
          instances: n(c.instances),
          bestN: n(c.bestN),
          weight: n(c.weight),
          points: null,
        };
      }
      // A feed (FA4): its fixed rules, and its table in the marks' order (the database keeps JSON
      // keys in its own order); a part saved before FA4 gets the default table, so it can save.
      const defaults: Readonly<Record<string, number>> = DEFAULT_FEED_POINTS[source];
      return {
        ...c,
        fullMarks: n(c.fullMarks),
        instances: n(1),
        aggregation: 'AVERAGE' as const,
        bestN: '',
        weight: n(c.weight),
        absentRule: c.absentRule === 'MAKE_UP' ? ('EXCLUDED' as const) : c.absentRule,
        points: Object.fromEntries(
          Object.keys(defaults).map((m) => [m, n(c.points?.[m] ?? defaults[m]!)]),
        ),
      };
    }),
  }));
}

/** A key no term or component of the scheme has yet ("term-3", "c-7"). */
export function freshKey(terms: TermForm[], prefix: string): string {
  const used = new Set(terms.flatMap((term) => [term.key, ...term.components.map((c) => c.key)]));
  let i = 1;
  while (used.has(`${prefix}-${i}`)) i += 1;
  return `${prefix}-${i}`;
}

/**
 * One part of a term. `numbersOnly` (a teacher's override, FA3b-1): the names, the type and the
 * absent rule are the office's and show as text; no removing.
 */
export function ComponentFields({
  id,
  n,
  value: c,
  onChange,
  onRemove,
  numbersOnly = false,
}: {
  id: string;
  n: number;
  value: ComponentForm;
  onChange: (next: ComponentForm) => void;
  onRemove?: () => void;
  numbersOnly?: boolean;
}) {
  const t = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const name = useName();
  const exam = isExam(c.kind);
  const feed = isFeedKind(c.kind);
  const { word } = useMarkWords();
  // The lesson marks as this institute names them; the Hifz register's words otherwise.
  const markName = (m: string) =>
    c.kind === 'LESSON_EVAL' ? word(m as LessonMark) : t(`feedMark.${m}`);
  const title = c.nameBn || c.nameEn ? name(c) : t('componentN', { n: formatCount(n, locale) });
  const set = (patch: Partial<ComponentForm>) => onChange({ ...c, ...patch });
  const setKind = (kind: AssessmentKind) => {
    const source = assessmentSource(kind);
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
            points: null,
          }
        : isFeed(source)
          ? {
              kind,
              // A feed (FA4): one planned instance, averaged; the days decide, by the points table.
              fullMarks: localDigits('3', locale),
              instances: localDigits('1', locale),
              aggregation: 'AVERAGE',
              bestN: '',
              absentRule: 'EXCLUDED',
              points: Object.fromEntries(
                Object.entries(DEFAULT_FEED_POINTS[source]).map(([m, v]) => [
                  m,
                  localDigits(String(v), locale),
                ]),
              ),
            }
          : {
              kind,
              absentRule: defaultAbsentRule(kind),
              aggregation: exam || feed ? 'AVERAGE' : c.aggregation,
              points: null,
            },
    );
  };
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
        {onRemove && !numbersOnly && (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onRemove}
            aria-label={t('removeComponent', { name: title })}
          >
            <Trash2Icon aria-hidden />
          </Button>
        )}
      </div>
      <div className="grid gap-x-4 gap-y-3 md:grid-cols-3">
        {!numbersOnly && (
          <TextField
            id={`${id}-bn`}
            label={t('nameBn')}
            value={c.nameBn}
            maxLength={ASSESSMENT_NAME_MAX}
            onChange={(nameBn) => set({ nameBn })}
            required
          />
        )}
        {!numbersOnly && (
          <TextField
            id={`${id}-en`}
            label={t('nameEn')}
            value={c.nameEn}
            maxLength={ASSESSMENT_NAME_MAX}
            onChange={(nameEn) => set({ nameEn })}
            required
          />
        )}
        {select(
          'kind',
          t('kindLabel'),
          c.kind,
          ASSESSMENT_KINDS.map((k) => ({
            value: k,
            label: t(`kind.${k}`),
          })),
          (v) => setKind(v as AssessmentKind),
          numbersOnly,
        )}
        <TextField
          id={`${id}-weight`}
          label={t('weight')}
          hint={t('weightHint')}
          inputMode="numeric"
          value={c.weight}
          onChange={(weight) => set({ weight })}
        />
        {/* An exam counts its subject total, and a feed its days: no full marks or instances. */}
        {!exam && !feed && (
          <TextField
            id={`${id}-full`}
            label={t('fullMarks')}
            inputMode="numeric"
            value={c.fullMarks}
            onChange={(fullMarks) => set({ fullMarks })}
          />
        )}
        {!exam && !feed && (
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
          exam || feed,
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
        {/* The Hifz register has no absence (a missed day is no lesson): no rule to choose. */}
        {c.kind !== 'HIFZ' &&
          select(
            'absent',
            t('absentLabel'),
            c.absentRule,
            // A daily lesson has no make-up (FA4).
            ABSENT_RULES.filter((r) => !feed || r !== 'MAKE_UP').map((r) => ({
              value: r,
              label: t(`absent.${r}`),
            })),
            (v) => set({ absentRule: v as AbsentRule }),
            exam || numbersOnly,
          )}
      </div>
      {feed && c.points && (
        <div className="flex flex-col gap-2" data-testid="assessment-feed-points">
          <span className="font-medium">{t('feedPoints')}</span>
          {numbersOnly ? (
            // A teacher's copy keeps the scheme's table.
            <p className="text-muted-foreground">
              {Object.entries(c.points)
                .map(([m, v]) => `${markName(m)} ${v}`)
                .join(' · ')}
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
              {Object.entries(c.points).map(([m, v]) => (
                <TextField
                  key={m}
                  id={`${id}-points-${m}`}
                  label={markName(m)}
                  inputMode="numeric"
                  value={v}
                  onChange={(next) => set({ points: { ...c.points, [m]: next } })}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {exam && <p className="text-muted-foreground text-sm">{t('examHint')}</p>}
      {feed && (
        <p className="text-muted-foreground text-sm">
          {t(c.kind === 'HIFZ' ? 'hifzHint' : 'feedHint')}
        </p>
      )}
    </fieldset>
  );
}

/** What stops a save, in words, naming the term or component. */
export function ProblemList({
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
