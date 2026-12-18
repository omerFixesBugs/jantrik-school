'use client';

import {
  QUESTION_DIFFICULTIES,
  QUESTION_KINDS,
  QUESTION_LIMITS,
  formatCount,
  normalizeQuestionTag,
  questionTagLabel,
  questionDir,
  type QuestionBankSubjects,
  type QuestionChapters,
  type QuestionDifficulty,
  type QuestionKind,
  type QuestionList,
  type QuestionView,
} from '@jantrik/shared';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BookOpenIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileQuestionIcon,
  ImageIcon,
  ListOrderedIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState } from '@/components/fees/setup/kit';
import { SectionCard, SelectField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamMutation, useExamQuery, useExamRoles } from '@/lib/exams/api';
import { useDebounced } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { ExamDialog, LoadError, useName } from './kit';
import { ChapterFilterList, ChaptersDialog, type ChapterFilter } from './question-chapters';
import { QuestionEditor } from './question-editor';

// The question bank (phase 2 item 2a, /exams/questions): pick a class and subject, see its
// chapters with their counts, find questions by filters, and write MCQs and CQs. Teachers see the
// subjects they teach this year (P2-2.1); OWNER and ADMIN every subject.

type Archived = 'false' | 'true' | 'all';

export function QuestionBank() {
  const t = useTranslations('exams.questions');
  const name = useName();
  const locale = useLocale() as 'bn' | 'en';
  const router = useRouter();
  const params = useSearchParams();
  const { isAdmin } = useExamRoles();
  const bank = useExamQuery<QuestionBankSubjects>('/question-bank/subjects');
  const classes = bank.data?.classes ?? [];
  const wanted = params.get('subject');
  const pairs = classes.flatMap((c) => c.subjects.map((s) => ({ c, s })));
  const current = pairs.find((x) => x.s.id === wanted) ?? pairs[0] ?? null;
  const pick = (subjectId: string) =>
    router.replace(`/exams/questions?subject=${subjectId}`, { scroll: false });

  if (bank.isLoading) return <Skeleton className="h-40 rounded-xl" />;
  if (bank.error) return <LoadError error={bank.error} onRetry={() => void bank.refetch()} />;
  if (!current)
    return (
      <EmptyState
        icon={BookOpenIcon}
        title={isAdmin ? t('noSubjects.adminTitle') : t('noSubjects.teacherTitle')}
        text={isAdmin ? t('noSubjects.adminText') : t('noSubjects.teacherText')}
        testId="question-bank-empty"
      />
    );
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard id="question-bank-pick" title={t('title')} hint={t('hint')}>
        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
          <SelectField
            id="question-bank-class"
            label={t('classLabel')}
            value={current.c.id}
            onChange={(id) => {
              const first = classes.find((c) => c.id === id)?.subjects[0];
              if (first) pick(first.id);
            }}
            options={classes.map((c) => ({ value: c.id, label: name(c) }))}
          />
          <SelectField
            id="question-bank-subject"
            label={t('subjectLabel')}
            value={current.s.id}
            onChange={pick}
            options={current.c.subjects.map((s) => ({
              value: s.id,
              label: t('subjectOption', {
                name: name(s),
                count: formatCount(s.questionCount, locale),
              }),
            }))}
          />
        </div>
      </SectionCard>
      <SubjectBank key={current.s.id} subjectId={current.s.id} />
    </div>
  );
}

/** One subject's chapters and questions; its filters start afresh for another subject. */
function SubjectBank({ subjectId }: { subjectId: string }) {
  const t = useTranslations('exams.questions');
  const locale = useLocale() as 'bn' | 'en';
  const { client } = useAuth();
  const chapters = useExamQuery<QuestionChapters>(`/question-bank/chapters?subjectId=${subjectId}`);
  const [chapter, setChapter] = useState<ChapterFilter>('');
  const [kind, setKind] = useState<'' | QuestionKind>('');
  const [difficulty, setDifficulty] = useState<'' | QuestionDifficulty>('');
  const [archived, setArchived] = useState<Archived>('false');
  const [tagText, setTagText] = useState('');
  const [searchText, setSearchText] = useState('');
  const tag = normalizeQuestionTag(useDebounced(tagText, 300));
  const q = useDebounced(searchText.trim(), 300);
  const query = new URLSearchParams({ subjectId });
  if (chapter) query.set('chapterId', chapter);
  if (kind) query.set('kind', kind);
  if (difficulty) query.set('difficulty', difficulty);
  if (tag) query.set('tag', tag);
  if (q) query.set('q', q);
  query.set('archived', archived);
  // A page belongs to its filters: other filters start at page 1 again.
  const filters = query.toString();
  const [paging, setPaging] = useState({ filters, page: 1 });
  const page = paging.filters === filters ? paging.page : 1;
  query.set('page', String(page));
  const list = useExamQuery<QuestionList>(`/question-bank/questions?${query.toString()}`, {
    keepPrevious: true,
  });
  const [editing, setEditing] = useState<QuestionView | 'new' | null>(null);
  const [editingChapters, setEditingChapters] = useState(false);
  const [removing, setRemoving] = useState<QuestionView | null>(null);
  const chapterName = new Map((chapters.data?.chapters ?? []).map((c) => [c.id, c.name]));

  const archive = useExamMutation(
    (x: { id: string; archive: boolean }) =>
      client.api<QuestionView>(
        `/question-bank/questions/${x.id}/${x.archive ? 'archive' : 'unarchive'}`,
        { method: 'POST' },
      ),
    { success: (out) => (out.archivedAt ? t('actions.archived') : t('actions.unarchived')) },
  );
  const remove = useExamMutation(
    (id: string) => client.api<void>(`/question-bank/questions/${id}`, { method: 'DELETE' }),
    {
      success: t('actions.deleted'),
      onSuccess: () => setRemoving(null),
      // In use by a paper (2b): archive it instead.
      errors: { REFERENCE_CONFLICT: t('actions.inUse') },
    },
  );
  const filtered = !!(chapter || kind || difficulty || tag || q || archived !== 'false');
  const clear = () => {
    setChapter('');
    setKind('');
    setDifficulty('');
    setArchived('false');
    setTagText('');
    setSearchText('');
  };
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="grid gap-(--gap) lg:grid-cols-[17rem_minmax(0,1fr)]">
      <SectionCard
        id="question-chapters"
        title={t('chapters.title')}
        actions={
          chapters.data && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditingChapters(true)}
              data-testid="chapters-edit"
            >
              <ListOrderedIcon aria-hidden />
              {t('chapters.edit')}
            </Button>
          )
        }
      >
        {chapters.isLoading ? (
          <Skeleton className="h-24 rounded-lg" />
        ) : chapters.error ? (
          <LoadError error={chapters.error} onRetry={() => void chapters.refetch()} />
        ) : chapters.data ? (
          <>
            <ChapterFilterList data={chapters.data} value={chapter} onChange={setChapter} />
            {chapters.data.chapters.length === 0 && (
              <p className="text-muted-foreground text-sm">{t('chapters.emptyText')}</p>
            )}
          </>
        ) : null}
      </SectionCard>

      <SectionCard
        id="question-list"
        title={t('list.title')}
        actions={
          <Button
            onClick={() => setEditing('new')}
            disabled={!chapters.data}
            data-testid="question-add"
          >
            <PlusIcon aria-hidden />
            {t('actions.add')}
          </Button>
        }
      >
        <div className="flex flex-col gap-3" role="search" aria-label={t('filters.label')}>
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
              placeholder={t('filters.searchPlaceholder')}
              aria-label={t('filters.search')}
              className="ps-9"
              data-testid="question-search"
            />
          </div>
          {/* Two columns on a phone (the kind across both), one wrapping row from 640 px. */}
          <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
            <SegmentedControl<'' | QuestionKind>
              label={t('filters.kind')}
              value={kind}
              onChange={setKind}
              options={[
                { value: '', label: t('filters.kindAll') },
                ...QUESTION_KINDS.map((k) => ({ value: k, label: t(`filters.kindShort.${k}`) })),
              ]}
              className="col-span-2 w-fit"
              testId="question-filter-kind"
            />
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as '' | QuestionDifficulty)}
              aria-label={t('filters.difficulty')}
              className="border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-sm sm:w-auto"
              data-testid="question-filter-difficulty"
            >
              <option value="">{t('filters.difficultyAll')}</option>
              {QUESTION_DIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {t(`difficulty.${d}`)}
                </option>
              ))}
            </select>
            <select
              value={archived}
              onChange={(e) => setArchived(e.target.value as Archived)}
              aria-label={t('filters.archived')}
              className="border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-sm sm:w-auto"
              data-testid="question-filter-archived"
            >
              {(['false', 'true', 'all'] as const).map((a) => (
                <option key={a} value={a}>
                  {t(`filters.archivedOption.${a}`)}
                </option>
              ))}
            </select>
            <Input
              value={tagText}
              onChange={(e) => setTagText(e.target.value)}
              maxLength={QUESTION_LIMITS.tag}
              placeholder={t('filters.tagPlaceholder')}
              aria-label={t('filters.tag')}
              className="w-full sm:w-44"
              data-testid="question-filter-tag"
            />
            {filtered && (
              <Button variant="ghost" size="sm" onClick={clear} data-testid="question-filter-clear">
                <XIcon aria-hidden />
                {t('filters.clear')}
              </Button>
            )}
          </div>
        </div>

        {list.isLoading ? (
          <Skeleton className="h-40 rounded-lg" />
        ) : list.error ? (
          <LoadError error={list.error} onRetry={() => void list.refetch()} />
        ) : !data || data.total === 0 ? (
          <EmptyState
            icon={FileQuestionIcon}
            title={filtered ? t('list.emptyFiltered') : t('list.empty')}
            text={filtered ? undefined : t('list.emptyText')}
            action={
              filtered ? (
                <Button variant="outline" onClick={clear}>
                  {t('filters.clear')}
                </Button>
              ) : undefined
            }
            testId="question-list-empty"
          />
        ) : (
          <>
            <p className="text-muted-foreground text-sm" aria-live="polite">
              {t('list.count', { n: data.total, count: formatCount(data.total, locale) })}
            </p>
            <ul
              className={cn('flex flex-col gap-2', list.isPlaceholderData && 'opacity-60')}
              data-testid="question-items"
            >
              {data.questions.map((x) => (
                <QuestionItem
                  key={x.id}
                  q={x}
                  chapter={x.chapterId ? (chapterName.get(x.chapterId) ?? null) : null}
                  busy={archive.isPending}
                  onEdit={() => setEditing(x)}
                  onArchive={(on) => archive.mutate({ id: x.id, archive: on })}
                  onDelete={() => setRemoving(x)}
                  onTag={(tg) => setTagText(tg)}
                />
              ))}
            </ul>
            {pages > 1 && (
              <nav className="flex items-center justify-between gap-2" aria-label={t('list.pages')}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPaging({ filters, page: page - 1 })}
                >
                  <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
                  {t('list.prev')}
                </Button>
                <span className="text-muted-foreground text-sm">
                  {t('list.page', {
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
                  {t('list.next')}
                  <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
                </Button>
              </nav>
            )}
          </>
        )}
      </SectionCard>

      {editing && chapters.data && (
        <QuestionEditor
          subjectId={subjectId}
          chapters={chapters.data.chapters}
          question={editing === 'new' ? null : editing}
          defaultChapterId={chapter === 'none' ? '' : chapter}
          onClose={() => setEditing(null)}
        />
      )}
      {editingChapters && chapters.data && (
        <ChaptersDialog data={chapters.data} onClose={() => setEditingChapters(false)} />
      )}
      {removing && (
        <ExamDialog
          onClose={() => setRemoving(null)}
          title={t('actions.deleteTitle')}
          description={t('actions.deleteText')}
          submitLabel={t('actions.delete')}
          pending={remove.isPending}
          onSubmit={() => remove.mutate(removing.id)}
          destructive
          testId="question-delete-dialog"
          submitTestId="question-delete-confirm"
        >
          <p
            lang={removing.language}
            dir={questionDir(removing.language)}
            className="bg-muted line-clamp-3 rounded-md p-3 text-sm whitespace-pre-line"
          >
            {removing.stem}
          </p>
        </ExamDialog>
      )}
    </div>
  );
}

/** One question in the list: what it is, its start, its tags (a tag filters), and its actions. */
function QuestionItem({
  q,
  chapter,
  busy,
  onEdit,
  onArchive,
  onDelete,
  onTag,
}: {
  q: QuestionView;
  chapter: string | null;
  busy: boolean;
  onEdit: () => void;
  onArchive: (archive: boolean) => void;
  onDelete: () => void;
  onTag: (tag: string) => void;
}) {
  const t = useTranslations('exams.questions');
  const locale = useLocale() as 'bn' | 'en';
  return (
    <li
      className={cn('flex flex-col gap-2 rounded-lg border p-3', q.archivedAt && 'bg-muted/50')}
      data-testid="question"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill tone="accent">{t(`kind.${q.kind}`)}</Pill>
        <Pill>{t(`difficulty.${q.difficulty}`)}</Pill>
        <Pill tone="info">{t('list.marks', { marks: formatCount(q.marks, locale) })}</Pill>
        {q.picture && (
          <Pill>
            <ImageIcon aria-hidden className="size-3.5" />
            {t('list.picture')}
          </Pill>
        )}
        {q.archivedAt && (
          <Pill tone="warning">
            <ArchiveIcon aria-hidden className="size-3.5" />
            {t('list.archived')}
          </Pill>
        )}
        <span className="text-muted-foreground ms-auto text-xs">
          {chapter ?? t('chapters.none')}
        </span>
      </div>
      <p
        lang={q.language}
        dir={questionDir(q.language)}
        className="line-clamp-3 break-words whitespace-pre-line"
        data-testid="question-stem"
      >
        {q.stem}
      </p>
      {q.tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('list.tags')}>
          {q.tags
            .map((stored) => questionTagLabel(stored, locale))
            .map((tag) => (
              <li key={tag}>
                <button
                  type="button"
                  onClick={() => onTag(tag)}
                  className="bg-muted hover:bg-muted/70 focus-visible:ring-ring min-h-(--control-h-xs) min-w-(--control-h-xs) rounded-full px-2.5 text-xs focus-visible:ring-2 focus-visible:outline-none"
                  aria-label={t('list.filterTag', { tag })}
                >
                  {tag}
                </button>
              </li>
            ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={onEdit} data-testid="question-edit">
          <PencilIcon aria-hidden />
          {t('actions.edit')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => onArchive(!q.archivedAt)}
          data-testid="question-archive"
        >
          {q.archivedAt ? <ArchiveRestoreIcon aria-hidden /> : <ArchiveIcon aria-hidden />}
          {q.archivedAt ? t('actions.unarchive') : t('actions.archive')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDelete} data-testid="question-delete">
          <Trash2Icon aria-hidden />
          {t('actions.delete')}
        </Button>
      </div>
    </li>
  );
}
