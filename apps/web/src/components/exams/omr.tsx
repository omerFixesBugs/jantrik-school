'use client';

import {
  OMR_BLANK,
  OMR_LIMITS,
  OMR_MULTI,
  OMR_OPTION_LABELS,
  OMR_SET_CODES,
  formatCount,
  formatMarks,
  formatOmrLine,
  omrAnswerLabel,
  omrOverwrite,
  omrSetLabel,
  omrStamps,
  parseOmrLine,
  scoreOmr,
  toAsciiDigits,
  toCsv,
  type OmrConfirmInput,
  type OmrConfirmResult,
  type OmrCsvPreview,
  type OmrKeyInUse,
  type OmrKeyUse,
  type OmrKeyView,
  type OmrPartView,
  type OmrPreviewRow,
  type OmrRescoreInput,
  type OmrRescoreResult,
  type OmrResultsView,
  type OmrSetCode,
  type OmrSubjectView,
  type SaveOmrKeyInput,
} from '@jantrik/shared';
import { useMutation } from '@tanstack/react-query';
import { ChevronLeftIcon, DownloadIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ChangeEvent } from 'react';
import { toast } from 'sonner';
import { Field, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamError, useExamMutation, useExamQuery } from '@/lib/exams/api';
import { useLabel } from '@/lib/hooks';
import { randomId } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import { ExamDialog, LoadError, SheetStatusPill, useName } from './kit';

// OMR sheets (exam tools part 3a, docs/exams.md → OMR sheets), /exams/<id>/omr?subject=: an exam
// subject's answer keys per MCQ part and set (typed, or filled from its locked question paper),
// its results typed per student or imported from a CSV (previewed, nothing saved until confirmed)
// into the MCQ part of the marks sheet, and the sheets' print. The API decides who sees what
// (`can`); a teacher without key access only prints.

type Tab = 'keys' | 'results' | 'print';

/** The OMR API's refusals that its screens word themselves (before the exam-wide words). */
function useOmrErrors() {
  const t = useTranslations('exams.omr');
  const locale = useLocale() as Locale;
  return {
    STALE: t('keys.stale'),
    KEY_CHANGED: t('results.keyChanged'),
    SHEET_SUBMITTED: t('results.sheetSubmitted'),
    SHEET_LOCKED: t('results.sheetLocked'),
    WRONG_ANSWER_COUNT: t('results.wrongCount'),
    UNKNOWN_STUDENT: t('results.unknownStudent'),
    NO_MCQ_PART: t('noMcq'),
    OMR_KEY_NOT_YOURS: t('keys.noAccess'),
    ARCHIVED: t('keys.archived'),
    MARKS_CHANGED: t('results.marksChanged'),
    KEY_COUNT_IN_USE: (e: ApiError) => {
      const body = (e.body ?? {}) as {
        setCode?: OmrSetCode;
        questionCount?: number;
        confirmed?: number;
      };
      return t('keys.countInUse', {
        set: omrSetLabel(body.setCode ?? 'A'),
        count: formatCount(body.questionCount ?? 0, locale),
        confirmed: formatCount(body.confirmed ?? 0, locale),
      });
    },
    KEY_IN_USE: (e: ApiError) =>
      t('keys.inUse', {
        sections: ((e.body as { sections?: OmrKeyInUse[] })?.sections ?? [])
          .map((x) => x.name)
          .join(', '),
      }),
    NO_KEY_FOR_SET: (e: ApiError) =>
      t('results.noKeyForSet', {
        set: omrSetLabel(((e.body as { setCode?: OmrSetCode })?.setCode ?? 'A') as OmrSetCode),
      }),
  };
}

export function OmrScreen() {
  const t = useTranslations('exams.omr');
  const name = useName();
  const { id: examId } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const examSubjectId = params.get('subject') ?? '';
  const base = `/exams/${examId}/subjects/${examSubjectId}/omr`;
  const overview = useExamQuery<OmrSubjectView>(examSubjectId ? base : null);
  const data = overview.data;
  const go = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) next.set(k, v);
    router.replace(`/exams/${examId}/omr?${next}`, { scroll: false });
  };

  const back = (
    <Link
      href={`/exams/papers?exam=${examId}`}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) w-fit items-center gap-1 text-sm"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {t('back')}
    </Link>
  );
  if (overview.isLoading || !examSubjectId)
    return (
      <>
        {back}
        <Skeleton className="h-60 rounded-xl" />
      </>
    );
  if (overview.error || !data)
    return (
      <>
        {back}
        <LoadError error={overview.error} onRetry={() => void overview.refetch()} />
      </>
    );

  const es = data.examSubject;
  const part = data.parts.find((p) => p.key === params.get('part')) ?? data.parts[0] ?? null;
  const tabs: Tab[] = [...(data.can.seeKeys ? (['keys', 'results'] as const) : []), 'print'];
  const tab = tabs.find((x) => x === params.get('tab')) ?? tabs[0]!;
  const section =
    data.sections.find((s) => s.id === params.get('section')) ?? data.sections[0] ?? null;

  return (
    <>
      {back}
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold" data-testid="omr-title">
          {t('title')}
        </h1>
        <p className="text-muted-foreground text-sm">
          {t('subjectLine', {
            subject: name(es.subject),
            classLevel: name(es.classLevel),
            exam: name(es.exam),
          })}
        </p>
      </header>
      {!part ? (
        <Alert data-testid="omr-no-mcq">
          <AlertDescription>{t('noMcq')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            {data.parts.length > 1 && (
              <SelectField
                id="omr-part"
                label={t('part')}
                value={part.key}
                onChange={(key) => go({ part: key })}
                options={data.parts.map((p) => ({
                  value: p.key,
                  label: t('partOption', { name: name(p), marks: p.fullMarks }),
                }))}
                className="max-w-xs"
              />
            )}
            <SegmentedControl<Tab>
              label={t('tabs.label')}
              value={tab}
              onChange={(v) => go({ tab: v })}
              options={tabs.map((v) => ({ value: v, label: t(`tabs.${v}`) }))}
              testId="omr-tabs"
            />
          </div>
          {!data.can.seeKeys && (
            <Alert data-testid="omr-no-keys">
              <AlertDescription>{t('keys.noAccess')}</AlertDescription>
            </Alert>
          )}
          {tab === 'keys' && <KeysPanel base={base} data={data} part={part} />}
          {tab === 'results' && (
            <ResultsPanel
              base={base}
              data={data}
              part={part}
              sectionId={section?.id ?? null}
              onSection={(id) => go({ section: id })}
            />
          )}
          {tab === 'print' && (
            <PrintPanel
              examId={examId}
              data={data}
              part={part}
              sectionId={section?.id ?? null}
              onSection={(id) => go({ section: id })}
            />
          )}
        </>
      )}
    </>
  );
}

/** The number of questions a sheet or a new key starts with: the keys', the paper's, the marks'. */
function defaultCount(data: OmrSubjectView, part: OmrPartView): number {
  const fromKeys = Math.max(0, ...part.keys.map((k) => k.questionCount));
  if (fromKeys > 0) return fromKeys;
  const paper = data.papers.find((p) => p.mcqParts.includes(part.key));
  if (paper) return paper.mcqCount;
  return Math.min(Math.max(Math.round(part.fullMarks), 1), OMR_LIMITS.questions);
}

/** A whole number from what was typed (Bangla digits too), in [min, max]; null: not one. */
function wholeIn(text: string, min: number, max: number): number | null {
  const v = toAsciiDigits(text.trim());
  if (!/^\d+$/.test(v)) return null;
  const n = Number(v);
  return n >= min && n <= max ? n : null;
}

/** A section picker that names the section with the institute's word for it. */
function SectionPicker({
  id,
  data,
  value,
  onChange,
}: {
  id: string;
  data: OmrSubjectView;
  value: string | null;
  onChange: (id: string) => void;
}) {
  const t = useTranslations('exams.omr');
  const label = useLabel();
  const locale = useLocale() as Locale;
  if (data.sections.length <= 1) return null;
  return (
    <SelectField
      id={id}
      label={label('section', t('results.section'))}
      value={value ?? ''}
      onChange={onChange}
      options={data.sections.map((s) => ({
        value: s.id,
        label: `${s.name} (${formatCount(s.students, locale)})`,
      }))}
      className="max-w-xs"
    />
  );
}

// ─────────────────────────── Answers: a line and a pad ───────────────────────────

/**
 * Answers entered two ways that stay in step: a line typed at once ("কখগঘ…", "abcd", "1234") and
 * a grid of the questions with an option bar under it (tap a question, then its answer; the next
 * question follows). Key answers are options only; a student's may be blank or marked twice.
 */
function AnswerPad({
  id,
  answers,
  onChange,
  onProblem,
  studentAnswers,
}: {
  id: string;
  answers: number[];
  onChange: (answers: number[]) => void;
  /** Whether the typed line has a problem (it is shown here; the form does not save meanwhile). */
  onProblem: (problem: boolean) => void;
  /** A student's answers (blank and marked twice allowed), not a key's. */
  studentAnswers: boolean;
}) {
  const t = useTranslations('exams.omr.pad');
  const locale = useLocale() as Locale;
  const trimmed = (a: number[]) => {
    let end = a.length;
    while (end > 0 && a[end - 1] === OMR_BLANK) end--;
    return formatOmrLine(a.slice(0, end));
  };
  const [text, setText] = useState(() => trimmed(answers));
  const [active, setActive] = useState(0);
  const count = answers.length;
  /** What is wrong with a typed line, in words; null: nothing. */
  const problemOf = (line: string): string | null => {
    const parsed = parseOmrLine(line);
    const tokens = /[\s,]/.test(line.trim())
      ? line.trim().split(/[\s,]+/)
      : Array.from(line.trim());
    if (parsed.invalidAt !== null)
      return t('lineBad', {
        n: formatCount(parsed.invalidAt + 1, locale),
        text: tokens[parsed.invalidAt]!,
      });
    if (parsed.answers.length > count)
      return t('tooLong', {
        count: formatCount(parsed.answers.length, locale),
        max: formatCount(count, locale),
      });
    if (!studentAnswers && parsed.answers.includes(OMR_MULTI))
      return t('lineBad', {
        n: formatCount(parsed.answers.indexOf(OMR_MULTI) + 1, locale),
        text: tokens[parsed.answers.indexOf(OMR_MULTI)]!,
      });
    return null;
  };
  const bad = problemOf(text);
  const typed = (v: string) => {
    setText(v);
    onProblem(problemOf(v) !== null);
    const p = parseOmrLine(v).answers;
    onChange(
      Array.from({ length: count }, (_, i) => {
        const a = p[i] ?? OMR_BLANK;
        return !studentAnswers && a === OMR_MULTI ? OMR_BLANK : a;
      }),
    );
  };
  const pick = (answer: number) => {
    const next = answers.map((a, i) => (i === active ? answer : a));
    onChange(next);
    setText(trimmed(next));
    onProblem(false);
    setActive(Math.min(active + 1, count - 1));
  };
  const options = [
    ...OMR_OPTION_LABELS.map((label, i) => ({ value: i, label, name: label })),
    ...(studentAnswers
      ? [
          { value: OMR_BLANK, label: '–', name: t('blank') },
          { value: OMR_MULTI, label: '*', name: t('multi') },
        ]
      : []),
  ];
  return (
    <div className="flex flex-col gap-3">
      <TextField
        id={`${id}-line`}
        label={t('line')}
        value={text}
        onChange={typed}
        hint={studentAnswers ? t('lineHint') : t('keyLineHint')}
        error={bad}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        data-testid={`${id}-line`}
      />
      <ol
        className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1"
        data-testid={`${id}-grid`}
      >
        {answers.map((a, i) => {
          const shown = a === OMR_BLANK ? '–' : omrAnswerLabel(a);
          return (
            <li key={i}>
              <button
                type="button"
                onClick={() => setActive(i)}
                aria-current={i === active ? 'true' : undefined}
                aria-label={t('question', {
                  n: formatCount(i + 1, locale),
                  answer: a === OMR_BLANK ? t('none') : a === OMR_MULTI ? t('multi') : shown,
                })}
                className={cn(
                  'flex min-h-11 w-full min-w-11 flex-col items-center justify-center rounded-md border text-xs leading-tight',
                  'focus-visible:ring-ring focus-visible:ring-3 focus-visible:outline-none',
                  i === active ? 'border-primary-ink bg-primary-soft' : 'bg-card hover:bg-muted',
                  a === OMR_BLANK && i !== active && 'text-muted-foreground',
                )}
                data-testid={`${id}-q`}
              >
                <span className="tabular-nums">{formatCount(i + 1, locale)}</span>
                <span className="text-sm font-semibold">{shown}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <div
        role="group"
        aria-label={t('pick', { n: formatCount(active + 1, locale) })}
        className="bg-background sticky bottom-0 flex flex-wrap gap-2 py-1"
      >
        {options.map((o) => (
          <Button
            key={o.value}
            type="button"
            variant={answers[active] === o.value ? 'default' : 'outline'}
            className="min-h-11 min-w-11 text-base"
            onClick={() => pick(o.value)}
            aria-label={o.name}
            data-testid={`${id}-option`}
          >
            {o.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

// ─────────────────────────── Keys ───────────────────────────

function KeysPanel({
  base,
  data,
  part,
}: {
  base: string;
  data: OmrSubjectView;
  part: OmrPartView;
}) {
  const t = useTranslations('exams.omr.keys');
  const locale = useLocale() as Locale;
  const name = useName();
  const { client } = useAuth();
  const errors = useOmrErrors();
  const [editing, setEditing] = useState<OmrSetCode | null>(null);
  const [filling, setFilling] = useState(false);
  const paper = data.papers.find((p) => p.mcqParts.includes(part.key)) ?? null;
  const sets = (codes: readonly OmrSetCode[]) => codes.map(omrSetLabel).join(', ');
  const fill = useExamMutation(
    () =>
      client.api<OmrSubjectView>(`${base}/keys/from-paper`, {
        method: 'POST',
        json: { partKey: part.key, paperId: paper!.id, keys: omrStamps(part.keys) },
      }),
    {
      success: t('filled'),
      onSuccess: () => setFilling(false),
      errors,
      refreshOnError: true,
    },
  );
  return (
    <SectionCard id="omr-keys" title={name(part)} hint={t('hint')}>
      {!data.can.editKeys && data.can.seeKeys && (
        <Alert>
          <AlertDescription>{t('archived')}</AlertDescription>
        </Alert>
      )}
      {paper && data.can.editKeys && (
        <div className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center">
          <p className="text-muted-foreground min-w-0 flex-1 text-sm">
            {t('fromPaperHint', {
              title: paper.title,
              sets: sets(paper.sets),
              count: formatCount(paper.mcqCount, locale),
            })}
          </p>
          <Button
            variant="outline"
            className="self-start"
            onClick={() => setFilling(true)}
            data-testid="omr-from-paper"
          >
            {t('fromPaper')}
          </Button>
        </div>
      )}
      <ul className="flex flex-col divide-y">
        {OMR_SET_CODES.map((code) => {
          const key = part.keys.find((k) => k.setCode === code) ?? null;
          const use = part.used.find((u) => u.setCode === code) ?? null;
          return (
            <li key={code} className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex min-w-0 flex-1 flex-col">
                  <p className="font-medium">{t('set', { set: omrSetLabel(code) })}</p>
                  <p className="text-muted-foreground text-sm" data-testid={`omr-key-${code}`}>
                    {key
                      ? t('summary', {
                          count: formatCount(key.questionCount, locale),
                          source: t(`source.${key.source}`),
                        })
                      : t('none')}
                  </p>
                  {key?.updatedBy && (
                    <p className="text-muted-foreground text-xs">
                      {t('by', {
                        name: name({ nameBn: key.updatedBy.nameBn, nameEn: key.updatedBy.name }),
                      })}
                    </p>
                  )}
                  {use && (
                    <p className="text-muted-foreground text-xs">
                      {t('confirmed', { count: formatCount(use.confirmed, locale) })}
                    </p>
                  )}
                </div>
                {data.can.editKeys && editing !== code && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => setEditing(code)}
                    data-testid={`omr-key-edit-${code}`}
                  >
                    {key ? t('edit') : t('add')}
                  </Button>
                )}
              </div>
              {key && editing !== code && (
                <p className="font-mono text-sm break-all" lang="bn">
                  {formatOmrLine(key.answers)}
                </p>
              )}
              {use && (
                <RescoreBanner base={base} part={part} use={use} canRescore={data.can.results} />
              )}
              {editing === code && (
                <KeyEditor
                  base={base}
                  part={part}
                  setCode={code}
                  current={key}
                  use={use}
                  startCount={key?.questionCount ?? defaultCount(data, part)}
                  onDone={() => setEditing(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {filling && paper && (
        <ExamDialog
          onClose={() => setFilling(false)}
          title={t('fromPaperTitle')}
          description={t('fromPaperText', { sets: sets(paper.sets), title: paper.title })}
          submitLabel={t('fromPaperConfirm')}
          pending={fill.isPending}
          onSubmit={() => fill.mutate(undefined)}
          testId="omr-from-paper-dialog"
          submitTestId="omr-from-paper-confirm"
        />
      )}
    </SectionCard>
  );
}

function KeyEditor({
  base,
  part,
  setCode,
  current,
  use,
  startCount,
  onDone,
}: {
  base: string;
  part: OmrPartView;
  setCode: OmrSetCode;
  current: OmrKeyView | null;
  /** The set's confirmed answers: a change leaves their marks to re-score. */
  use: OmrKeyUse | null;
  startCount: number;
  onDone: () => void;
}) {
  const t = useTranslations('exams.omr.keys');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const errors = useOmrErrors();
  const [answers, setAnswers] = useState<number[]>(() =>
    Array.from({ length: startCount }, (_, i) => current?.answers[i] ?? OMR_BLANK),
  );
  const [countText, setCountText] = useState(String(startCount));
  const [lineBad, setLineBad] = useState(false);
  const [tried, setTried] = useState(false);
  const count = wholeIn(countText, 1, OMR_LIMITS.questions);
  const resize = (text: string) => {
    setCountText(text);
    const n = wholeIn(text, 1, OMR_LIMITS.questions);
    if (n !== null) {
      setAnswers((a) => Array.from({ length: n }, (_, i) => a[i] ?? OMR_BLANK));
      setLineBad(false);
    }
  };
  const missing = answers.findIndex((a) => a < 0 || a > 3);
  const save = useExamMutation(
    (input: SaveOmrKeyInput) =>
      client.api<OmrSubjectView>(`${base}/keys`, { method: 'PUT', json: input }),
    {
      success: t('saved', { set: omrSetLabel(setCode) }),
      onSuccess: onDone,
      // Someone saved this key meanwhile: the newest one shows (the list reloads).
      onError: (e) => {
        if (e instanceof ApiError && e.code === 'STALE') onDone();
      },
      errors,
      refreshOnError: true,
    },
  );
  return (
    <form
      className="flex flex-col gap-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (count === null || missing >= 0 || lineBad) return;
        save.mutate({
          partKey: part.key,
          setCode,
          answers,
          updatedAt: current?.updatedAt ?? null,
        });
      }}
      data-testid={`omr-key-editor-${setCode}`}
    >
      <TextField
        id={`omr-key-count-${setCode}`}
        label={t('count')}
        value={countText}
        onChange={resize}
        inputMode="numeric"
        hint={t('countHint')}
        error={count === null ? t('countBad') : null}
        className="max-w-40"
        data-testid="omr-key-count"
      />
      <AnswerPad
        key={answers.length}
        id={`omr-key-pad-${setCode}`}
        answers={answers}
        onChange={setAnswers}
        onProblem={setLineBad}
        studentAnswers={false}
      />
      {tried && missing >= 0 && (
        <p className="text-destructive text-sm" role="alert">
          {t('missing', { n: formatCount(missing + 1, locale) })}
        </p>
      )}
      {use && (
        <p className="text-muted-foreground text-sm">
          {t('changeNote', { count: formatCount(use.confirmed, locale) })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending} data-testid="omr-key-save">
          {t('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * A set whose confirmed marks an earlier key worked out (ET-3a.11): said, with the re-score that
 * writes today's key's marks (a submitted or locked sheet, or a mark changed on the sheet since,
 * is said in the answer).
 */
function RescoreBanner({
  base,
  part,
  use,
  canRescore,
}: {
  base: string;
  part: OmrPartView;
  use: OmrKeyUse;
  canRescore: boolean;
}) {
  const t = useTranslations('exams.omr.rescore');
  const tSheet = useTranslations('exams.common.sheetStatus');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const errors = useOmrErrors();
  const key = part.keys.find((k) => k.setCode === use.setCode) ?? null;
  // One submission per re-score: a retry after a lost answer writes nothing again.
  const [submissionId, setSubmissionId] = useState(() => randomId());
  const run = useExamMutation(
    (input: OmrRescoreInput) =>
      client.api<OmrRescoreResult>(`${base}/keys/rescore`, { method: 'POST', json: input }),
    {
      success: (out) =>
        out.replayed
          ? t('already')
          : [
              t('done', { count: formatCount(out.marksChanged, locale) }),
              ...(out.kept > 0 ? [t('kept', { count: formatCount(out.kept, locale) })] : []),
              ...out.refused.map((r) =>
                t('refused', {
                  section: r.name,
                  status: tSheet(r.status),
                  count: formatCount(r.count, locale),
                }),
              ),
              ...(out.notYours > 0
                ? [t('notYours', { count: formatCount(out.notYours, locale) })]
                : []),
            ].join(' '),
      onSuccess: () => setSubmissionId(randomId()),
      errors,
      refreshOnError: true,
    },
  );
  if (!key || use.rescore === 0) return null;
  return (
    <Alert data-testid={`omr-rescore-${use.setCode}`}>
      <AlertDescription className="flex flex-col gap-2">
        <span>
          {t('text', {
            count: formatCount(use.rescore, locale),
            set: omrSetLabel(use.setCode),
          })}
        </span>
        {canRescore ? (
          <Button
            variant="outline"
            className="self-start"
            disabled={run.isPending}
            onClick={() =>
              run.mutate({
                partKey: part.key,
                setCode: use.setCode,
                submissionId,
                updatedAt: key.updatedAt,
              })
            }
            data-testid="omr-rescore"
          >
            {t('button')}
          </Button>
        ) : (
          <span>{t('notOpen')}</span>
        )}
      </AlertDescription>
    </Alert>
  );
}

// ─────────────────────────── Results ───────────────────────────

function ResultsPanel({
  base,
  data,
  part,
  sectionId,
  onSection,
}: {
  base: string;
  data: OmrSubjectView;
  part: OmrPartView;
  sectionId: string | null;
  onSection: (id: string) => void;
}) {
  const t = useTranslations('exams.omr.results');
  const name = useName();
  const [mode, setMode] = useState<'typed' | 'csv'>('typed');
  const path = sectionId
    ? `${base}/results?sectionId=${sectionId}&part=${encodeURIComponent(part.key)}`
    : null;
  const results = useExamQuery<OmrResultsView>(data.can.results ? path : null);
  const view = results.data;
  return (
    <SectionCard id="omr-results" title={name(part)} hint={t('hint')}>
      <div className="flex flex-wrap items-end gap-3">
        <SectionPicker
          id="omr-results-section"
          data={data}
          value={sectionId}
          onChange={onSection}
        />
        <SegmentedControl<'typed' | 'csv'>
          label={t('mode.label')}
          value={mode}
          onChange={setMode}
          options={[
            { value: 'typed', label: t('mode.typed') },
            { value: 'csv', label: t('mode.csv') },
          ]}
          testId="omr-results-mode"
        />
      </div>
      {data.can.results &&
        part.used.map((use) => (
          <RescoreBanner key={use.setCode} base={base} part={part} use={use} canRescore />
        ))}
      {!data.can.results ? (
        <Alert>
          <AlertDescription>{t('notOpen')}</AlertDescription>
        </Alert>
      ) : part.keys.length === 0 ? (
        <Alert data-testid="omr-results-no-keys">
          <AlertDescription>{t('noKeys')}</AlertDescription>
        </Alert>
      ) : !path ? (
        <p className="text-muted-foreground text-sm">{t('noStudents')}</p>
      ) : results.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : results.error || !view ? (
        <LoadError error={results.error} onRetry={() => void results.refetch()} />
      ) : view.students.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noStudents')}</p>
      ) : mode === 'typed' ? (
        <TypedResults base={base} part={part} view={view} />
      ) : (
        <CsvResults base={base} part={part} view={view} />
      )}
    </SectionCard>
  );
}

function SheetLine({ view }: { view: OmrResultsView }) {
  const t = useTranslations('exams.omr.results');
  const label = useLabel();
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">
        {t('sheet')} · {label('section', t('section'))} {view.section.name}
      </span>
      <SheetStatusPill status={view.sheet.status} />
    </div>
  );
}

function TypedResults({
  base,
  part,
  view,
}: {
  base: string;
  part: OmrPartView;
  view: OmrResultsView;
}) {
  const t = useTranslations('exams.omr.results');
  const tSheet = useTranslations('exams.common.sheetStatus');
  const locale = useLocale() as Locale;
  const name = useName();
  const [open, setOpen] = useState<string | null>(null);
  const editable = view.sheet.status === 'DRAFT';
  const students = view.students;
  return (
    <div className="flex flex-col gap-3">
      <SheetLine view={view} />
      {!editable && (
        <Alert>
          <AlertDescription>
            {t('readOnly', { status: tSheet(view.sheet.status) })}
          </AlertDescription>
        </Alert>
      )}
      <ul className="flex flex-col divide-y" data-testid="omr-students">
        {students.map((s, i) => (
          <li key={s.studentId} className="flex flex-col gap-3 py-3" data-testid="omr-student">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="font-medium break-words">
                  <span className="tabular-nums" dir="ltr">
                    {s.roll ?? '—'}
                  </span>{' '}
                  · {name(s)}
                </p>
                <p className="text-muted-foreground text-sm" data-testid="omr-student-mark">
                  {s.mark?.absent
                    ? t('absent')
                    : s.mark?.scoreH != null
                      ? t('mark', { marks: formatMarks(s.mark.scoreH, locale) })
                      : t('noMark')}
                  {s.scan &&
                    s.scan.score &&
                    ` · ${t('scan', {
                      set: omrSetLabel(s.scan.setCode),
                      right: formatCount(s.scan.score.right, locale),
                    })}`}
                </p>
                {s.scan && s.scan.state !== 'CURRENT' && (
                  <p className="text-warning text-sm" data-testid="omr-student-state">
                    {s.scan.state === 'RESCORE'
                      ? t('stateRescore', {
                          marks: formatMarks(s.scan.score?.scoreH ?? 0, locale),
                        })
                      : t('stateChanged', { marks: formatMarks(s.scan.writtenH, locale) })}
                  </p>
                )}
              </div>
              {editable && open !== s.studentId && (
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => setOpen(s.studentId)}
                  data-testid="omr-student-enter"
                >
                  {s.scan ? t('change') : t('enter')}
                </Button>
              )}
            </div>
            {open === s.studentId && (
              <StudentAnswers
                base={base}
                part={part}
                view={view}
                student={s}
                onClose={() => setOpen(null)}
                onNext={i + 1 < students.length ? () => setOpen(students[i + 1]!.studentId) : null}
              />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StudentAnswers({
  base,
  part,
  view,
  student,
  onClose,
  onNext,
}: {
  base: string;
  part: OmrPartView;
  view: OmrResultsView;
  student: OmrResultsView['students'][number];
  onClose: () => void;
  onNext: (() => void) | null;
}) {
  const t = useTranslations('exams.omr.results');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const errors = useOmrErrors();
  const sets = part.keys.map((k) => k.setCode);
  const [setCode, setSetCode] = useState<OmrSetCode>(
    student.scan && sets.includes(student.scan.setCode) ? student.scan.setCode : sets[0]!,
  );
  const key = part.keys.find((k) => k.setCode === setCode)!;
  const [answers, setAnswers] = useState<number[]>(() =>
    Array.from({ length: key.questionCount }, (_, i) =>
      student.scan?.setCode === setCode ? (student.scan.answers[i] ?? OMR_BLANK) : OMR_BLANK,
    ),
  );
  // One submission per entry: the same entry sent again after a lost answer is the same
  // submission (said "already saved"); a changed one (answers, set, the absent tick) is a new one,
  // so an edited retry is written, never taken for the first.
  const [submissionId, setSubmissionId] = useState(() => randomId());
  const renew = () => setSubmissionId(randomId());
  const [next, setNext] = useState(false);
  const [lineBad, setLineBad] = useState(false);
  const [overAbsent, setOverAbsent] = useState(false);
  const changeAnswers = (a: number[]) => {
    if (a.length === answers.length && a.every((x, i) => x === answers[i])) return;
    setAnswers(a);
    renew();
  };
  const score = scoreOmr(answers, key.answers, part.fullMarks);
  // What the save writes over (ET-3a.10): an absent only when ticked; a typed mark, said.
  const over = omrOverwrite(student.mark, student.scan?.writtenH ?? null, score.scoreH);
  const blocked = lineBad || (over === 'ABSENT' && !overAbsent);
  const pickSet = (code: OmrSetCode) => {
    if (code === setCode) return;
    const k = part.keys.find((x) => x.setCode === code)!;
    setSetCode(code);
    setLineBad(false);
    setAnswers((a) => Array.from({ length: k.questionCount }, (_, i) => a[i] ?? OMR_BLANK));
    renew();
  };
  const save = useExamMutation(
    (input: OmrConfirmInput) =>
      client.api<OmrConfirmResult>(`${base}/results/confirm`, { method: 'POST', json: input }),
    {
      // A replay (the first answer lost) knows no counts: it says the save was done before.
      success: (out) =>
        out.replayed
          ? t('alreadySaved')
          : out.keptAbsent > 0
            ? t('keptAbsent')
            : out.marksChanged === 0
              ? t('unchanged')
              : t('saved', { marks: formatMarks(out.results[0]!.scoreH, locale) }),
      onSuccess: () => {
        renew();
        if (next && onNext) onNext();
        else onClose();
      },
      errors,
      refreshOnError: true,
    },
  );
  const submit = (andNext: boolean) => {
    setNext(andNext);
    save.mutate({
      sectionId: view.section.id,
      partKey: part.key,
      submissionId,
      source: 'TYPED',
      entries: [
        {
          studentId: student.studentId,
          setCode,
          answers,
          // The mark this screen shows: the save is refused if the sheet's moved on meanwhile.
          mark: student.mark,
          ...(over === 'ABSENT' && overAbsent ? { overwriteAbsent: true } : {}),
        },
      ],
      // The keys this screen scored with.
      keys: omrStamps(part.keys),
    });
  };
  return (
    <div className="flex flex-col gap-3 rounded-md border p-3" data-testid="omr-answers">
      {sets.length > 1 && (
        <SegmentedControl<OmrSetCode>
          label={t('set')}
          value={setCode}
          onChange={pickSet}
          options={sets.map((c) => ({ value: c, label: t('setOption', { set: omrSetLabel(c) }) }))}
          testId="omr-answers-set"
        />
      )}
      <AnswerPad
        key={`${setCode}:${answers.length}`}
        id="omr-answers-pad"
        answers={answers}
        onChange={changeAnswers}
        onProblem={setLineBad}
        studentAnswers
      />
      <p className="text-sm" aria-live="polite" data-testid="omr-answers-score">
        <span className="font-semibold">
          {t('marks', {
            marks: formatMarks(score.scoreH, locale),
            full: formatCount(part.fullMarks, locale),
          })}
        </span>{' '}
        <span className="text-muted-foreground">
          (
          {t('score', {
            right: formatCount(score.right, locale),
            wrong: formatCount(score.wrong, locale),
            blank: formatCount(score.blank, locale),
            multi: formatCount(score.multi, locale),
          })}
          )
        </span>
      </p>
      {over === 'TYPED' && student.mark?.scoreH != null && (
        <p className="text-warning text-sm" data-testid="omr-answers-over">
          {t('overTyped', { marks: formatMarks(student.mark.scoreH, locale) })}
        </p>
      )}
      {over === 'ABSENT' && (
        <label className="flex min-h-(--control-h) items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-primary size-4 shrink-0"
            checked={overAbsent}
            onChange={(e) => {
              setOverAbsent(e.target.checked);
              renew();
            }}
            data-testid="omr-answers-over-absent"
          />
          {t('overAbsent')}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => submit(false)}
          disabled={save.isPending || blocked}
          data-testid="omr-answers-save"
        >
          {t('save')}
        </Button>
        {onNext && (
          <Button
            variant="outline"
            onClick={() => submit(true)}
            disabled={save.isPending || blocked}
          >
            {t('saveNext')}
          </Button>
        )}
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}

// ─────────────────────────── CSV ───────────────────────────

function CsvResults({
  base,
  part,
  view,
}: {
  base: string;
  part: OmrPartView;
  view: OmrResultsView;
}) {
  const t = useTranslations('exams.omr.csv');
  const locale = useLocale() as Locale;
  const name = useName();
  const { client } = useAuth();
  const errors = useOmrErrors();
  const message = useExamError();
  const [local, setLocal] = useState<string | null>(null);
  const [submissionId, setSubmissionId] = useState(() => randomId());
  /** The absent students whose rows are to be written over them (ticked per row, ET-3a.10). */
  const [overAbsent, setOverAbsent] = useState<ReadonlySet<string>>(new Set());
  const read = useMutation({
    mutationFn: (csv: string) =>
      client.api<OmrCsvPreview>(`${base}/results/preview`, {
        method: 'POST',
        json: { sectionId: view.section.id, partKey: part.key, csv },
      }),
    onSuccess: () => {
      setSubmissionId(randomId());
      setOverAbsent(new Set());
    },
    onError: (e) => {
      const own = e instanceof ApiError && e.code ? errors[e.code as keyof typeof errors] : null;
      toast.error(typeof own === 'string' ? own : message(e));
    },
  });
  const preview = read.data ?? null;
  const ready = preview ? preview.rows.filter((r) => r.problems.length === 0 && r.student) : [];
  const allReady =
    !!preview && preview.problems.length === 0 && ready.length === preview.rows.length;
  const save = useExamMutation(
    (input: OmrConfirmInput) =>
      client.api<OmrConfirmResult>(`${base}/results/confirm`, { method: 'POST', json: input }),
    {
      success: (out) =>
        out.replayed
          ? t('alreadySaved')
          : [
              t('saved', { count: formatCount(out.marksChanged, locale) }),
              ...(out.keptAbsent > 0
                ? [t('keptAbsent', { count: formatCount(out.keptAbsent, locale) })]
                : []),
            ].join(' '),
      onSuccess: () => read.reset(),
      // A mark changed on the sheet since the file was read: it is read again, rows and all.
      onError: (e) => {
        if (e instanceof ApiError && e.code === 'MARKS_CHANGED' && read.variables) {
          read.mutate(read.variables);
        }
      },
      errors: { ...errors, MARKS_CHANGED: t('marksChanged') },
      refreshOnError: true,
    },
  );
  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    read.reset();
    setLocal(null);
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch {
      setLocal(t('unreadable'));
      return;
    }
    if (text.length > OMR_LIMITS.csvChars) {
      setLocal(
        t('tooBig', {
          characters: formatCount(OMR_LIMITS.csvChars, locale),
          rows: formatCount(OMR_LIMITS.csvRows, locale),
        }),
      );
      return;
    }
    read.mutate(text);
  };
  const template = () => {
    const count = Math.max(...part.keys.map((k) => k.questionCount));
    const questions = Array.from({ length: count }, (_, i) => `q${i + 1}`);
    const csv = toCsv([
      ['roll', 'code', 'set', ...questions],
      ...view.students.map((s) => [s.roll, s.studentCode, '', ...questions.map(() => '')]),
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = t('templateName', { section: view.section.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  const problemText = (p: OmrPreviewRow['problems'][number]) =>
    t(`row_${p.code}`, {
      line: formatCount(p.line ?? 0, locale),
      text: p.text ?? '',
      question: formatCount(p.question ?? 0, locale),
      count: formatCount(p.count ?? 0, locale),
      needed: formatCount(p.needed ?? 0, locale),
    });
  return (
    <div className="flex flex-col gap-3">
      <SheetLine view={view} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field
          id="omr-csv-file"
          label={t('file')}
          hint={t('fileHint', {
            rows: formatCount(OMR_LIMITS.csvRows, locale),
            characters: formatCount(OMR_LIMITS.csvChars, locale),
          })}
          error={local}
          className="min-w-0 flex-1"
        >
          <input
            id="omr-csv-file"
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => void choose(e)}
            className="file:bg-muted min-h-11 text-sm file:me-3 file:min-h-11 file:rounded-md file:border file:px-3"
            aria-describedby="omr-csv-file-hint"
            data-testid="omr-csv-file"
          />
        </Field>
        <Button variant="outline" className="self-start sm:self-end" onClick={template}>
          <DownloadIcon aria-hidden />
          {t('template')}
        </Button>
      </div>
      {read.isPending && <Skeleton className="h-24 rounded-xl" />}
      {preview && preview.problems.length > 0 && (
        <Alert variant="destructive" data-testid="omr-csv-file-problems">
          <AlertDescription className="flex flex-col gap-1">
            <span>{t('fileProblem')}</span>
            <ul className="list-disc ps-5">
              {preview.problems.map((p, i) => (
                <li key={i}>
                  {t(`file_${p.code}`, {
                    count: formatCount(p.count ?? 0, locale),
                    max: formatCount(p.max ?? 0, locale),
                    column: p.column ?? '',
                  })}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {preview && preview.problems.length === 0 && (
        <div className="flex flex-col gap-3" data-testid="omr-csv-preview">
          <p className="font-medium" aria-live="polite">
            {t('summary', {
              ready: formatCount(ready.length, locale),
              total: formatCount(preview.rows.length, locale),
            })}
          </p>
          {!allReady && (
            <Alert variant="destructive">
              <AlertDescription>{t('fix')}</AlertDescription>
            </Alert>
          )}
          <ul className="flex flex-col divide-y text-sm">
            {preview.rows.map((r) => (
              <li key={r.line} className="flex flex-col gap-0.5 py-2" data-testid="omr-csv-row">
                <p className="flex flex-wrap gap-x-2">
                  <span className="text-muted-foreground">
                    {t('line', { line: formatCount(r.line, locale) })}
                  </span>
                  {r.student ? (
                    <span className="font-medium">
                      <span dir="ltr">{r.student.roll ?? r.student.studentCode}</span> ·{' '}
                      {name(r.student)}
                    </span>
                  ) : (
                    <span dir="ltr">{r.given.roll ?? r.given.code ?? ''}</span>
                  )}
                  {r.score && (
                    <span>
                      · {omrSetLabel(r.setCode!)} · {formatMarks(r.score.scoreH, locale)}
                      {r.overwrites === 'TYPED' && r.mark?.scoreH != null ? (
                        <span className="text-warning" data-testid="omr-csv-over-typed">
                          {' '}
                          ({t('overTyped', { marks: formatMarks(r.mark.scoreH, locale) })})
                        </span>
                      ) : (
                        r.replaces &&
                        r.mark?.scoreH != null && (
                          <span className="text-muted-foreground">
                            {' '}
                            ({t('replaces', { marks: formatMarks(r.mark.scoreH, locale) })})
                          </span>
                        )
                      )}
                    </span>
                  )}
                </p>
                {r.score && r.student && r.overwrites === 'ABSENT' && (
                  <label className="flex min-h-(--control-h) items-center gap-2">
                    <input
                      type="checkbox"
                      className="accent-primary size-4 shrink-0"
                      checked={overAbsent.has(r.student.studentId)}
                      onChange={(e) => {
                        const id = r.student!.studentId;
                        setOverAbsent((was) => {
                          const next = new Set(was);
                          if (e.target.checked) next.add(id);
                          else next.delete(id);
                          return next;
                        });
                        // A changed confirm is a new submission (never a lost one's replay).
                        setSubmissionId(randomId());
                      }}
                      data-testid="omr-csv-over-absent"
                    />
                    {t('overAbsent')}
                  </label>
                )}
                {r.problems.map((p, i) => (
                  <p key={i} className="text-destructive">
                    {problemText(p)}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          {allReady && ready.length > 0 && view.sheet.status === 'DRAFT' && (
            <Button
              className="self-start"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({
                  sectionId: view.section.id,
                  partKey: part.key,
                  submissionId,
                  source: 'CSV',
                  entries: ready.map((r) => ({
                    studentId: r.student!.studentId,
                    setCode: r.setCode!,
                    answers: r.answers,
                    // The mark the preview showed: refused if the sheet's moved on meanwhile.
                    mark: r.mark,
                    ...(overAbsent.has(r.student!.studentId) ? { overwriteAbsent: true } : {}),
                  })),
                  keys: omrStamps(preview.keys),
                })
              }
              data-testid="omr-csv-confirm"
            >
              {t('confirm', { count: formatCount(ready.length, locale) })}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────── Print ───────────────────────────

function PrintPanel({
  examId,
  data,
  part,
  sectionId,
  onSection,
}: {
  examId: string;
  data: OmrSubjectView;
  part: OmrPartView;
  sectionId: string | null;
  onSection: (id: string) => void;
}) {
  const t = useTranslations('exams.omr.print');
  const locale = useLocale() as Locale;
  const name = useName();
  const [countText, setCountText] = useState(() => String(defaultCount(data, part)));
  const [blankText, setBlankText] = useState('5');
  const count = wholeIn(countText, 1, OMR_LIMITS.questions);
  const blank = wholeIn(blankText, 0, OMR_LIMITS.blankSheets);
  const href =
    sectionId && count !== null && blank !== null
      ? `/exams/${examId}/omr/print?${new URLSearchParams({
          subject: data.examSubject.id,
          section: sectionId,
          part: part.key,
          count: String(count),
          blank: String(blank),
        })}`
      : null;
  return (
    <SectionCard id="omr-print" title={name(part)} hint={t('hint')}>
      {!data.can.print || !sectionId ? (
        <Alert>
          <AlertDescription>{t('notOpen')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            <SectionPicker
              id="omr-print-section"
              data={data}
              value={sectionId}
              onChange={onSection}
            />
            <TextField
              id="omr-print-count"
              label={t('count')}
              value={countText}
              onChange={setCountText}
              inputMode="numeric"
              hint={t('countHint')}
              error={count === null ? t('countHint') : null}
            />
            <TextField
              id="omr-print-blank"
              label={t('blank')}
              value={blankText}
              onChange={setBlankText}
              inputMode="numeric"
              hint={t('blankHint', { max: formatCount(OMR_LIMITS.blankSheets, locale) })}
              error={
                blank === null
                  ? t('blankHint', { max: formatCount(OMR_LIMITS.blankSheets, locale) })
                  : null
              }
            />
          </div>
          {href ? (
            <ButtonLink href={href} className="self-start" data-testid="omr-print-open">
              <PrinterIcon aria-hidden />
              {t('open')}
            </ButtonLink>
          ) : (
            <Button className="self-start" disabled>
              <PrinterIcon aria-hidden />
              {t('open')}
            </Button>
          )}
        </>
      )}
    </SectionCard>
  );
}
