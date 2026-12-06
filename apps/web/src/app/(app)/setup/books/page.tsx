'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  LESSON_BOOK_NAME_MAX,
  toAsciiDigits,
  type LessonEvalBook,
  type LessonEvalSubject,
  type SetupClassLevel,
} from '@jantrik/shared';
import { EllipsisVerticalIcon, PencilIcon, PlusIcon, PowerIcon, PowerOffIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { ArabicName } from '@/components/arabic-name';
import {
  InactiveBadge,
  SectionCard,
  SelectField,
  TextField,
  useFieldErrors,
} from '@/components/form-kit';
import { useLessonBooks } from '@/components/lesson-eval/queries';
import { useBookWord, useSubjectWord } from '@/components/lesson-eval/text';
import { ContextGate } from '@/components/page-gate';
import {
  FormDialog,
  SetupPage,
  useSetupErrorMessage,
  useSetupQuery,
} from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * A subject's books for daily lesson evaluation (build program item 2, docs/lesson-evaluation.md
 * → Books): pick a class, then add, rename, reorder or deactivate each subject's books. A subject
 * with active books is marked per book. Never deleted. OWNER/ADMIN, while LESSON_EVAL is on.
 */
export default function BooksPage() {
  return (
    <SetupPage tab="books">
      <ContextGate allow={(ctx) => ctx.modules.includes('LESSON_EVAL')}>
        <Books />
      </ContextGate>
    </SetupPage>
  );
}

function Books() {
  const t = useTranslations('lessonEval.books');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const subjectWord = useSubjectWord();
  const bookWord = useBookWord();
  const describe = useErrorMessage();
  const classes = useSetupQuery<SetupClassLevel[]>('/setup/class-levels');
  const [chosen, setChosen] = useState('');
  const active = (classes.data ?? []).filter((c) => c.isActive);
  const classLevelId = chosen || active[0]?.id || '';
  const books = useLessonBooks(classLevelId);
  const [editing, setEditing] = useState<{
    subject: LessonEvalSubject;
    book: LessonEvalBook | null;
  } | null>(null);
  const subject = subjectWord({ inText: true });
  const classWord = label('class_level', 'Class');

  return (
    <SectionCard
      id="setup-books"
      title={bookWord()}
      hint={t('hint', { subject, book: bookWord({ inText: true }) })}
    >
      {classes.isPending ? (
        <Skeleton className="h-24" />
      ) : classes.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(classes.error)}</AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-4">
          <SelectField
            id="books-class"
            label={t('pickClass', { classLevel: classWord })}
            value={classLevelId}
            onChange={setChosen}
            className="sm:max-w-sm"
            options={active.map((c) => ({
              value: c.id,
              label: displayName(c.nameBn, c.nameEn, locale),
            }))}
          />
          {!classLevelId ? (
            <p className="text-muted-foreground text-sm">
              {t('pickClassFirst', { classLevel: label('class_level', 'Class', { inText: true }) })}
            </p>
          ) : books.isPending ? (
            <Skeleton className="h-40" />
          ) : books.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{describe(books.error)}</AlertDescription>
            </Alert>
          ) : books.data.subjects.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('noSubjects', { subject })}</p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="books-subjects">
              {books.data.subjects.map((s) => (
                <SubjectBooks
                  key={s.id}
                  subject={s}
                  onAdd={() => setEditing({ subject: s, book: null })}
                  onEdit={(b) => setEditing({ subject: s, book: b })}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      {editing && (
        <BookDialog
          key={editing.book?.id ?? `new:${editing.subject.id}`}
          subject={editing.subject}
          book={editing.book}
          onClose={() => setEditing(null)}
        />
      )}
    </SectionCard>
  );
}

/** One subject with its books. */
function SubjectBooks({
  subject,
  onAdd,
  onEdit,
}: {
  subject: LessonEvalSubject;
  onAdd: () => void;
  onEdit: (book: LessonEvalBook) => void;
}) {
  const t = useTranslations('lessonEval.books');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const subjectWord = useSubjectWord();
  const bookWord = useBookWord();
  const toggle = useBookMutation((b: LessonEvalBook) => ({
    id: b.id,
    json: { isActive: !b.isActive },
  }));
  const name = displayName(subject.nameBn, subject.nameEn, locale);
  return (
    <li className="rounded-lg border" data-testid="books-subject">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <span className="font-semibold break-words">{name}</span>
        <ArabicName value={subject.nameAr} className="ms-0" />
        <InactiveBadge active={subject.isActive} />
        <Button size="sm" variant="outline" className="ms-auto" onClick={onAdd}>
          <PlusIcon aria-hidden />
          {t('add', { book: bookWord({ inText: true }) })}
        </Button>
      </div>
      {subject.books.length === 0 ? (
        <p className="text-muted-foreground px-3 py-3 text-sm">
          {t('noBooks', {
            book: bookWord({ inText: true }),
            subject: subjectWord({ inText: true }),
          })}
        </p>
      ) : (
        <ul className="flex flex-col divide-y">
          {subject.books.map((b) => {
            const bookName = displayName(b.nameBn, b.nameEn, locale);
            return (
              <li
                key={b.id}
                className="flex items-center gap-3 px-3 py-2.5"
                data-testid="books-row"
              >
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <span className="break-words">{bookName}</span>
                  <ArabicName value={b.nameAr} className="ms-0" />
                  <InactiveBadge active={b.isActive} />
                </span>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tSetup('rowActions', { name: bookName })}
                      >
                        <EllipsisVerticalIcon aria-hidden />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem onClick={() => onEdit(b)}>
                      <PencilIcon aria-hidden />
                      {tSetup('edit')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => toggle.mutate(b)}>
                      {b.isActive ? <PowerOffIcon aria-hidden /> : <PowerIcon aria-hidden />}
                      {b.isActive ? tSetup('deactivate') : tSetup('activate')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** POST or PATCH a book, then the lists (and the sheets' pickers) load again. */
function useBookMutation<I>(
  build: (input: I) => { id: string | null; json: Record<string, unknown> },
  onSuccess?: () => void,
) {
  const t = useTranslations('setup');
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const message = useSetupErrorMessage();
  return useMutation({
    mutationFn: (input: I) => {
      const { id, json } = build(input);
      return id
        ? client.api(`/lesson-eval/books/${id}`, { method: 'PATCH', json })
        : client.api('/lesson-eval/books', { method: 'POST', json });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lesson-eval', session?.tenant?.id] });
      toast.success(t('saved'));
      onSuccess?.();
    },
    onError: (e) => toast.error(message(e)),
  });
}

function BookDialog({
  subject,
  book,
  onClose,
}: {
  subject: LessonEvalSubject;
  book: LessonEvalBook | null;
  onClose: () => void;
}) {
  const t = useTranslations('lessonEval.books');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const bookWord = useBookWord();
  const fieldErrors = useFieldErrors();
  const [nameBn, setNameBn] = useState(book?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(book?.nameEn ?? '');
  const [nameAr, setNameAr] = useState(book?.nameAr ?? '');
  const [sortOrder, setSortOrder] = useState(String(book?.sortOrder ?? subject.books.length + 1));
  const save = useBookMutation(
    () => ({
      id: book?.id ?? null,
      json: {
        ...(book ? {} : { subjectId: subject.id }),
        nameBn,
        // Empty clears it.
        nameEn: nameEn.trim() || null,
        nameAr,
        sortOrder: Number(toAsciiDigits(sortOrder)) || 0,
      },
    }),
    onClose,
  );
  const errors = fieldErrors(save.error);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        book
          ? t('editTitle', { name: displayName(book.nameBn, book.nameEn, locale) })
          : t('addTitle', {
              subject: displayName(subject.nameBn, subject.nameEn, locale),
              book: bookWord({ inText: true }),
            })
      }
      submitLabel={tSetup('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="book-dialog"
    >
      <TextField
        id="book-name-bn"
        label={t('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        required
        maxLength={LESSON_BOOK_NAME_MAX}
        lang="bn"
        error={errors['nameBn']}
      />
      <TextField
        id="book-name-en"
        label={t('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        maxLength={LESSON_BOOK_NAME_MAX}
        lang="en"
        error={errors['nameEn']}
      />
      <TextField
        id="book-name-ar"
        label={tSetup('nameAr')}
        hint={tSetup('nameArHint')}
        value={nameAr}
        onChange={setNameAr}
        maxLength={120}
        lang="ar"
        dir="rtl"
        error={errors['nameAr']}
      />
      <TextField
        id="book-sort"
        label={tSetup('sortOrder')}
        value={sortOrder}
        onChange={setSortOrder}
        inputMode="numeric"
        className="sm:max-w-40"
        error={errors['sortOrder']}
      />
    </FormDialog>
  );
}
