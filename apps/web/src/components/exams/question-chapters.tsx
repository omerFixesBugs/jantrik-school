'use client';

import {
  QUESTION_LIMITS,
  formatCount,
  type QuestionChapters as QuestionChaptersData,
} from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamMutation } from '@/lib/exams/api';
import { cn } from '@/lib/utils';
import { ExamDialog } from './kit';

// A subject's chapters (phase 2 item 2a, P2-2.7): the list doubles as the question list's chapter
// filter (chips on a phone, a column on a wide screen); the editor saves the whole list at once.

/** '' every chapter, 'none' the questions in no chapter, else a chapter's id. */
export type ChapterFilter = string;

export function ChapterFilterList({
  data,
  value,
  onChange,
}: {
  data: QuestionChaptersData;
  value: ChapterFilter;
  onChange: (v: ChapterFilter) => void;
}) {
  const t = useTranslations('exams.questions.chapters');
  const locale = useLocale() as 'bn' | 'en';
  const total = data.chapters.reduce((sum, c) => sum + c.questionCount, data.unchaptered);
  const items = [
    { value: '', name: t('all'), count: total },
    ...data.chapters.map((c) => ({ value: c.id, name: c.name, count: c.questionCount })),
    ...(data.unchaptered > 0 || value === 'none'
      ? [{ value: 'none', name: t('none'), count: data.unchaptered }]
      : []),
  ];
  return (
    <ul
      className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0"
      aria-label={t('filter')}
      data-testid="question-chapter-filter"
    >
      {items.map((item) => {
        const on = item.value === value;
        return (
          <li key={item.value || 'all'} className="shrink-0 lg:shrink">
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onChange(item.value)}
              className={cn(
                'flex min-h-(--control-h) w-full items-center gap-2 rounded-md border px-3 text-start text-sm transition-colors',
                'focus-visible:ring-ring focus-visible:ring-3 focus-visible:outline-none',
                on
                  ? 'border-primary-ink bg-primary-soft text-accent-foreground font-medium'
                  : 'bg-card hover:bg-muted',
              )}
              data-testid="question-chapter"
            >
              <span className="min-w-0 flex-1 whitespace-nowrap lg:break-words lg:whitespace-normal">
                {item.name}
              </span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatCount(item.count, locale)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface Row {
  key: number;
  id: string | null;
  name: string;
  count: number;
}

/**
 * The chapters as one list: rename, move, add, remove. A chapter still holding questions (archived
 * ones too) is not removed: the API names it (409 CHAPTER_IN_USE) and nothing is saved. The save
 * sends the list's version it started from: when another teacher changed the chapters meanwhile
 * (409 STALE) the dialog shows their list and says so, and nothing is saved.
 */
export function ChaptersDialog({
  data,
  onClose,
}: {
  data: QuestionChaptersData;
  onClose: () => void;
}) {
  const t = useTranslations('exams.questions.chapters');
  const locale = useLocale() as 'bn' | 'en';
  const { client } = useAuth();
  const next = useRef(data.chapters.length);
  const rowsOf = (list: QuestionChaptersData) =>
    list.chapters.map((c) => {
      next.current += 1;
      return { key: next.current, id: c.id, name: c.name, count: c.questionCount };
    });
  const [rows, setRows] = useState<Row[]>(() =>
    data.chapters.map((c, i) => ({ key: i, id: c.id, name: c.name, count: c.questionCount })),
  );
  // The list's version this edit started from (the current one after a 409 STALE).
  const [version, setVersion] = useState(data.version);
  const [checked, setChecked] = useState(false);
  const save = useExamMutation(
    (chapters: { id: string | null; name: string }[]) =>
      client.api<QuestionChaptersData>('/question-bank/chapters', {
        method: 'PUT',
        json: { subjectId: data.subjectId, version, chapters },
      }),
    {
      success: t('saved'),
      onSuccess: onClose,
      refreshOnError: true,
      onError: (e) => {
        const current = e instanceof ApiError && e.code === 'STALE' ? e.body : null;
        const list = (current as { chapters?: QuestionChaptersData } | null)?.chapters;
        if (!list) return;
        setRows(rowsOf(list));
        setVersion(list.version);
        setChecked(false);
      },
      errors: {
        STALE: t('stale'),
        CHAPTER_IN_USE: (e: ApiError) => {
          const body = e.body as { name?: string; questions?: number } | null;
          const n = body?.questions ?? 0;
          return t('inUse', { name: body?.name ?? '', n, count: formatCount(n, locale) });
        },
        UNKNOWN_CHAPTER: t('unknown'),
        DUPLICATE: t('duplicate'),
      },
    },
  );
  const names = rows.map((r) => r.name.trim());
  const problem = (i: number): string | null => {
    if (!checked) return null;
    const name = names[i]!;
    if (name === '') return t('nameRequired');
    if (name.length > QUESTION_LIMITS.chapterName) return t('nameTooLong');
    if (names.indexOf(name) !== i) return t('duplicate');
    return null;
  };
  const move = (i: number, by: -1 | 1) =>
    setRows((list) => {
      const out = [...list];
      const [row] = out.splice(i, 1);
      out.splice(i + by, 0, row!);
      return out;
    });
  const submit = () => {
    setChecked(true);
    const bad = names.some(
      (n, i) => n === '' || n.length > QUESTION_LIMITS.chapterName || names.indexOf(n) !== i,
    );
    if (bad) return;
    save.mutate(rows.map((r) => ({ id: r.id, name: r.name.trim() })));
  };
  return (
    <ExamDialog
      onClose={onClose}
      title={t('editTitle')}
      description={t('editHint')}
      submitLabel={t('save')}
      pending={save.isPending}
      onSubmit={submit}
      testId="chapters-dialog"
      submitTestId="chapters-save"
    >
      {rows.length === 0 && <p className="text-muted-foreground text-sm">{t('emptyText')}</p>}
      <ol className="flex flex-col gap-2">
        {rows.map((r, i) => {
          const error = problem(i);
          return (
            <li key={r.key} className="flex flex-col gap-1">
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground w-7 shrink-0 text-sm tabular-nums">
                  {formatCount(i + 1, locale)}.
                </span>
                <Input
                  value={r.name}
                  onChange={(e) =>
                    setRows((list) =>
                      list.map((x) => (x.key === r.key ? { ...x, name: e.target.value } : x)),
                    )
                  }
                  maxLength={QUESTION_LIMITS.chapterName}
                  aria-label={t('name', { n: formatCount(i + 1, locale) })}
                  aria-invalid={error ? true : undefined}
                  data-testid="chapter-name"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                  aria-label={t('moveUp')}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, 1)}
                  aria-label={t('moveDown')}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
                  aria-label={t('remove')}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
              {(error || r.count > 0) && (
                <p
                  className={cn(
                    'ps-8 text-sm',
                    error ? 'text-destructive' : 'text-muted-foreground',
                  )}
                  role={error ? 'alert' : undefined}
                >
                  {error ?? t('questions', { n: r.count, count: formatCount(r.count, locale) })}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {rows.length < QUESTION_LIMITS.chapters && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => {
            next.current += 1;
            setRows((list) => [...list, { key: next.current, id: null, name: '', count: 0 }]);
          }}
          data-testid="chapter-add"
        >
          <PlusIcon aria-hidden />
          {t('add')}
        </Button>
      )}
    </ExamDialog>
  );
}
