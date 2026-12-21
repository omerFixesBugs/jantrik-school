'use client';

import { useMutation } from '@tanstack/react-query';
import {
  EXAM_ROUTINE_DEFAULT_START_TIME,
  EXAM_ROUTINE_MAX_GAP_DAYS,
  EXAM_ROUTINE_MAX_GAP_RULES,
  EXAM_ROUTINE_MAX_PAPERS_PER_DAY,
  EXAM_ROUTINE_MAX_START_TIMES,
  EXAM_ROUTINE_MAX_TOGETHER_GROUPS,
  EXAM_ROUTINE_MAX_TOGETHER_PAPERS,
  EXAM_ROUTINE_MAX_WINDOW_DAYS,
  examRoutineWindowTooLong,
  formatCount,
  formatDate,
  formatDayMonth,
  formatWallClock,
  type ExamDetail,
  type ExamRoutineConflict,
  type ExamRoutineConflicts,
  type ExamRoutinePatternSource,
  type ExamRoutinePatternSources,
  type ExamRoutinePreview,
  type ExamRoutineRulesInput,
  type ExamRoutineUnplaced,
  type IsoDate,
} from '@jantrik/shared';
import {
  ArrowLeftRightIcon,
  CalendarCogIcon,
  CircleCheckIcon,
  EyeIcon,
  InfoIcon,
  PlusIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamError, useExamMutation, useExamQuery } from '@/lib/exams/api';
import { LoadError, useName } from './kit';

// The exam routine (exam tools part 4, docs/exams.md → Routine generator): the saved routine's
// conflicts, and a sheet that drafts the date sheet from the last exam's (ET-6) or from rules
// (never kept, ET-6), previews it and applies it. Hand changes stay in each subject's dialog.

interface PaperName {
  examClassId: string;
  className: string;
  subjectName: string;
  isElective: boolean;
  /** The saved routine (a paper the last exam's pattern leaves out keeps it). */
  examDate: IsoDate | null;
  startTime: string | null;
}

/** The exam's papers (exam subjects) by id, with their class and subject in the UI language. */
function usePapers(exam: ExamDetail) {
  const name = useName();
  const papers = new Map<string, PaperName>();
  for (const c of exam.classes) {
    for (const s of c.subjects) {
      papers.set(s.id, {
        examClassId: c.id,
        className: name(c.classLevel),
        subjectName: name(s.subject),
        isElective: s.isElective,
        examDate: s.examDate,
        startTime: s.startTime,
      });
    }
  }
  return papers;
}

/** A date, with the time when there is one. */
function useWhen() {
  const locale = useLocale() as Locale;
  return (date: IsoDate, time: string | null, style: 'medium' | 'full' = 'medium') =>
    time
      ? `${formatDate(date, locale, style)}, ${formatWallClock(time, locale)}`
      : formatDate(date, locale, style);
}

/** One conflict in plain words, naming the class, subject, date and time. */
function useConflictLine(papers: Map<string, PaperName>) {
  const t = useTranslations('exams.setupPanel.routine.conflict');
  const tNone = useTranslations('exams.setupPanel.routine.conflictNone');
  const locale = useLocale() as Locale;
  const when = useWhen();
  const paper = (id: string): PaperName =>
    papers.get(id) ?? {
      examClassId: '',
      className: '',
      subjectName: '',
      isElective: false,
      examDate: null,
      startTime: null,
    };
  return (c: ExamRoutineConflict): string => {
    switch (c.type) {
      case 'CLASH': {
        const [a, b] = [paper(c.paperIds[0]), paper(c.paperIds[1])];
        // An elective beside another paper names which one is the elective; two electives, both.
        const [elective, other] = a.isElective ? [a, b] : [b, a];
        const key =
          c.kind !== 'ELECTIVE' ? c.kind : a.isElective && b.isElective ? 'ELECTIVES' : 'ELECTIVE';
        const values = {
          class: a.className,
          a: a.subjectName,
          b: b.subjectName,
          elective: elective.subjectName,
          other: other.subjectName,
          when: when(c.date, c.startTime),
        };
        // No students yet (an empty class, an elective nobody chose): no count, what would happen.
        if (c.students === 0) return tNone(key, values);
        return t(key, { ...values, count: formatCount(c.students, locale), n: c.students });
      }
      case 'NON_WORKING_DAY': {
        const p = paper(c.paperId);
        const holiday = (locale === 'bn' ? c.nameBn : c.nameEn) ?? c.nameBn ?? c.nameEn ?? '';
        return t(c.reason, {
          class: p.className,
          subject: p.subjectName,
          date: formatDate(c.date, locale),
          holiday,
        });
      }
      case 'OUTSIDE_EXAM': {
        const p = paper(c.paperId);
        return t('OUTSIDE_EXAM', {
          class: p.className,
          subject: p.subjectName,
          date: formatDate(c.date, locale),
        });
      }
      case 'SEATS':
        return t('SEATS', {
          when: when(c.date, c.startTime),
          students: formatCount(c.students, locale),
          seats: formatCount(c.seats, locale),
        });
      case 'INVIGILATORS':
        return t('INVIGILATORS', {
          when: when(c.date, c.startTime),
          rooms: formatCount(c.rooms, locale),
          invigilators: formatCount(c.invigilators, locale),
        });
    }
  };
}

function ConflictList({
  conflicts,
  papers,
  testId,
}: {
  conflicts: ExamRoutineConflict[];
  papers: Map<string, PaperName>;
  testId: string;
}) {
  const line = useConflictLine(papers);
  return (
    <ul className="flex flex-col gap-2" data-testid={testId}>
      {conflicts.map((c, i) => (
        <li key={i} className="flex gap-2 text-sm" data-testid="routine-conflict">
          <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{line(c)}</span>
        </li>
      ))}
    </ul>
  );
}

/** On the setup tab: the saved routine's conflicts and papers without a date; "make the routine". */
export function RoutineCard({ exam }: { exam: ExamDetail }) {
  const t = useTranslations('exams.setupPanel.routine');
  const locale = useLocale() as Locale;
  const papers = usePapers(exam);
  const q = useExamQuery<ExamRoutineConflicts>(`/exams/${exam.id}/routine/conflicts`);
  const [open, setOpen] = useState(false);
  const data = q.data;
  return (
    <SectionCard
      id="exam-routine"
      title={t('title')}
      hint={t('hint')}
      actions={
        <Button onClick={() => setOpen(true)} data-testid="routine-generate">
          <CalendarCogIcon aria-hidden />
          {t('generate')}
        </Button>
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-12 rounded-lg" />
      ) : q.error || !data ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <div className="flex flex-col gap-3" aria-live="polite">
          {data.conflicts.length === 0 && data.unscheduled === 0 ? (
            <p className="flex gap-2 text-sm" data-testid="routine-clear">
              <CircleCheckIcon aria-hidden className="text-success mt-0.5 size-4 shrink-0" />
              {t('allClear')}
            </p>
          ) : (
            <>
              {data.conflicts.length > 0 && (
                <ConflictList
                  conflicts={data.conflicts}
                  papers={papers}
                  testId="routine-conflicts"
                />
              )}
              {data.unscheduled > 0 && (
                <p className="text-muted-foreground text-sm" data-testid="routine-unscheduled">
                  {t('unscheduled', {
                    count: formatCount(data.unscheduled, locale),
                    n: data.unscheduled,
                  })}
                </p>
              )}
            </>
          )}
        </div>
      )}
      <RoutineSheet exam={exam} papers={papers} open={open} onOpenChange={setOpen} />
    </SectionCard>
  );
}

// ─────────────────────────── The rules sheet ───────────────────────────

interface RulesForm {
  startTimes: string[];
  papersPerDay: number;
  gaps: { key: number; paperId: string; days: number }[];
  together: { key: number; paperIds: string[] }[];
}

const INITIAL: RulesForm = {
  startTimes: [EXAM_ROUTINE_DEFAULT_START_TIME],
  papersPerDay: 1,
  gaps: [],
  together: [],
};

let nextKey = 1;

/** What the form still lacks, in the order shown (nothing is sent while there is any). */
function problems(form: RulesForm, papers: Map<string, PaperName>): string[] {
  const out: string[] = [];
  if (form.startTimes.some((s) => !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(s))) {
    out.push('timeMissing');
  } else if (new Set(form.startTimes).size !== form.startTimes.length) out.push('timeTwice');
  if (form.gaps.some((g) => !g.paperId)) out.push('gapPaperMissing');
  const gapIds = form.gaps.map((g) => g.paperId).filter(Boolean);
  if (new Set(gapIds).size !== gapIds.length) out.push('gapPaperTwice');
  const groups = form.together.map((g) => g.paperIds.filter(Boolean));
  if (groups.some((g) => g.length < 2)) out.push('togetherTooFew');
  if (
    groups.some((g) => {
      const classes = g.map((id) => papers.get(id)?.examClassId);
      return new Set(classes).size !== classes.length;
    })
  ) {
    out.push('togetherSameClass');
  }
  if (new Set(groups.flat()).size !== groups.flat().length) out.push('togetherTwice');
  // The request's limits, said here rather than as a refused request.
  if (form.gaps.length > EXAM_ROUTINE_MAX_GAP_RULES) out.push('gapsTooMany');
  if (form.together.length > EXAM_ROUTINE_MAX_TOGETHER_GROUPS) out.push('togetherTooMany');
  if (groups.some((g) => g.length > EXAM_ROUTINE_MAX_TOGETHER_PAPERS)) {
    out.push('togetherTooManyPapers');
  }
  return out;
}

function toRules(form: RulesForm): ExamRoutineRulesInput {
  return {
    startTimes: [...form.startTimes].sort(),
    papersPerDay: form.papersPerDay,
    gaps: form.gaps.map((g) => ({ paperId: g.paperId, days: g.days })),
    together: form.together.map((g) => g.paperIds.filter(Boolean)),
  };
}

/** Where a draft starts from: the last exam's date sheet (ET-6), or rules. */
type StartFrom = 'pattern' | 'rules';

/** What a preview drafted from, sent again with its version to apply it. */
type Ask =
  { kind: 'rules'; rules: ExamRoutineRulesInput } | { kind: 'pattern'; sourceExamId: string };

/** Papers a preview could not place that block apply (not those the pattern leaves as they are). */
const blocking = (unplaced: ExamRoutineUnplaced[]) =>
  unplaced.filter((u) => u.reason !== 'NOT_IN_PATTERN');

function RoutineSheet({
  exam,
  papers,
  open,
  onOpenChange,
}: {
  exam: ExamDetail;
  papers: Map<string, PaperName>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('exams.setupPanel.routine');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const explain = useExamError();
  // ET-6: the exams whose date sheet this one can start from, read when the sheet opens.
  const sourcesQ = useExamQuery<ExamRoutinePatternSources>(
    open ? `/exams/${exam.id}/routine/pattern-sources` : null,
  );
  const list = sourcesQ.data?.sources ?? [];
  const defaultId = sourcesQ.data?.defaultId ?? null;
  const [startFrom, setStartFrom] = useState<StartFrom | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  // The last exam is chosen when there is a default; with no exam to start from, only rules.
  const mode: StartFrom =
    list.length === 0 ? 'rules' : (startFrom ?? (defaultId ? 'pattern' : 'rules'));
  const picked = list.find((x) => x.id === sourceId) ?? null;
  const source = picked ?? list.find((x) => x.id === defaultId) ?? list[0] ?? null;
  // The rules start from the chosen exam's start times until they are changed.
  const [edited, setFormState] = useState<RulesForm | null>(null);
  const timesFrom = picked ?? list.find((x) => x.id === defaultId);
  const form: RulesForm = edited ?? {
    ...INITIAL,
    startTimes: timesFrom?.startTimes.length ? timesFrom.startTimes : INITIAL.startTimes,
  };
  const [shown, setShown] = useState<{ ask: Ask; preview: ExamRoutinePreview } | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Bumped by every change to the rules and by closing: a preview answered after that is dropped,
  // so what is shown (and applied) is always the current rules' draft.
  const round = useRef(0);
  const maxDays = formatCount(EXAM_ROUTINE_MAX_WINDOW_DAYS, locale);
  const limits = {
    gaps: formatCount(EXAM_ROUTINE_MAX_GAP_RULES, locale),
    groups: formatCount(EXAM_ROUTINE_MAX_TOGETHER_GROUPS, locale),
    papers: formatCount(EXAM_ROUTINE_MAX_TOGETHER_PAPERS, locale),
  };
  const paperNames = (ids: string[]) =>
    ids
      .map((id) => papers.get(id))
      .filter((p): p is PaperName => !!p)
      .map((p) => `${p.className} · ${p.subjectName}`)
      .join(', ');
  const errors: Record<string, string | ((e: ApiError) => string)> = {
    SOURCE_NOT_FOUND: t('errors.SOURCE_NOT_FOUND'),
    SAME_EXAM: t('errors.SAME_EXAM'),
    NO_PATTERN: t('errors.NO_PATTERN'),
    PATTERN_TOO_LONG: t('errors.PATTERN_TOO_LONG', { days: maxDays }),
    PREVIEW_CHANGED: t('errors.PREVIEW_CHANGED'),
    ROUTINE_INCOMPLETE: t('errors.ROUTINE_INCOMPLETE'),
    MARKS_EXIST: (e) => {
      const ids = (e.body as { examSubjectIds?: string[] } | undefined)?.examSubjectIds ?? [];
      return t('errors.MARKS_EXIST', { papers: paperNames(ids), n: ids.length });
    },
    ARCHIVED: t('errors.ARCHIVED'),
    UNKNOWN_PAPER: t('errors.UNKNOWN_PAPER'),
    TOGETHER_SAME_CLASS: t('errors.TOGETHER_SAME_CLASS'),
    WINDOW_TOO_LONG: t('errors.WINDOW_TOO_LONG', { days: maxDays }),
  };
  const drop = () => {
    round.current += 1;
    setShown(null);
    setConfirming(false);
  };
  /** Any change to the rules drops the preview: apply only ever sends what was shown. */
  const setForm = (next: RulesForm) => {
    setFormState(next);
    drop();
  };
  /** Closing drops the preview too; the rules stay for the next time. */
  const setOpen = (next: boolean) => {
    if (!next) drop();
    onOpenChange(next);
  };
  /** Another start (the last exam or rules, or another exam): the preview goes. */
  const choose = (next: { startFrom?: StartFrom; sourceId?: string }) => {
    if (next.startFrom) setStartFrom(next.startFrom);
    if (next.sourceId) setSourceId(next.sourceId);
    drop();
  };
  const preview = useMutation({
    mutationFn: (v: { ask: Ask; round: number }) =>
      v.ask.kind === 'rules'
        ? client.api<ExamRoutinePreview>(`/exams/${exam.id}/routine/preview`, {
            method: 'POST',
            json: v.ask.rules,
          })
        : client.api<ExamRoutinePreview>(`/exams/${exam.id}/routine/pattern/preview`, {
            method: 'POST',
            json: { sourceExamId: v.ask.sourceExamId },
          }),
    onSuccess: (out, v) => {
      if (v.round !== round.current) return;
      setShown({ ask: v.ask, preview: out });
      setConfirming(false);
    },
    onError: (e) => {
      const entry = e instanceof ApiError && e.code ? errors[e.code] : undefined;
      const own = typeof entry === 'function' ? entry(e as ApiError) : entry;
      toast.error(own ?? explain(e));
    },
  });
  const apply = useExamMutation(
    ({ ask, version }: { ask: Ask; version: string }) =>
      ask.kind === 'rules'
        ? client.api(`/exams/${exam.id}/routine/apply`, {
            method: 'POST',
            json: { rules: ask.rules, version },
          })
        : client.api(`/exams/${exam.id}/routine/pattern/apply`, {
            method: 'POST',
            json: { sourceExamId: ask.sourceExamId, version },
          }),
    {
      success: t('applied'),
      errors,
      onSuccess: () => setOpen(false),
      onError: (e) => {
        // The exam moved on (or marks came in since): what was shown is no longer what would be
        // written, so a fresh preview is needed.
        if (e instanceof ApiError && (e.code === 'PREVIEW_CHANGED' || e.code === 'MARKS_EXIST')) {
          setShown(null);
        }
        setConfirming(false);
      },
    },
  );

  const options = [...papers.entries()].map(([value, p]) => ({
    value,
    label: `${p.className} · ${p.subjectName}`,
  }));
  const found = mode === 'rules' ? problems(form, papers) : [];
  const tooLong = examRoutineWindowTooLong(exam.startsOn, exam.endsOn);
  const result = shown?.preview;
  // Why apply would be refused, as the preview already shows.
  const blocked = !result
    ? null
    : blocking(result.unplaced).length > 0
      ? t('applyBlocked.unplaced')
      : result.withMarks.length > 0
        ? t('applyBlocked.withMarks')
        : null;
  const canApply = !!result && !blocked && !apply.isPending;
  const doApply = () => {
    if (!shown) return;
    if (shown.preview.replaces > 0 && !confirming) {
      setConfirming(true);
      return;
    }
    apply.mutate({ ask: shown.ask, version: shown.preview.version });
  };
  const ask = (): Ask | null =>
    mode === 'rules'
      ? { kind: 'rules', rules: toRules(form) }
      : source
        ? { kind: 'pattern', sourceExamId: source.id }
        : null;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side="right"
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        data-testid="routine-sheet"
      >
        <SheetHeader className="pe-12">
          <SheetTitle className="text-lg">{t('sheetTitle')}</SheetTitle>
          <SheetDescription>{t('sheetHint')}</SheetDescription>
        </SheetHeader>
        <div className="flex min-w-0 flex-col gap-5 px-4 pb-6">
          {sourcesQ.isLoading ? (
            <Skeleton className="h-24 rounded-lg" />
          ) : sourcesQ.error ? (
            <LoadError error={sourcesQ.error} onRetry={() => void sourcesQ.refetch()} />
          ) : (
            list.length > 0 && (
              <div className="flex min-w-0 flex-col gap-2">
                <span className="font-medium" aria-hidden>
                  {t('startFrom')}
                </span>
                <SegmentedControl<StartFrom>
                  value={mode}
                  onChange={(v) => choose({ startFrom: v })}
                  label={t('startFrom')}
                  options={[
                    { value: 'pattern', label: t('fromPattern') },
                    { value: 'rules', label: t('fromRules') },
                  ]}
                  className="self-start"
                  testId="routine-start-from"
                />
              </div>
            )
          )}

          {mode === 'pattern' && source && (
            <PatternSource
              source={source}
              list={list}
              academicYearId={exam.academicYearId}
              picking={picking}
              onPicking={setPicking}
              onPick={(id) => {
                choose({ sourceId: id });
                setPicking(false);
              }}
            />
          )}

          {mode === 'rules' && !sourcesQ.isLoading && (
            <>
              <Block title={t('startTimes')} hint={t('startTimesHint')}>
                {form.startTimes.map((time, i) => (
                  <div key={i} className="flex items-end gap-2">
                    <TextField
                      id={`routine-time-${i}`}
                      label={t('startTime', { n: formatCount(i + 1, locale) })}
                      type="time"
                      value={time}
                      onChange={(v) =>
                        setForm({
                          ...form,
                          startTimes: form.startTimes.map((x, j) => (j === i ? v : x)),
                        })
                      }
                      className="flex-1"
                    />
                    {form.startTimes.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('removeStartTime', { n: formatCount(i + 1, locale) })}
                        onClick={() =>
                          setForm({
                            ...form,
                            startTimes: form.startTimes.filter((_, j) => j !== i),
                          })
                        }
                      >
                        <XIcon aria-hidden />
                      </Button>
                    )}
                  </div>
                ))}
                {form.startTimes.length < EXAM_ROUTINE_MAX_START_TIMES && (
                  <AddButton
                    onClick={() => setForm({ ...form, startTimes: [...form.startTimes, ''] })}
                    testId="routine-add-time"
                  >
                    {t('addStartTime')}
                  </AddButton>
                )}
              </Block>

              <SelectField
                id="routine-per-day"
                label={t('papersPerDay')}
                hint={t('papersPerDayHint')}
                value={String(form.papersPerDay)}
                onChange={(v) => setForm({ ...form, papersPerDay: Number(v) })}
                options={Array.from({ length: EXAM_ROUTINE_MAX_PAPERS_PER_DAY }, (_, i) => ({
                  value: String(i + 1),
                  label: t('papersPerDayOption', { count: formatCount(i + 1, locale) }),
                }))}
              />

              <Block title={t('gaps')} hint={t('gapsHint')}>
                {form.gaps.map((g, i) => (
                  <div
                    key={g.key}
                    className="flex flex-col gap-2 rounded-lg border p-3"
                    data-testid="routine-gap"
                  >
                    <SelectField
                      id={`routine-gap-paper-${g.key}`}
                      label={t('gapPaper')}
                      value={g.paperId}
                      placeholder={t('choosePaper')}
                      options={options}
                      onChange={(v) =>
                        setForm({
                          ...form,
                          gaps: form.gaps.map((x, j) => (j === i ? { ...x, paperId: v } : x)),
                        })
                      }
                    />
                    <div className="flex items-end gap-2">
                      <SelectField
                        id={`routine-gap-days-${g.key}`}
                        label={t('gapDays')}
                        value={String(g.days)}
                        options={Array.from({ length: EXAM_ROUTINE_MAX_GAP_DAYS }, (_, d) => ({
                          value: String(d + 1),
                          label: t('gapDaysOption', {
                            count: formatCount(d + 1, locale),
                            n: d + 1,
                          }),
                        }))}
                        onChange={(v) =>
                          setForm({
                            ...form,
                            gaps: form.gaps.map((x, j) =>
                              j === i ? { ...x, days: Number(v) } : x,
                            ),
                          })
                        }
                        className="flex-1"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('removeGap')}
                        onClick={() =>
                          setForm({ ...form, gaps: form.gaps.filter((_, j) => j !== i) })
                        }
                      >
                        <XIcon aria-hidden />
                      </Button>
                    </div>
                  </div>
                ))}
                <AddButton
                  onClick={() =>
                    setForm({
                      ...form,
                      gaps: [...form.gaps, { key: nextKey++, paperId: '', days: 1 }],
                    })
                  }
                  testId="routine-add-gap"
                >
                  {t('addGap')}
                </AddButton>
              </Block>

              <Block title={t('together')} hint={t('togetherHint')}>
                {form.together.map((g, i) => (
                  <fieldset
                    key={g.key}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border p-3"
                    data-testid="routine-together"
                  >
                    <legend className="px-1 text-sm font-medium">
                      {t('togetherGroup', { n: formatCount(i + 1, locale) })}
                    </legend>
                    {g.paperIds.map((paperId, k) => (
                      <div key={k} className="flex items-end gap-2">
                        <SelectField
                          id={`routine-together-${g.key}-${k}`}
                          label={t('togetherPaper', { n: formatCount(k + 1, locale) })}
                          value={paperId}
                          placeholder={t('choosePaper')}
                          options={options}
                          onChange={(v) =>
                            setForm({
                              ...form,
                              together: form.together.map((x, j) =>
                                j === i
                                  ? { ...x, paperIds: x.paperIds.map((y, m) => (m === k ? v : y)) }
                                  : x,
                              ),
                            })
                          }
                          className="flex-1"
                        />
                        {g.paperIds.length > 2 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t('removeTogetherPaper', { n: formatCount(k + 1, locale) })}
                            onClick={() =>
                              setForm({
                                ...form,
                                together: form.together.map((x, j) =>
                                  j === i
                                    ? { ...x, paperIds: x.paperIds.filter((_, m) => m !== k) }
                                    : x,
                                ),
                              })
                            }
                          >
                            <XIcon aria-hidden />
                          </Button>
                        )}
                      </div>
                    ))}
                    <div className="flex flex-wrap gap-2">
                      {g.paperIds.length < exam.classes.length && (
                        <AddButton
                          onClick={() =>
                            setForm({
                              ...form,
                              together: form.together.map((x, j) =>
                                j === i ? { ...x, paperIds: [...x.paperIds, ''] } : x,
                              ),
                            })
                          }
                        >
                          {t('addTogetherPaper')}
                        </AddButton>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          setForm({ ...form, together: form.together.filter((_, j) => j !== i) })
                        }
                      >
                        <XIcon aria-hidden />
                        {t('removeTogether')}
                      </Button>
                    </div>
                  </fieldset>
                ))}
                {exam.classes.length > 1 && (
                  <AddButton
                    onClick={() =>
                      setForm({
                        ...form,
                        together: [...form.together, { key: nextKey++, paperIds: ['', ''] }],
                      })
                    }
                    testId="routine-add-together"
                  >
                    {t('addTogether')}
                  </AddButton>
                )}
              </Block>
            </>
          )}

          {tooLong && (
            <Alert variant="destructive" data-testid="routine-window-too-long">
              <TriangleAlertIcon aria-hidden />
              <AlertDescription>{t('errors.WINDOW_TOO_LONG', { days: maxDays })}</AlertDescription>
            </Alert>
          )}

          {found.length > 0 && (
            <ul className="text-destructive flex flex-col gap-1 text-sm" role="alert">
              {found.map((p) => (
                <li key={p}>{t(`problem.${p}`, limits)}</li>
              ))}
            </ul>
          )}

          <Button
            type="button"
            variant={result ? 'outline' : 'default'}
            disabled={tooLong || found.length > 0 || preview.isPending || sourcesQ.isLoading}
            onClick={() => {
              const next = ask();
              if (next) preview.mutate({ ask: next, round: round.current });
            }}
            data-testid="routine-preview"
          >
            <EyeIcon aria-hidden />
            {t('preview')}
          </Button>

          {result && <PreviewResult exam={exam} papers={papers} preview={result} />}

          {result && (
            <div className="flex flex-col gap-3 border-t pt-4">
              {confirming && (
                <Alert data-testid="routine-confirm">
                  <TriangleAlertIcon aria-hidden />
                  <AlertTitle>{t('confirmTitle')}</AlertTitle>
                  <AlertDescription>
                    {t('replaces', {
                      count: formatCount(result.replaces, locale),
                      n: result.replaces,
                    })}
                  </AlertDescription>
                </Alert>
              )}
              {blocked && (
                <p className="text-destructive text-sm" data-testid="routine-apply-blocked">
                  {blocked}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {confirming && (
                  <Button type="button" variant="outline" onClick={() => setConfirming(false)}>
                    {t('cancel')}
                  </Button>
                )}
                <Button
                  type="button"
                  disabled={!canApply}
                  onClick={doApply}
                  data-testid="routine-apply"
                  className="flex-1"
                >
                  <CalendarCogIcon aria-hidden />
                  {confirming ? t('applyConfirm') : t('apply')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Block({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 className="font-medium">{title}</h3>
        <p className="text-muted-foreground text-sm">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function AddButton({
  onClick,
  testId,
  children,
}: {
  onClick: () => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={onClick}
      data-testid={testId}
      className="self-start"
    >
      <PlusIcon aria-hidden />
      {children}
    </Button>
  );
}

/** ET-6: the exam whose date sheet the draft starts from, and a picker for another. */
function PatternSource({
  source,
  list,
  academicYearId,
  picking,
  onPicking,
  onPick,
}: {
  source: ExamRoutinePatternSource;
  list: ExamRoutinePatternSource[];
  /** This exam's year: a source of another year names its year. */
  academicYearId: string;
  picking: boolean;
  onPicking: (picking: boolean) => void;
  onPick: (id: string) => void;
}) {
  const t = useTranslations('exams.setupPanel.routine');
  const locale = useLocale() as Locale;
  const name = useName();
  // "১ – ১১ নভে, ২০২৬": the first day's year only when it differs from the last's.
  const days = (x: ExamRoutinePatternSource) =>
    x.firstDay === x.lastDay
      ? formatDate(x.firstDay, locale)
      : `${
          x.firstDay.slice(0, 4) === x.lastDay.slice(0, 4)
            ? formatDayMonth(x.firstDay, locale)
            : formatDate(x.firstDay, locale)
        } – ${formatDate(x.lastDay, locale)}`;
  const line = (x: ExamRoutinePatternSource) =>
    x.academicYear.id === academicYearId ? days(x) : `${x.academicYear.name} · ${days(x)}`;
  return (
    <section className="flex min-w-0 flex-col gap-3" data-testid="routine-pattern">
      <div className="flex flex-col gap-0.5">
        <h3 className="font-medium">{t('patternTitle')}</h3>
        <p className="text-muted-foreground text-sm">{t('patternHint')}</p>
      </div>
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-3"
        data-testid="routine-source"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium break-words" data-testid="routine-source-name">
            {name(source)}
          </span>
          <span className="text-muted-foreground text-sm">
            {t('sourceLine', {
              days: line(source),
              matched: formatCount(source.matched, locale),
            })}
          </span>
        </div>
        {list.length > 1 && (
          <Button
            type="button"
            variant="outline"
            aria-expanded={picking}
            aria-controls="routine-source-pick"
            onClick={() => onPicking(!picking)}
            data-testid="routine-source-change"
          >
            <ArrowLeftRightIcon aria-hidden />
            {t('changeSource')}
          </Button>
        )}
      </div>
      {picking && (
        <SelectField
          id="routine-source-pick"
          label={t('pickSource')}
          value={source.id}
          options={list.map((x) => ({
            value: x.id,
            label: `${name(x)} · ${line(x)}`,
          }))}
          onChange={onPick}
        />
      )}
    </section>
  );
}

/** The draft: what could not be placed and why, its conflicts, and each class's date sheet. */
function PreviewResult({
  exam,
  papers,
  preview,
}: {
  exam: ExamDetail;
  papers: Map<string, PaperName>;
  preview: ExamRoutinePreview;
}) {
  const t = useTranslations('exams.setupPanel.routine');
  const locale = useLocale() as Locale;
  const name = useName();
  const when = useWhen();
  const left = blocking(preview.unplaced);
  const kept = preview.unplaced.filter((u) => u.reason === 'NOT_IN_PATTERN');
  return (
    <div className="flex min-w-0 flex-col gap-4" aria-live="polite" data-testid="routine-result">
      <p className="text-sm font-medium" data-testid="routine-summary">
        {t('summary', {
          days: formatCount(preview.examDays.length, locale),
          n: preview.examDays.length,
          placed: formatCount(preview.slots.length, locale),
          total: formatCount(papers.size, locale),
        })}
      </p>
      {left.length > 0 && (
        <Alert variant="destructive" data-testid="routine-unplaced">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{t('unplacedTitle')}</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {left.map((u) => {
                const p = papers.get(u.paperId);
                return (
                  <li key={u.paperId}>
                    {t('unplacedLine', {
                      class: p?.className ?? '',
                      subject: p?.subjectName ?? '',
                      reason: t(`reason.${u.reason}`),
                    })}
                  </li>
                );
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {kept.length > 0 && (
        <Alert data-testid="routine-not-in-pattern">
          <InfoIcon aria-hidden />
          <AlertTitle>{t('notInPatternTitle')}</AlertTitle>
          <AlertDescription>
            <p>{t('notInPatternHint')}</p>
            <ul className="flex flex-col gap-1">
              {kept.map((u) => {
                const p = papers.get(u.paperId);
                return (
                  <li key={u.paperId}>
                    {t('keptLine', {
                      class: p?.className ?? '',
                      subject: p?.subjectName ?? '',
                      when: p?.examDate ? when(p.examDate, p.startTime) : t('keptNoDate'),
                    })}
                  </li>
                );
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {preview.withMarks.length > 0 && (
        <Alert variant="destructive" data-testid="routine-with-marks">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{t('withMarksTitle')}</AlertTitle>
          <AlertDescription>
            <p>{t('withMarksHint')}</p>
            <ul className="flex flex-col gap-1">
              {preview.withMarks.map((id) => {
                const p = papers.get(id);
                return (
                  <li key={id}>
                    {p?.className} · {p?.subjectName}
                  </li>
                );
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {preview.conflicts.length > 0 && (
        <ConflictList
          conflicts={preview.conflicts}
          papers={papers}
          testId="routine-draft-conflicts"
        />
      )}
      {preview.replaces > 0 && (
        <p className="text-muted-foreground text-sm" data-testid="routine-replaces">
          {t('replaces', { count: formatCount(preview.replaces, locale), n: preview.replaces })}
        </p>
      )}
      {exam.classes.map((c) => {
        const slots = preview.slots.filter((s) => papers.get(s.paperId)?.examClassId === c.id);
        if (slots.length === 0) return null;
        return (
          <section key={c.id} className="flex min-w-0 flex-col gap-2" data-testid="routine-class">
            <h3 className="font-semibold">{name(c.classLevel)}</h3>
            <ol className="divide-y rounded-lg border">
              {slots.map((s) => (
                <li
                  key={s.paperId}
                  className="flex flex-col gap-0.5 px-3 py-2"
                  data-testid="routine-row"
                >
                  <span className="text-muted-foreground text-sm">
                    {when(s.date, s.startTime, 'full')}
                  </span>
                  <span className="font-medium break-words">
                    {papers.get(s.paperId)?.subjectName}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
