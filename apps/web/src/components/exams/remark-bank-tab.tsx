'use client';

import {
  REMARK_LANGUAGES,
  REMARK_SNIPPET_MAX,
  type RemarkBank,
  type RemarkLanguage,
  type RemarkSnippetView,
} from '@jantrik/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PlusIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState } from '@/components/fees/setup/kit';
import { InactiveBadge, SectionCard } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamMutation, useExamQuery } from '@/lib/exams/api';
import { ExamDialog, LoadError } from './kit';

// The report card comment bank (workload item 10a, CB-1): the office adds, edits, turns off and
// reorders the comments class teachers insert into remarks. Each language is its own list.

const textareaClass =
  'min-h-20 w-full min-w-0 rounded-md border border-input bg-card px-3 py-2 text-(length:--input-fs) outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40';

export function RemarkBankTab() {
  const t = useTranslations('exams.setup.comments');
  const locale = useLocale();
  const { client } = useAuth();
  const bank = useExamQuery<RemarkBank>('/exams/remark-snippets');
  const [language, setLanguage] = useState<RemarkLanguage>(locale === 'en' ? 'en' : 'bn');
  const [editing, setEditing] = useState<RemarkSnippetView | 'new' | null>(null);
  const list = (bank.data?.snippets ?? []).filter((x) => x.language === language);
  const write = useExamMutation(
    (req: { path: string; method: 'PATCH' | 'PUT'; json: unknown }) =>
      client.api<RemarkBank>(`/exams/remark-snippets${req.path}`, {
        method: req.method,
        json: req.json,
      }),
    // A move sent from a list another admin changed is refused: show theirs.
    { errors: { DUPLICATE: t('duplicate') }, refreshOnError: true },
  );
  const move = (index: number, by: -1 | 1) => {
    const ids = list.map((x) => x.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + by, 0, id!);
    write.mutate({ path: '/order', method: 'PUT', json: { language, ids } });
  };
  return (
    <SectionCard
      id="exams-setup-comments"
      title={t('title')}
      hint={t('hint')}
      actions={
        <Button onClick={() => setEditing('new')} data-testid="comment-add">
          <PlusIcon aria-hidden />
          {t('add')}
        </Button>
      }
    >
      <SegmentedControl
        label={t('language')}
        value={language}
        onChange={setLanguage}
        options={REMARK_LANGUAGES.map((l) => ({ value: l, label: t(`lang.${l}`) }))}
        testId="comment-language"
      />
      {bank.isLoading ? (
        <Skeleton className="h-32 rounded-xl" />
      ) : bank.error ? (
        <LoadError error={bank.error} onRetry={() => void bank.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState icon={MessageSquareTextIcon} title={t('empty')} text={t('hint')} />
      ) : (
        <ol className="divide-y" lang={language}>
          {list.map((x, i) => (
            <li
              key={x.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
              data-testid="comment"
            >
              <span className="flex min-w-0 flex-1 basis-60 items-center gap-2">
                <span className={x.isActive ? '' : 'text-muted-foreground'}>{x.text}</span>
                <InactiveBadge active={x.isActive} />
              </span>
              <span className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-11"
                  disabled={i === 0 || write.isPending}
                  onClick={() => move(i, -1)}
                  aria-label={t('moveUp')}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-11"
                  disabled={i === list.length - 1 || write.isPending}
                  onClick={() => move(i, 1)}
                  aria-label={t('moveDown')}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  onClick={() => setEditing(x)}
                  aria-label={`${t('editTitle')}: ${x.text}`}
                >
                  <PencilIcon aria-hidden />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11"
                  disabled={write.isPending}
                  onClick={() =>
                    write.mutate({
                      path: `/${x.id}`,
                      method: 'PATCH',
                      json: { isActive: !x.isActive },
                    })
                  }
                  data-testid="comment-toggle"
                >
                  {x.isActive ? t('turnOff') : t('turnOn')}
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {editing && (
        <CommentDialog
          language={language}
          snippet={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </SectionCard>
  );
}

function CommentDialog({
  language,
  snippet,
  onClose,
}: {
  language: RemarkLanguage;
  snippet: RemarkSnippetView | null;
  onClose: () => void;
}) {
  const t = useTranslations('exams.setup.comments');
  const ts = useTranslations('exams.setup');
  const { client } = useAuth();
  const [text, setText] = useState(snippet?.text ?? '');
  const save = useExamMutation(
    () =>
      snippet
        ? client.api<RemarkBank>(`/exams/remark-snippets/${snippet.id}`, {
            method: 'PATCH',
            json: { text },
          })
        : client.api<RemarkBank>('/exams/remark-snippets', {
            method: 'POST',
            json: { language, text },
          }),
    {
      success: t('saved'),
      onSuccess: onClose,
      errors: { DUPLICATE: t('duplicate'), BANK_FULL: t('full') },
      refreshOnError: true,
    },
  );
  return (
    <ExamDialog
      onClose={onClose}
      title={snippet ? t('editTitle') : t('addTitle')}
      submitLabel={snippet ? ts('save') : t('add')}
      pending={save.isPending || text.trim() === ''}
      onSubmit={() => save.mutate(undefined)}
      testId="comment-dialog"
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {t('text')} ({t(`lang.${language}`)})
        <textarea
          className={textareaClass}
          lang={language}
          value={text}
          maxLength={REMARK_SNIPPET_MAX}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          data-testid="comment-text"
        />
        <span className="text-muted-foreground text-xs font-normal">{t('textHint')}</span>
      </label>
    </ExamDialog>
  );
}
