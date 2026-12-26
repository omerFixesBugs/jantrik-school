'use client';

import {
  PAPER_SECTION_OF_PART,
  PAPER_SET_CODES,
  QUESTION_PAPER_LANGUAGES,
  QUESTION_PAPER_LIMITS,
  formatCount,
  toAsciiDigits,
  type CreateQuestionPaperInput,
  type PaperPartView,
  type QuestionPaperLanguage,
  type QuestionPaperOverview,
  type QuestionPaperStatus,
  type QuestionPaperView,
} from '@jantrik/shared';
import { FileTextIcon, LockIcon, PencilLineIcon, PlusIcon, ScanLineIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState } from '@/components/fees/setup/kit';
import { Field, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamMutation, useExamQuery, useExamRoles } from '@/lib/exams/api';
import { ExamDialog, LoadError, useExamLine, useName } from './kit';

// Question papers (phase 2 item 2b, /exams/papers): an exam's classes and the subjects the caller
// builds papers for (a teacher's own, P2-2.13), each with its papers and "New paper". Staff only.

/** The builder's address: the exam subject travels in the query (the API's path needs it). */
export const paperHref = (examId: string, examSubjectId: string, paperId: string) =>
  `/exams/${examId}/papers/${paperId}?subject=${examSubjectId}`;

/** The paper's state in words with an icon (never colour alone). */
export function PaperStatusPill({ status }: { status: QuestionPaperStatus }) {
  const t = useTranslations('exams.papers.status');
  return status === 'LOCKED' ? (
    <Pill tone="neutral">
      <LockIcon aria-hidden className="size-3.5" />
      {t('LOCKED')}
    </Pill>
  ) : (
    <Pill tone="warning">
      <PencilLineIcon aria-hidden className="size-3.5" />
      {t('DRAFT')}
    </Pill>
  );
}

/** "সৃজনশীল ৭০ · বহুনির্বাচনি ৩০": the parts a paper can cover, with their full marks. */
export function usePartsLine() {
  const name = useName();
  const locale = useLocale() as Locale;
  return (parts: readonly PaperPartView[]) =>
    parts.map((p) => `${name(p)} ${formatCount(p.fullMarks, locale)}`).join(' · ');
}

export function QuestionPapers() {
  const t = useTranslations('exams.papers');
  const name = useName();
  const examLine = useExamLine();
  const partsLine = usePartsLine();
  const router = useRouter();
  const params = useSearchParams();
  const { isAdmin } = useExamRoles();
  const overview = useExamQuery<QuestionPaperOverview>('/exams/papers');
  const exams = overview.data?.exams ?? [];
  const exam = exams.find((e) => e.id === params.get('exam')) ?? exams[0] ?? null;
  const [creating, setCreating] = useState<{
    examSubjectId: string;
    parts: PaperPartView[];
    title: string;
  } | null>(null);

  if (overview.isLoading) return <Skeleton className="h-40 rounded-xl" />;
  if (overview.error)
    return <LoadError error={overview.error} onRetry={() => void overview.refetch()} />;
  if (!exam)
    return (
      <EmptyState
        icon={FileTextIcon}
        title={t('empty.title')}
        text={isAdmin ? t('empty.adminText') : t('empty.teacherText')}
        testId="papers-empty"
      />
    );
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard id="papers-pick" title={t('title')} hint={t('hint')}>
        <SelectField
          id="papers-exam"
          label={t('examLabel')}
          value={exam.id}
          onChange={(id) => router.replace(`/exams/papers?exam=${id}`, { scroll: false })}
          options={exams.map((e) => ({ value: e.id, label: `${name(e)} · ${examLine(e)}` }))}
          className="max-w-xl"
        />
      </SectionCard>
      {exam.classes.map((c) => (
        <SectionCard key={c.id} id={`papers-class-${c.id}`} title={name(c)}>
          <ul className="flex flex-col divide-y">
            {c.subjects.map((s) => (
              <li
                key={s.examSubjectId}
                className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start"
                data-testid="papers-subject"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <p className="font-medium">{name(s.subject)}</p>
                  <p className="text-muted-foreground text-sm">
                    {s.parts.length > 0 ? partsLine(s.parts) : t('noParts')}
                  </p>
                  {s.papers.length > 0 && (
                    <ul className="mt-1 flex flex-col gap-1.5">
                      {s.papers.map((p) => (
                        <li key={p.id} className="flex flex-wrap items-center gap-2">
                          <Link
                            href={paperHref(exam.id, s.examSubjectId, p.id)}
                            className="text-primary-ink inline-flex min-h-(--control-h) items-center font-medium break-words underline-offset-4 hover:underline"
                            data-testid="papers-paper"
                          >
                            {p.title}
                          </Link>
                          <PaperStatusPill status={p.status} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {s.parts.some((p) => p.kind === 'MCQ') && (
                  // OMR sheets (exam tools part 3a): the MCQ part's keys, results and print.
                  <ButtonLink
                    href={`/exams/${exam.id}/omr?subject=${s.examSubjectId}`}
                    variant="outline"
                    size="sm"
                    className="self-start"
                    data-testid="papers-omr"
                  >
                    <ScanLineIcon aria-hidden />
                    {t('omr')}
                  </ButtonLink>
                )}
                {s.parts.length > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() =>
                      setCreating({
                        examSubjectId: s.examSubjectId,
                        parts: s.parts,
                        title: `${name(exam)} — ${name(s.subject)}`,
                      })
                    }
                    data-testid="papers-new"
                  >
                    <PlusIcon aria-hidden />
                    {t('new')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </SectionCard>
      ))}
      {creating && (
        <PaperDetailsDialog
          examId={exam.id}
          examSubjectId={creating.examSubjectId}
          parts={creating.parts}
          paper={null}
          defaultTitle={creating.title}
          onClose={() => setCreating(null)}
        />
      )}
    </div>
  );
}

const asText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

/** A whole number in a range from what was typed (Bangla digits too); '' is null. */
function wholeNumber(text: string, max: number): number | null | 'bad' {
  const v = toAsciiDigits(text.trim());
  if (v === '') return null;
  if (!/^\d+$/.test(v)) return 'bad';
  const n = Number(v);
  return n >= 1 && n <= max ? n : 'bad';
}

/**
 * A paper's details, new or edited: title, the language its own words print in, the parts it
 * covers (P2-2.14), each section's time, "answer any K" of the CQs, the sets (P2-2.16) and the
 * instructions. A new paper opens in the builder.
 */
export function PaperDetailsDialog({
  examId,
  examSubjectId,
  parts,
  paper,
  defaultTitle,
  onClose,
}: {
  examId: string;
  examSubjectId: string;
  parts: PaperPartView[];
  /** Null: a new paper. */
  paper: QuestionPaperView | null;
  defaultTitle: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.papers.details');
  const name = useName();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { client } = useAuth();
  const mcqParts = parts.filter((p) => PAPER_SECTION_OF_PART[p.kind] === 'MCQ');
  const [title, setTitle] = useState(paper?.title ?? defaultTitle);
  const [language, setLanguage] = useState<QuestionPaperLanguage>(
    paper?.language ?? (locale === 'en' ? 'en' : 'bn'),
  );
  const [covered, setCovered] = useState<string[]>(paper?.coveredParts ?? parts.map((p) => p.key));
  // NCTB's MCQ time: a minute a mark.
  const [mcqMinutes, setMcqMinutes] = useState(
    paper
      ? asText(paper.mcqMinutes)
      : asText(mcqParts.reduce((sum, p) => sum + p.fullMarks, 0) || null),
  );
  const [cqMinutes, setCqMinutes] = useState(asText(paper?.cqMinutes));
  const [answerCount, setAnswerCount] = useState(asText(paper?.cqAnswerCount));
  const [setCount, setSetCount] = useState(String(paper?.setCount ?? PAPER_SET_CODES.length));
  const [instructions, setInstructions] = useState(paper?.instructions ?? '');
  const [tried, setTried] = useState(false);

  const coveredParts = parts.filter((p) => covered.includes(p.key));
  const hasMcq = coveredParts.some((p) => PAPER_SECTION_OF_PART[p.kind] === 'MCQ');
  const hasCq = coveredParts.some((p) => PAPER_SECTION_OF_PART[p.kind] === 'CQ');
  const mcqTime = hasMcq ? wholeNumber(mcqMinutes, QUESTION_PAPER_LIMITS.minutes) : null;
  const cqTime = hasCq ? wholeNumber(cqMinutes, QUESTION_PAPER_LIMITS.minutes) : null;
  const choice = hasCq ? wholeNumber(answerCount, QUESTION_PAPER_LIMITS.answerCount) : null;
  const errors = {
    title: title.trim() === '' ? t('titleRequired') : null,
    covered: covered.length === 0 ? t('coveredRequired') : null,
    mcqMinutes: mcqTime === 'bad' ? t('minutesBad') : null,
    cqMinutes: cqTime === 'bad' ? t('minutesBad') : null,
    answerCount: choice === 'bad' ? t('answerCountBad') : null,
  };
  const valid = Object.values(errors).every((e) => e === null);
  const shown = (e: string | null) => (tried ? e : null);

  const body = (): CreateQuestionPaperInput => ({
    title: title.trim(),
    language,
    coveredParts: parts.map((p) => p.key).filter((k) => covered.includes(k)),
    mcqMinutes: mcqTime === 'bad' ? null : mcqTime,
    cqMinutes: cqTime === 'bad' ? null : cqTime,
    cqAnswerCount: choice === 'bad' ? null : choice,
    setCount: Number(setCount),
    instructions: instructions.trim() === '' ? null : instructions,
  });
  const base = `/exams/${examId}/subjects/${examSubjectId}/papers`;
  const save = useExamMutation(
    (input: CreateQuestionPaperInput) =>
      paper
        ? client.api<QuestionPaperView>(`${base}/${paper.id}`, {
            method: 'PATCH',
            json: { ...input, version: paper.version },
          })
        : client.api<QuestionPaperView>(base, { method: 'POST', json: input }),
    {
      success: paper ? t('saved') : t('created'),
      onSuccess: (out) => {
        onClose();
        if (!paper) router.push(`/exams/${examId}/papers/${out.id}?subject=${examSubjectId}`);
      },
      errors: { STALE: t('stale') },
      refreshOnError: true,
    },
  );

  return (
    <ExamDialog
      onClose={onClose}
      title={paper ? t('editTitle') : t('newTitle')}
      description={t('description')}
      submitLabel={paper ? t('save') : t('create')}
      pending={save.isPending}
      onSubmit={() => {
        setTried(true);
        if (valid) save.mutate(body());
      }}
      testId="paper-details-dialog"
      submitTestId="paper-details-save"
    >
      <TextField
        id="paper-title"
        label={t('title')}
        value={title}
        onChange={setTitle}
        maxLength={QUESTION_PAPER_LIMITS.title}
        error={shown(errors.title)}
        required
      />
      {parts.length > 1 && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium">{t('covered')}</legend>
          {parts.map((p) => (
            <label key={p.key} className="flex min-h-(--control-h) items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="accent-primary size-4"
                checked={covered.includes(p.key)}
                onChange={(e) =>
                  setCovered((c) =>
                    e.target.checked ? [...c, p.key] : c.filter((k) => k !== p.key),
                  )
                }
                data-testid="paper-covered-part"
              />
              {name(p)} ({formatCount(p.fullMarks, locale)})
            </label>
          ))}
          <p className="text-muted-foreground text-sm">{t('coveredHint')}</p>
          {shown(errors.covered) && (
            <p className="text-destructive text-sm" role="alert">
              {errors.covered}
            </p>
          )}
        </fieldset>
      )}
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        {hasMcq && (
          <TextField
            id="paper-mcq-minutes"
            label={t('mcqMinutes')}
            value={mcqMinutes}
            onChange={setMcqMinutes}
            inputMode="numeric"
            hint={t('minutesHint')}
            error={shown(errors.mcqMinutes)}
          />
        )}
        {hasCq && (
          <TextField
            id="paper-cq-minutes"
            label={t('cqMinutes')}
            value={cqMinutes}
            onChange={setCqMinutes}
            inputMode="numeric"
            hint={t('minutesHint')}
            error={shown(errors.cqMinutes)}
          />
        )}
        {hasCq && (
          <TextField
            id="paper-answer-count"
            label={t('answerCount')}
            value={answerCount}
            onChange={setAnswerCount}
            inputMode="numeric"
            hint={t('answerCountHint')}
            error={shown(errors.answerCount)}
          />
        )}
        <SelectField
          id="paper-language"
          label={t('language')}
          value={language}
          onChange={(v) => setLanguage(v as QuestionPaperLanguage)}
          options={QUESTION_PAPER_LANGUAGES.map((l) => ({ value: l, label: t(`languages.${l}`) }))}
          hint={t('languageHint')}
        />
        {hasMcq && (
          <SelectField
            id="paper-set-count"
            label={t('setCount')}
            value={setCount}
            onChange={setSetCount}
            options={PAPER_SET_CODES.map((_, i) => ({
              value: String(i + 1),
              label: t('setCountOption', {
                n: i + 1,
                sets: PAPER_SET_CODES.slice(0, i + 1).join(', '),
              }),
            }))}
            hint={t('setCountHint')}
          />
        )}
      </div>
      <Field id="paper-instructions" label={t('instructions')} hint={t('instructionsHint')}>
        <textarea
          id="paper-instructions"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          rows={3}
          maxLength={QUESTION_PAPER_LIMITS.instructions}
          className="border-input bg-card placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/40 min-h-20 w-full min-w-0 rounded-md border px-3 py-2 text-(length:--input-fs) outline-none focus-visible:ring-3"
          aria-describedby="paper-instructions-hint"
          lang={language}
        />
      </Field>
    </ExamDialog>
  );
}
