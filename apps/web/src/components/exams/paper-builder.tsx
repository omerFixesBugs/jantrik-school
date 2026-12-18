'use client';

import {
  PAPER_SET_CODES,
  QUESTION_DIFFICULTIES,
  QUESTION_LIMITS,
  QUESTION_PAPER_LIMITS,
  formatCount,
  formatDate,
  paperCheck,
  questionDir,
  toAsciiDigits,
  type DrawnQuestions,
  type PaperCheck,
  type PaperQuestion,
  type QuestionChapters,
  type QuestionDifficulty,
  type QuestionKind,
  type QuestionList,
  type QuestionPaperView,
  type QuestionView,
} from '@jantrik/shared';
import { useMutation } from '@tanstack/react-query';
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DicesIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  PrinterIcon,
  SearchIcon,
  Trash2Icon,
  UnlockIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState } from '@/components/fees/setup/kit';
import { Field, SectionCard, SelectField, ToggleField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamError, useExamMutation, useExamQuery, useExamRoles } from '@/lib/exams/api';
import {
  addQuestions,
  changed,
  draftFrom,
  itemsBody,
  moveQuestion,
  parseMarks,
  removeQuestion,
  section,
  setMarks,
  type DraftItem,
} from '@/lib/exams/paper-draft';
import { useDebounced } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { ExamDialog, LoadError, useName } from './kit';
import { PaperDetailsDialog, PaperStatusPill, usePartsLine } from './question-papers';

// The paper builder (phase 2 item 2b, /exams/[id]/papers/[paperId]?subject=): the bank with its
// filters and "random N from chapters x to y" beside the paper (MCQs then CQs, each one's marks,
// the totals and what is missing, P2-2.15); two steps on a phone. OWNER/ADMIN lock a paper that
// fits (P2-2.17) and unlock it before the exam (P2-2.18); a locked paper prints.

export function PaperBuilderScreen() {
  const { id: examId, paperId } = useParams<{ id: string; paperId: string }>();
  const examSubjectId = useSearchParams().get('subject');
  const path = examSubjectId
    ? `/exams/${examId}/subjects/${examSubjectId}/papers/${paperId}`
    : null;
  const paper = useExamQuery<QuestionPaperView>(path);
  if (!path || paper.error)
    return <LoadError error={paper.error} onRetry={() => void paper.refetch()} />;
  if (!paper.data) return <Skeleton className="h-96 rounded-xl" />;
  return <PaperBuilder view={paper.data} path={path} />;
}

function PaperBuilder({ view, path }: { view: QuestionPaperView; path: string }) {
  const t = useTranslations('exams.papers');
  const name = useName();
  const partsLine = usePartsLine();
  const locale = useLocale() as Locale;
  const router = useRouter();
  const { client } = useAuth();
  const { isAdmin } = useExamRoles();
  const es = view.examSubject;
  // The list while it is edited, with the version it started from (the save sends that one, so
  // a list another person saved meanwhile is never overwritten); null shows the saved one.
  const [draft, setDraft] = useState<{ version: number; items: DraftItem[] } | null>(null);
  // A new key for the marks fields when the list is reset (saved, undone or refreshed).
  const [round, setRound] = useState(0);
  const [step, setStep] = useState<'bank' | 'paper'>('paper');
  const [dialog, setDialog] = useState<'details' | 'lock' | 'unlock' | 'delete' | null>(null);
  const items = draft?.items ?? draftFrom(view.items);
  const dirty = draft !== null && changed(draft.items, view.items);
  const check = paperCheck({
    parts: es.parts,
    covered: view.coveredParts,
    items: items.map((i) => ({
      section: i.question.kind,
      marks: i.marks ?? 0,
      partsMarks: i.question.kind === 'CQ' ? i.question.marks : null,
    })),
    cqAnswerCount: view.cqAnswerCount,
  });
  const reset = () => {
    setDraft(null);
    setRound((r) => r + 1);
  };
  const edit = (next: DraftItem[]) =>
    setDraft({ version: draft?.version ?? view.version, items: next });

  const save = useExamMutation(
    (body: { questionId: string; marks: number }[]) =>
      client.api<QuestionPaperView>(`${path}/items`, {
        method: 'PUT',
        json: { version: draft?.version ?? view.version, items: body },
      }),
    {
      success: t('builder.saved'),
      onSuccess: reset,
      errors: {
        STALE: t('builder.stale'),
        ARCHIVED_QUESTION: t('builder.archivedQuestion'),
        WRONG_SUBJECT: t('builder.wrongSubject'),
      },
      // Another person's save: their list is shown (this one's changes are dropped, as the
      // message says).
      refreshOnError: true,
      onError: (e) => {
        if ((e as { code?: string }).code === 'STALE') reset();
      },
    },
  );
  const body = itemsBody(items);
  const back = `/exams/papers?exam=${view.examId}`;

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Link
        href={back}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 self-start text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('builder.back')}
      </Link>
      <SectionCard
        id="paper-head"
        title={view.title}
        hint={`${name(es.exam)} · ${name(es.classLevel)} · ${name(es.subject)}`}
        actions={
          <>
            {view.can.edit && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDialog('details')}
                data-testid="paper-details"
              >
                <PencilIcon aria-hidden />
                {t('builder.details')}
              </Button>
            )}
            {view.can.print && (
              <ButtonLink
                size="sm"
                variant="outline"
                href={`/exams/${view.examId}/papers/${view.id}/print?subject=${view.examSubjectId}`}
                data-testid="paper-print-link"
              >
                <PrinterIcon aria-hidden />
                {t('builder.print')}
              </ButtonLink>
            )}
            {isAdmin && view.status === 'DRAFT' && (
              <Button
                size="sm"
                onClick={() => setDialog('lock')}
                disabled={!view.can.lock || dirty}
                data-testid="paper-lock"
              >
                <LockIcon aria-hidden />
                {t('builder.lock')}
              </Button>
            )}
            {view.can.unlock && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDialog('unlock')}
                data-testid="paper-unlock"
              >
                <UnlockIcon aria-hidden />
                {t('builder.unlock')}
              </Button>
            )}
            {view.can.delete && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDialog('delete')}
                data-testid="paper-delete"
              >
                <Trash2Icon aria-hidden />
                {t('builder.delete')}
              </Button>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <PaperStatusPill status={view.status} />
          <span className="text-muted-foreground">
            {partsLine(es.parts.filter((p) => view.coveredParts.includes(p.key)))}
          </span>
          {view.status === 'LOCKED' && view.lockedAt && (
            <span className="text-muted-foreground" data-testid="paper-locked-line">
              {t('builder.lockedLine', {
                name: view.lockedBy?.name ?? '',
                date: formatDate(view.lockedAt.slice(0, 10), locale),
                sets: view.sets.join(', '),
              })}
            </span>
          )}
        </div>
        {view.status === 'LOCKED' && isAdmin && !view.can.unlock && (
          <p className="text-muted-foreground text-sm">{t('builder.examStarted')}</p>
        )}
        {view.status === 'LOCKED' && !view.check.ready && (
          <p
            className="text-warning flex items-start gap-1.5 text-sm"
            data-testid="paper-parts-changed"
          >
            <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {t('builder.partsChanged')}
          </p>
        )}
        {view.status === 'DRAFT' && !isAdmin && check.ready && !dirty && (
          <p className="text-success text-sm" data-testid="paper-ready-teacher">
            {t('builder.readyTeacher')}
          </p>
        )}
        {isAdmin && view.status === 'DRAFT' && dirty && (
          <p className="text-muted-foreground text-sm">{t('builder.saveBeforeLock')}</p>
        )}
      </SectionCard>

      {view.can.edit && (
        <SegmentedControl<'bank' | 'paper'>
          label={t('builder.steps')}
          value={step}
          onChange={setStep}
          options={[
            { value: 'bank', label: t('builder.stepBank') },
            {
              value: 'paper',
              label: t('builder.stepPaper', {
                count: formatCount(items.length, locale),
              }),
            },
          ]}
          className="w-fit lg:hidden"
          testId="paper-steps"
        />
      )}

      <div
        className={cn(
          'grid gap-(--gap)',
          view.can.edit && 'lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]',
        )}
      >
        {view.can.edit && (
          <div className={cn(step !== 'bank' && 'max-lg:hidden')}>
            <BankPanel
              view={view}
              items={items}
              onAdd={(qs) => {
                edit(addQuestions(items, qs));
              }}
            />
          </div>
        )}
        <div className={cn(view.can.edit && step !== 'paper' && 'max-lg:hidden')}>
          <SectionCard
            id="paper-items"
            title={t('builder.paperTitle')}
            actions={
              view.can.edit && (
                <>
                  {dirty && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={reset}
                      disabled={save.isPending}
                      data-testid="paper-undo"
                    >
                      <Undo2Icon aria-hidden />
                      {t('builder.undo')}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => body && save.mutate(body)}
                    disabled={!dirty || !body || save.isPending}
                    data-testid="paper-save"
                  >
                    <CheckIcon aria-hidden />
                    {t('builder.save')}
                  </Button>
                </>
              )
            }
          >
            <CheckSummary check={check} hasMcq={check.mcq.target > 0} hasCq={check.cq.target > 0} />
            {dirty && (
              <p className="text-warning text-sm" role="status">
                {body ? t('builder.unsaved') : t('builder.marksMissing')}
              </p>
            )}
            {items.length === 0 ? (
              <EmptyState
                icon={PlusIcon}
                title={t('builder.emptyTitle')}
                text={view.can.edit ? t('builder.emptyText') : undefined}
                testId="paper-items-empty"
              />
            ) : (
              (['MCQ', 'CQ'] as const).map((kind) => {
                const list = section(items, kind);
                if (list.length === 0) return null;
                return (
                  <section
                    key={kind}
                    className="flex flex-col gap-2"
                    aria-label={t(`section.${kind}`)}
                  >
                    <h4 className="text-sm font-semibold">{t(`section.${kind}`)}</h4>
                    <ol
                      className="flex flex-col gap-2"
                      data-testid={`paper-${kind.toLowerCase()}-items`}
                    >
                      {list.map((item, i) => (
                        <PaperItemRow
                          key={`${item.question.id}:${round}`}
                          item={item}
                          number={i + 1}
                          first={i === 0}
                          last={i === list.length - 1}
                          editable={view.can.edit}
                          onMarks={(m) => edit(setMarks(items, item.question.id, m))}
                          onMove={(by) => edit(moveQuestion(items, item.question.id, by))}
                          onRemove={() => edit(removeQuestion(items, item.question.id))}
                        />
                      ))}
                    </ol>
                  </section>
                );
              })
            )}
          </SectionCard>
        </div>
      </div>

      {dialog === 'details' && (
        <PaperDetailsDialog
          examId={view.examId}
          examSubjectId={view.examSubjectId}
          parts={es.parts}
          paper={view}
          defaultTitle={view.title}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'lock' && <LockDialog view={view} path={path} onClose={() => setDialog(null)} />}
      {dialog === 'unlock' && (
        <UnlockDialog view={view} path={path} onClose={() => setDialog(null)} />
      )}
      {dialog === 'delete' && (
        <DeleteDialog
          view={view}
          path={path}
          onClose={() => setDialog(null)}
          onDeleted={() => router.push(back)}
        />
      )}
    </div>
  );
}

/** The paper against its parts: each section's totals, then what is missing (P2-2.15). */
function CheckSummary({
  check,
  hasMcq,
  hasCq,
}: {
  check: PaperCheck;
  hasMcq: boolean;
  hasCq: boolean;
}) {
  const t = useTranslations('exams.papers');
  const locale = useLocale() as Locale;
  const n = (x: number) => formatCount(x, locale);
  return (
    <div className="flex flex-col gap-2" data-testid="paper-check">
      <dl className="grid gap-2 sm:grid-cols-2">
        {hasMcq && (
          <div className="bg-muted/60 rounded-md px-3 py-2">
            <dt className="text-muted-foreground text-xs">{t('section.MCQ')}</dt>
            <dd className="text-sm font-medium" data-testid="paper-check-mcq">
              {t('check.mcq', {
                count: n(check.mcq.count),
                n: check.mcq.count,
                total: n(check.mcq.total),
                target: n(check.mcq.target),
              })}
            </dd>
          </div>
        )}
        {hasCq && (
          <div className="bg-muted/60 rounded-md px-3 py-2">
            <dt className="text-muted-foreground text-xs">{t('section.CQ')}</dt>
            <dd className="text-sm font-medium" data-testid="paper-check-cq">
              {t('check.cq', {
                count: n(check.cq.count),
                n: check.cq.count,
                answer: n(check.cq.answerCount),
                total: check.cq.total === null ? '–' : n(check.cq.total),
                target: n(check.cq.target),
              })}
            </dd>
          </div>
        )}
      </dl>
      {check.ready ? (
        <p
          className="text-success flex items-center gap-1.5 text-sm"
          data-testid="paper-check-ready"
        >
          <CheckCircle2Icon aria-hidden className="size-4 shrink-0" />
          {t('check.ready')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="paper-check-problems">
          {check.problems.map((p, i) => (
            <li key={`${p.code}-${i}`} className="text-warning flex items-start gap-1.5 text-sm">
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                {t(`problems.${p.code}`, {
                  by: n(p.by ?? 0),
                  n: p.by ?? 0,
                  key: p.key ?? '',
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One question on the paper: its number and start, its marks, and moves within its section. */
function PaperItemRow({
  item,
  number,
  first,
  last,
  editable,
  onMarks,
  onMove,
  onRemove,
}: {
  item: DraftItem;
  number: number;
  first: boolean;
  last: boolean;
  editable: boolean;
  onMarks: (marks: number | null) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('exams.papers.builder');
  const locale = useLocale() as Locale;
  const q = item.question;
  const [text, setText] = useState(item.marks === null ? '' : formatCount(item.marks, locale));
  const id = `paper-marks-${q.id}`;
  // A CQ carries its parts' sum (P2-2.15): the print shows each part's marks.
  const notParts = q.kind === 'CQ' && item.marks !== null && item.marks !== q.marks;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3" data-testid="paper-item">
      <div className="flex items-start gap-2">
        <span className="text-muted-foreground w-6 shrink-0 pt-0.5 text-sm tabular-nums">
          {formatCount(number, locale)}.
        </span>
        <p
          lang={q.language}
          dir={questionDir(q.language)}
          className="line-clamp-2 min-w-0 flex-1 break-words whitespace-pre-line"
        >
          {q.stem}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 ps-8">
        {q.archived && (
          <Pill tone="warning">
            <ArchiveIcon aria-hidden className="size-3.5" />
            {t('archived')}
          </Pill>
        )}
        {editable ? (
          <>
            <label htmlFor={id} className="text-muted-foreground text-sm">
              {t('marks')}
            </label>
            <Input
              id={id}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onMarks(parseMarks(e.target.value));
              }}
              inputMode="numeric"
              maxLength={3}
              className="w-16"
              aria-invalid={item.marks === null || notParts ? true : undefined}
              aria-describedby={notParts ? `${id}-parts` : undefined}
              data-testid="paper-item-marks"
            />
            {notParts && (
              <span id={`${id}-parts`} className="text-warning text-sm">
                {t('partsMarks', { marks: formatCount(q.marks, locale) })}
              </span>
            )}
            <span className="flex-1" />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onMove(-1)}
              disabled={first}
              aria-label={t('moveUp')}
            >
              <ArrowUpIcon aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onMove(1)}
              disabled={last}
              aria-label={t('moveDown')}
            >
              <ArrowDownIcon aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onRemove}
              aria-label={t('remove')}
              data-testid="paper-item-remove"
            >
              <XIcon aria-hidden />
            </Button>
          </>
        ) : (
          <span className="text-muted-foreground text-sm">
            {t('marksValue', { marks: formatCount(item.marks ?? 0, locale) })}
          </span>
        )}
      </div>
    </li>
  );
}

const toPaperQuestion = (q: QuestionView): PaperQuestion => ({
  id: q.id,
  chapterId: q.chapterId,
  kind: q.kind,
  language: q.language,
  stem: q.stem,
  statements: q.statements,
  options: q.options,
  answer: q.answer,
  cqTemplate: q.cqTemplate,
  parts: q.parts,
  marks: q.marks,
  difficulty: q.difficulty,
  picture: q.picture,
  archived: q.archivedAt !== null,
  version: q.version,
});

/** The subject's bank: its filters, a page of questions to add, and random ones from chapters. */
function BankPanel({
  view,
  items,
  onAdd,
}: {
  view: QuestionPaperView;
  items: DraftItem[];
  onAdd: (questions: PaperQuestion[]) => void;
}) {
  const t = useTranslations('exams.papers.bank');
  const tq = useTranslations('exams.questions');
  const locale = useLocale() as Locale;
  const subjectId = view.examSubject.subject.id;
  const chapters = useExamQuery<QuestionChapters>(`/question-bank/chapters?subjectId=${subjectId}`);
  const [kind, setKind] = useState<QuestionKind>(view.check.mcq.target > 0 ? 'MCQ' : 'CQ');
  const [chapter, setChapter] = useState('');
  const [difficulty, setDifficulty] = useState<'' | QuestionDifficulty>('');
  const [searchText, setSearchText] = useState('');
  const q = useDebounced(searchText.trim(), 300);
  const query = new URLSearchParams({ subjectId, kind, archived: 'false' });
  if (chapter) query.set('chapterId', chapter);
  if (difficulty) query.set('difficulty', difficulty);
  if (q) query.set('q', q);
  const filters = query.toString();
  const [paging, setPaging] = useState({ filters, page: 1 });
  const page = paging.filters === filters ? paging.page : 1;
  query.set('page', String(page));
  const list = useExamQuery<QuestionList>(`/question-bank/questions?${query.toString()}`, {
    keepPrevious: true,
  });
  const onPaper = new Set(items.map((i) => i.question.id));
  const chapterName = new Map((chapters.data?.chapters ?? []).map((c) => [c.id, c.name]));
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const chapterOptions = [
    { value: '', label: tq('chapters.all') },
    ...(chapters.data?.chapters ?? []).map((c) => ({ value: c.id, label: c.name })),
    { value: 'none', label: tq('chapters.none') },
  ];

  return (
    <SectionCard id="paper-bank" title={t('title')} hint={t('hint')}>
      <div className="flex flex-col gap-3" role="search" aria-label={t('filters')}>
        <SegmentedControl<QuestionKind>
          label={tq('filters.kind')}
          value={kind}
          onChange={setKind}
          options={(['MCQ', 'CQ'] as const).map((k) => ({
            value: k,
            label: tq(`filters.kindShort.${k}`),
          }))}
          className="w-fit"
          testId="paper-bank-kind"
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <select
            value={chapter}
            onChange={(e) => setChapter(e.target.value)}
            aria-label={tq('chapters.title')}
            className="border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-sm"
            data-testid="paper-bank-chapter"
          >
            {chapterOptions.map((o) => (
              <option key={o.value || 'all'} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={difficulty}
            onChange={(e) => setDifficulty(e.target.value as '' | QuestionDifficulty)}
            aria-label={tq('filters.difficulty')}
            className="border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-sm"
          >
            <option value="">{tq('filters.difficultyAll')}</option>
            {QUESTION_DIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {tq(`difficulty.${d}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
          />
          <Input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            maxLength={QUESTION_LIMITS.search}
            placeholder={tq('filters.searchPlaceholder')}
            aria-label={tq('filters.search')}
            className="ps-9"
          />
        </div>
      </div>

      {chapters.data && (
        <DrawForm
          view={view}
          kind={kind}
          chapters={chapters.data}
          exclude={[...onPaper]}
          onDrawn={onAdd}
        />
      )}

      {list.isLoading ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : list.error ? (
        <LoadError error={list.error} onRetry={() => void list.refetch()} />
      ) : !data || data.total === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="paper-bank-empty">
          {t('empty')}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {tq('list.count', { n: data.total, count: formatCount(data.total, locale) })}
          </p>
          <ul
            className={cn('flex flex-col gap-2', list.isPlaceholderData && 'opacity-60')}
            data-testid="paper-bank-items"
          >
            {data.questions.map((x) => {
              const added = onPaper.has(x.id);
              return (
                <li
                  key={x.id}
                  className="flex items-start gap-3 rounded-lg border p-3"
                  data-testid="paper-bank-question"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <p
                      lang={x.language}
                      dir={questionDir(x.language)}
                      className="line-clamp-2 break-words whitespace-pre-line"
                    >
                      {x.stem}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Pill>{tq(`difficulty.${x.difficulty}`)}</Pill>
                      <Pill tone="info">
                        {tq('list.marks', { marks: formatCount(x.marks, locale) })}
                      </Pill>
                      <span className="text-muted-foreground text-xs">
                        {x.chapterId
                          ? (chapterName.get(x.chapterId) ?? tq('chapters.none'))
                          : tq('chapters.none')}
                      </span>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={added ? 'ghost' : 'outline'}
                    disabled={added}
                    onClick={() => onAdd([toPaperQuestion(x)])}
                    data-testid="paper-bank-add"
                  >
                    {added ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
                    {added ? t('added') : t('add')}
                  </Button>
                </li>
              );
            })}
          </ul>
          {pages > 1 && (
            <nav className="flex items-center justify-between gap-2" aria-label={tq('list.pages')}>
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPaging({ filters, page: page - 1 })}
              >
                <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
                {tq('list.prev')}
              </Button>
              <span className="text-muted-foreground text-sm">
                {tq('list.page', {
                  page: formatCount(page, locale),
                  pages: formatCount(pages, locale),
                })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() => setPaging({ filters, page: page + 1 })}
              >
                {tq('list.next')}
                <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
              </Button>
            </nav>
          )}
        </>
      )}
    </SectionCard>
  );
}

/**
 * "Random N from chapters x to y": the questions of the kind shown, drawn by the API from the
 * chapters between the two picked (book order), never one already on the paper or archived.
 * Nothing is saved until the paper is.
 */
function DrawForm({
  view,
  kind,
  chapters,
  exclude,
  onDrawn,
}: {
  view: QuestionPaperView;
  kind: QuestionKind;
  chapters: QuestionChapters;
  exclude: string[];
  onDrawn: (questions: PaperQuestion[]) => void;
}) {
  const t = useTranslations('exams.papers.draw');
  const tq = useTranslations('exams.questions');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const message = useExamError();
  const list = chapters.chapters;
  const [count, setCount] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const n = Number(toAsciiDigits(count.trim()));
  const valid =
    /^\d+$/.test(toAsciiDigits(count.trim())) && n >= 1 && n <= QUESTION_PAPER_LIMITS.draw;
  const at = (id: string) => list.findIndex((c) => c.id === id);
  const chapterIds = (): string[] => {
    if (!from) return [];
    const a = at(from);
    const b = to ? at(to) : a;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    return list.slice(lo, hi + 1).map((c) => c.id);
  };
  const draw = useMutation({
    mutationFn: () =>
      client.api<DrawnQuestions>(
        `/exams/${view.examId}/subjects/${view.examSubjectId}/papers/${view.id}/draw`,
        { method: 'POST', json: { kind, count: n, chapterIds: chapterIds(), exclude } },
      ),
    onSuccess: (out) => {
      onDrawn(out.questions);
      const added = formatCount(out.questions.length, locale);
      if (out.questions.length < n)
        toast.warning(t('fewer', { n: out.questions.length, count: added }));
      else toast.success(t('added', { n: out.questions.length, count: added }));
    },
    onError: (e) => toast.error(message(e)),
  });
  const options = list.map((c) => ({ value: c.id, label: c.name }));
  return (
    <form
      className="bg-muted/50 flex flex-col gap-3 rounded-lg p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) draw.mutate();
      }}
      aria-label={t('label')}
      data-testid="paper-draw"
    >
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <DicesIcon aria-hidden className="size-4" />
        {t('title', { kind: tq(`filters.kindShort.${kind}`) })}
      </p>
      <div className="grid gap-2 sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)]">
        <Field id="paper-draw-count" label={t('count')}>
          <Input
            id="paper-draw-count"
            value={count}
            onChange={(e) => setCount(e.target.value)}
            inputMode="numeric"
            maxLength={3}
            data-testid="paper-draw-count"
          />
        </Field>
        <SelectField
          id="paper-draw-from"
          label={t('from')}
          value={from}
          onChange={setFrom}
          placeholder={t('allChapters')}
          options={options}
        />
        <SelectField
          id="paper-draw-to"
          label={t('to')}
          value={to}
          onChange={setTo}
          placeholder={t('sameChapter')}
          options={options}
          disabled={!from}
        />
      </div>
      <Button
        type="submit"
        variant="outline"
        size="sm"
        className="self-start"
        disabled={!valid || draw.isPending}
        data-testid="paper-draw-submit"
      >
        <DicesIcon aria-hidden />
        {t('submit')}
      </Button>
    </form>
  );
}

function LockDialog({
  view,
  path,
  onClose,
}: {
  view: QuestionPaperView;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.papers.lock');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const sets = view.check.mcq.count > 0 ? PAPER_SET_CODES.slice(0, view.setCount) : ['ক'];
  // The same MCQs as at the last lock make the same sets again, unless the head asks for new ones.
  const [newSets, setNewSets] = useState(false);
  const lock = useExamMutation(
    () =>
      client.api<QuestionPaperView>(`${path}/lock`, {
        method: 'POST',
        json: {
          version: view.version,
          questionsVersion: view.questionsVersion,
          newSets: view.keepsSets && newSets,
        },
      }),
    {
      success: t('done'),
      onSuccess: onClose,
      errors: {
        STALE: t('stale'),
        PAPER_NOT_READY: t('notReady'),
        PART_TAKEN: (e) =>
          t('partTaken', { title: (e.body as { title?: string } | undefined)?.title ?? '' }),
      },
      refreshOnError: true,
    },
  );
  return (
    <ExamDialog
      onClose={onClose}
      title={t('title')}
      description={t('description')}
      submitLabel={t('submit')}
      pending={lock.isPending}
      onSubmit={() => lock.mutate()}
      testId="paper-lock-dialog"
      submitTestId="paper-lock-confirm"
    >
      <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
        <li>
          {t('questions', {
            mcq: formatCount(view.check.mcq.count, locale),
            cq: formatCount(view.check.cq.count, locale),
          })}
        </li>
        <li>{t('sets', { sets: sets.join(', ') })}</li>
        <li>{t('after')}</li>
      </ul>
      {view.keepsSets && view.check.mcq.count > 0 && (
        <ToggleField
          id="paper-lock-new-sets"
          checked={newSets}
          onChange={setNewSets}
          label={t('newSets')}
          hint={newSets ? t('newSetsOnHint') : t('newSetsOffHint')}
        />
      )}
    </ExamDialog>
  );
}

function UnlockDialog({
  view,
  path,
  onClose,
}: {
  view: QuestionPaperView;
  path: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.papers.unlock');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const missing = reason.trim() === '';
  const unlock = useExamMutation(
    () =>
      client.api<QuestionPaperView>(`${path}/unlock`, {
        method: 'POST',
        json: { reason },
      }),
    {
      success: t('done'),
      onSuccess: onClose,
      errors: { EXAM_STARTED: t('examStarted') },
      refreshOnError: true,
    },
  );
  return (
    <ExamDialog
      onClose={onClose}
      title={t('title')}
      description={t('description', {
        date: formatDate(view.examSubject.exam.startsOn, locale),
      })}
      submitLabel={t('submit')}
      pending={unlock.isPending}
      onSubmit={() => {
        setTried(true);
        if (!missing) unlock.mutate();
      }}
      testId="paper-unlock-dialog"
      submitTestId="paper-unlock-confirm"
    >
      <p
        className="text-warning flex items-start gap-1.5 text-sm"
        data-testid="paper-unlock-printed"
      >
        <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t('printedWarning')}
      </p>
      <Field
        id="paper-unlock-reason"
        label={t('reason')}
        error={tried && missing ? t('reasonRequired') : null}
        required
      >
        <textarea
          id="paper-unlock-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={QUESTION_PAPER_LIMITS.unlockReason}
          className="border-input bg-card placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/40 aria-invalid:border-destructive min-h-20 w-full min-w-0 rounded-md border px-3 py-2 text-(length:--input-fs) outline-none focus-visible:ring-3"
          aria-invalid={tried && missing ? true : undefined}
          data-testid="paper-unlock-reason"
        />
      </Field>
    </ExamDialog>
  );
}

function DeleteDialog({
  view,
  path,
  onClose,
  onDeleted,
}: {
  view: QuestionPaperView;
  path: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useTranslations('exams.papers.delete');
  const { client } = useAuth();
  const remove = useExamMutation(() => client.api<void>(path, { method: 'DELETE' }), {
    success: t('done'),
    onSuccess: () => {
      onClose();
      onDeleted();
    },
  });
  return (
    <ExamDialog
      onClose={onClose}
      title={t('title')}
      description={t('description', { title: view.title })}
      submitLabel={t('submit')}
      pending={remove.isPending}
      onSubmit={() => remove.mutate()}
      destructive
      testId="paper-delete-dialog"
      submitTestId="paper-delete-confirm"
    />
  );
}
