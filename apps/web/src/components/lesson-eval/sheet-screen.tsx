'use client';

import {
  LESSON_EVAL_EDIT_DAYS,
  addDays,
  addMonths,
  formatCount,
  formatMonth,
  isIsoDate,
  type IsoDate,
  type LessonEvalSectionsResponse,
  type LessonEvalSheet,
} from '@jantrik/shared';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  CloudOffIcon,
  PrinterIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { listLessonEvalDrafts } from '@/lib/lesson-eval/drafts';
import { useLessonSheetController } from '@/lib/lesson-eval/use-sheet';
import { useMediaQuery } from '@/lib/media';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { DayView } from './day-view';
import { MonthGrid } from './month-grid';
import {
  NO_BOOK,
  sheetQuery,
  useLessonSections,
  useLessonSheet,
  type SheetParams,
} from './queries';
import { ProblemsList, UnsentBanner } from './sheet-kit';
import { LessonLoadError, MarkLegend, subjectBookName, useBookWord, useSubjectWord } from './text';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

type View = 'day' | 'month';

/** A section as people say it: "মীযান, ক". */
export const sectionText = (
  s: LessonEvalSectionsResponse['sections'][number]['section'],
  locale: Locale,
): string => `${displayName(s.classLevel.nameBn, s.classLevel.nameEn, locale)}, ${s.name}`;

/** A labelled select (the form kit's look, without its setup texts on this route). */
function PickSelect({
  id,
  label,
  value,
  onChange,
  options,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          'border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-(length:--input-fs) outline-none',
          'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3',
        )}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * `/lesson-eval`: pick the section, the subject, its book (when it has books) and the month, then
 * mark. The choice lives in the URL (`section`, `subject`, `book`, `month`, `date`, `view`), so a
 * reload or a shared link opens the same sheet; a single choice is taken by itself.
 */
export function LessonEvalScreen() {
  const t = useTranslations('lessonEval.sheet');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const subjectWord = useSubjectWord();
  const bookWord = useBookWord();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const wide = useMediaQuery('(min-width: 1024px)');
  const q = useLessonSections();

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    router.replace(`${pathname}?${next}`, { scroll: false });
  };

  if (q.isPending) return <Skeleton className="rounded-card h-40" />;
  if (q.isError) return <LessonLoadError onRetry={() => void q.refetch()} />;
  const data = q.data;
  const sectionWord = label('section', 'Section');
  const subjectLabel = subjectWord();
  if (data.sections.length === 0) {
    return (
      <div
        className="bg-card rounded-card flex flex-col items-center gap-2 border px-6 py-10 text-center"
        data-testid="lesson-no-sections"
      >
        <span className="bg-primary-soft text-primary-ink flex size-12 items-center justify-center rounded-xl">
          <ClipboardCheckIcon aria-hidden className="size-6" />
        </span>
        <p className="font-medium">
          {t('noSections', { section: label('section', 'Section', { inText: true }) })}
        </p>
        <p className="text-muted-foreground max-w-md text-sm">
          {t('noSectionsHint', {
            section: label('section', 'Section', { inText: true }),
            subject: subjectWord({ inText: true }),
          })}
        </p>
      </div>
    );
  }

  const thisMonth = data.today.slice(0, 7);
  const sectionId =
    params.get('section') ?? (data.sections.length === 1 ? data.sections[0]!.section.id : '');
  const entry = data.sections.find((x) => x.section.id === sectionId);
  // The pickers offer active subjects and books; a link opens an inactive one (read only).
  const allSubjects = entry?.subjects ?? [];
  const subjects = allSubjects.filter((x) => x.isActive);
  const subjectId = params.get('subject') ?? (subjects.length === 1 ? subjects[0]!.id : '');
  const subject = allSubjects.find((x) => x.id === subjectId);
  const allBooks = subject?.books ?? [];
  const books = allBooks.filter((b) => b.isActive);
  const bookParam = params.get('book');
  const linked = allBooks.find((b) => b.id === bookParam);
  // The book the link names; else "no book" when it says so; else a subject with active books
  // is marked per book (its only one taken by itself), one without them as a whole (null).
  const bookId: string | null =
    linked?.id ??
    (bookParam === NO_BOOK || books.length === 0 ? null : books.length === 1 ? books[0]!.id : '');
  const off = (name: string) => `${name} (${tCommon('inactive')})`;
  const subjectOptions = allSubjects
    .filter((x) => x.isActive || x.id === subject?.id)
    .map((x) => {
      const name = displayName(x.nameBn, x.nameEn, locale);
      return { value: x.id, label: x.isActive ? name : off(name) };
    });
  const bookOptions = [
    ...allBooks
      .filter((b) => b.isActive || b.id === linked?.id)
      .map((b) => {
        const name = displayName(b.nameBn, b.nameEn, locale);
        return { value: b.id, label: b.isActive ? name : off(name) };
      }),
    // Marks given before the subject had books, or the subject as a whole when its books are
    // all off (reached here only by an inactive book's link).
    ...(books.length > 0
      ? subject?.unbookedMarks || (bookId === null && bookParam === NO_BOOK)
        ? [
            {
              value: NO_BOOK,
              label: tCommon('noBookEarlier', { book: bookWord({ inText: true }) }),
            },
          ]
        : []
      : linked
        ? [{ value: NO_BOOK, label: tCommon('noBook', { book: bookWord({ inText: true }) }) }]
        : []),
  ];
  const rawMonth = params.get('month');
  const month = rawMonth && MONTH_RE.test(rawMonth) && rawMonth <= thisMonth ? rawMonth : thisMonth;
  const rawDate = params.get('date');
  const lastDay = addDays(`${addMonths(month, 1)}-01`, -1);
  const date: IsoDate =
    rawDate && isIsoDate(rawDate) && rawDate.slice(0, 7) === month && rawDate <= data.today
      ? rawDate
      : month === thisMonth
        ? data.today
        : lastDay;
  const rawView = params.get('view');
  const view: View = rawView === 'day' || rawView === 'month' ? rawView : wide ? 'month' : 'day';
  const sheetParams: SheetParams | null =
    entry && subject && bookId !== '' ? { sectionId, subjectId, bookId, month } : null;

  return (
    <div className="flex flex-col gap-4" data-testid="lesson-eval">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="lesson-picker">
        <PickSelect
          id="lesson-section"
          label={sectionWord}
          value={entry ? sectionId : ''}
          onChange={(v) => set({ section: v, subject: null, book: null, date: null })}
          placeholder={entry ? undefined : '—'}
          options={data.sections.map((x) => ({
            value: x.section.id,
            label: sectionText(x.section, locale),
          }))}
        />
        {entry && (
          <PickSelect
            id="lesson-subject"
            label={subjectLabel}
            value={subject ? subjectId : ''}
            onChange={(v) => set({ subject: v, book: null })}
            placeholder={subject ? undefined : '—'}
            options={subjectOptions}
          />
        )}
        {subject && (books.length > 0 || linked) && (
          <PickSelect
            id="lesson-book"
            label={bookWord()}
            value={bookId === null ? NO_BOOK : bookId}
            onChange={(v) => set({ book: v })}
            placeholder={bookId === '' ? '—' : undefined}
            options={bookOptions}
          />
        )}
      </div>
      {!entry ? (
        <p className="text-muted-foreground text-sm">
          {t('pickHint', {
            section: label('section', 'Section', { inText: true }),
            subject: subjectWord({ inText: true }),
            student: label('student', 'Student', { inText: true }),
          })}
        </p>
      ) : subjects.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('noSubjects', { subject: subjectWord({ inText: true }) })}
        </p>
      ) : !subject ? null : bookId === '' ? (
        <p className="text-muted-foreground text-sm">
          {t('pickBook', { book: bookWord({ inText: true }) })}
        </p>
      ) : null}
      <OtherDrafts data={data} open={sheetParams} />
      {sheetParams && (
        <SheetLoader
          key={`${sectionId}:${subjectId}:${bookId ?? '-'}:${month}`}
          p={sheetParams}
          view={view}
          date={date}
          thisMonth={thisMonth}
          onView={(v) => set({ view: v })}
          onMonth={(m) => set({ month: m === thisMonth ? null : m, date: null })}
          onDate={(d) =>
            set({ month: d.slice(0, 7) === thisMonth ? null : d.slice(0, 7), date: d })
          }
        />
      )}
    </div>
  );
}

/**
 * Sheets of this person with marks still on this phone (a sheet sends its marks when it opens):
 * a link to each that is not the open one, so nothing waits unseen.
 */
function OtherDrafts({
  data,
  open,
}: {
  data: LessonEvalSectionsResponse;
  open: SheetParams | null;
}) {
  const t = useTranslations('lessonEval.sheet');
  const locale = useLocale() as Locale;
  const { session } = useAuth();
  if (typeof window === 'undefined' || !session?.tenant) return null;
  const others = listLessonEvalDrafts(session.user.id, session.tenant.id).filter(
    (d) =>
      !open ||
      d.sectionId !== open.sectionId ||
      d.subjectId !== open.subjectId ||
      d.bookId !== open.bookId ||
      d.month !== open.month,
  );
  if (others.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2" data-testid="lesson-other-drafts">
      {others.map((d) => {
        const entry = data.sections.find((x) => x.section.id === d.sectionId);
        const subject = entry?.subjects.find((x) => x.id === d.subjectId);
        const book = subject?.books.find((b) => b.id === d.bookId) ?? null;
        const what = [
          entry ? sectionText(entry.section, locale) : null,
          subject ? subjectBookName(subject, book, locale) : null,
        ]
          .filter(Boolean)
          .join(' · ');
        const href = `/lesson-eval?${new URLSearchParams({
          section: d.sectionId,
          subject: d.subjectId,
          book: d.bookId ?? NO_BOOK,
          month: d.month,
        })}`;
        return (
          <li
            key={`${d.sectionId}:${d.subjectId}:${d.bookId ?? '-'}:${d.month}`}
            className="border-warning/40 bg-warning-soft flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm"
          >
            <CloudOffIcon aria-hidden className="text-warning size-5 shrink-0" />
            <span className="min-w-0 flex-1">
              {t('otherDrafts', {
                what: what || '—',
                month: formatMonth(d.month, locale),
                count: formatCount(d.count, locale),
              })}
            </span>
            <Link
              href={href}
              className="text-link inline-flex min-h-11 min-w-11 items-center justify-center font-medium underline-offset-4 hover:underline"
            >
              {t('openSheet')}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function SheetLoader(props: {
  p: SheetParams;
  view: View;
  date: IsoDate;
  thisMonth: string;
  onView: (v: View) => void;
  onMonth: (month: string) => void;
  onDate: (date: IsoDate) => void;
}) {
  const t = useTranslations('lessonEval.sheet');
  const q = useLessonSheet(props.p);
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.code === 'OUTSIDE_YEAR') {
      return (
        <Alert>
          <AlertDescription>{t('outsideYear')}</AlertDescription>
        </Alert>
      );
    }
    return <LessonLoadError onRetry={() => void q.refetch()} />;
  }
  // Never start from a snapshot in the cache (a mark saved since): wait for this visit's own load.
  if (q.isPending || !q.isFetchedAfterMount) return <Skeleton className="rounded-card h-72" />;
  return <Sheet sheet={q.data} {...props} />;
}

function Sheet({
  sheet,
  p,
  view,
  date,
  thisMonth,
  onView,
  onMonth,
  onDate,
}: {
  sheet: LessonEvalSheet;
  p: SheetParams;
  view: View;
  date: IsoDate;
  thisMonth: string;
  onView: (v: View) => void;
  onMonth: (month: string) => void;
  onDate: (date: IsoDate) => void;
}) {
  const t = useTranslations('lessonEval.sheet');
  const tCommon = useTranslations('lessonEval.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const subjectWord = useSubjectWord();
  const bookWord = useBookWord();
  const { controller, unsent } = useLessonSheetController(sheet);
  const prevMonth = addMonths(sheet.month, -1);
  const nextMonth = addMonths(sheet.month, 1);
  const lateEdits =
    sheet.writable !== null && sheet.writable.from < addDays(sheet.today, -LESSON_EVAL_EDIT_DAYS);
  return (
    <section className="flex flex-col gap-4" aria-labelledby="lesson-sheet-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="lesson-sheet-title" className="text-lg font-semibold">
          {subjectBookName(sheet.subject, sheet.book, locale)}
          {sheet.readOnly === 'BOOK_REQUIRED' &&
            ` · ${tCommon('noBookEarlier', { book: bookWord({ inText: true }) })}`}
          <span className="text-muted-foreground font-normal">
            {' '}
            · {sectionText(sheet.section, locale)}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label={t('month')}>
            <Button
              variant="outline"
              size="icon"
              aria-label={tCommon('prevMonth')}
              disabled={prevMonth < sheet.year.start.slice(0, 7)}
              onClick={() => onMonth(prevMonth)}
            >
              <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
            </Button>
            <span
              className="min-w-32 px-2 text-center font-medium"
              aria-live="polite"
              data-testid="lesson-month"
            >
              {formatMonth(sheet.month, locale)}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label={tCommon('nextMonth')}
              disabled={sheet.month >= thisMonth || nextMonth > sheet.year.end.slice(0, 7)}
              onClick={() => onMonth(nextMonth)}
            >
              <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
            </Button>
          </div>
          <SegmentedControl
            value={view}
            onChange={onView}
            label={t('view')}
            options={[
              { value: 'day', label: t('viewDay') },
              { value: 'month', label: t('viewMonth') },
            ]}
            testId="lesson-view"
          />
          <ButtonLink
            variant="outline"
            href={`/lesson-eval/print?${sheetQuery(p)}`}
            data-testid="lesson-print-link"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </ButtonLink>
        </div>
      </div>
      {sheet.readOnly && (
        <p
          className="bg-muted rounded-xl px-4 py-3 text-sm"
          role="status"
          data-testid="lesson-read-only"
        >
          {t(`readOnlyBecause.${sheet.readOnly}`, {
            section: label('section', 'Section', { inText: true }),
            subject: subjectWord({ inText: true }),
            book: bookWord({ inText: true }),
          })}
        </p>
      )}
      {lateEdits && <p className="text-muted-foreground text-sm">{t('lateEditHint')}</p>}
      <UnsentBanner controller={controller} unsent={unsent} />
      <ProblemsList controller={controller} />
      {sheet.students.length === 0 ? (
        <p className="bg-card rounded-card border px-6 py-10 text-center">
          {t('noStudents', { student: label('student', 'Student', { inText: true }) })}
        </p>
      ) : view === 'month' ? (
        <>
          <MarkLegend />
          <MonthGrid controller={controller} />
        </>
      ) : (
        <DayView controller={controller} date={date} onDate={onDate} />
      )}
    </section>
  );
}
