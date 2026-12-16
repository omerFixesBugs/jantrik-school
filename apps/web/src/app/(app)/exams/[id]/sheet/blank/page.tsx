'use client';

import { formatCount, formatDate, formatIdentifier, type MarkSheetView } from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { sheetHref } from '@/components/exams/exam-links';
import { LoadError, useName } from '@/components/exams/kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useExamQuery } from '@/lib/exams/api';
import { useLabel, useMeContext } from '@/lib/hooks';

/**
 * A blank marks sheet of one subject and section, to print and fill in by hand: the students by
 * roll, an empty column per part with its full marks, the total, and lines to sign (queue item 2).
 * The same data and access as marks entry (GET /exams/sheets), printed like the register.
 */
export default function BlankMarkSheetPage() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const t = useTranslations('exams.marks');
  const locale = useLocale() as Locale;
  const name = useName();
  const label = useLabel();
  const { data: context } = useMeContext();
  const examSubjectId = params.get('subject') ?? '';
  const sectionId = params.get('section') ?? '';
  const sheet = useExamQuery<MarkSheetView>(
    examSubjectId && sectionId
      ? `/exams/sheets?${new URLSearchParams({ examSubjectId, sectionId })}`
      : null,
  );
  const v = sheet.data;
  const f = (n: number) => formatCount(n, locale);
  const parts = v?.examSubject.components ?? [];
  // One part: its column is the total already.
  const withTotal = parts.length > 1;

  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Link
            href={sheetHref(id, examSubjectId, sectionId)}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) w-fit items-center gap-1 text-sm"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {t('blank.back')}
          </Link>
          <Button
            onClick={() => window.print()}
            disabled={!v || parts.length === 0}
            data-testid="blank-sheet-print"
          >
            <PrinterIcon aria-hidden />
            {t('blank.print')}
          </Button>
        </div>
        {!examSubjectId || !sectionId ? (
          <p className="text-muted-foreground text-sm">{t('blank.missing')}</p>
        ) : sheet.isPending ? (
          <Skeleton className="rounded-card h-72" />
        ) : sheet.isError || !v ? (
          <LoadError error={sheet.error} onRetry={() => void sheet.refetch()} />
        ) : parts.length === 0 ? (
          <Alert data-testid="blank-sheet-no-parts">
            <AlertDescription>{t('noParts')}</AlertDescription>
          </Alert>
        ) : (
          // Portrait A4 with only the sheet on paper (the exams' print isolation, globals.css).
          <div className="exam-print print-area flex flex-col gap-4" data-testid="blank-sheet">
            <p className="text-muted-foreground text-sm print:hidden">{t('blank.hint')}</p>
            <header className="flex flex-col gap-1">
              <p className="text-lg font-semibold">{context?.tenant.name}</p>
              <h2 className="text-xl font-semibold">
                {t('blank.title', { exam: name(v.exam), subject: name(v.examSubject.subject) })}
              </h2>
              <p className="text-sm">
                {name(v.section.classLevel)}, {v.section.name}
                {' · '}
                {t('blank.fullMarks', { full: f(v.examSubject.fullMarks) })}
                {v.examSubject.examDate &&
                  ` · ${t('blank.examDate', { date: formatDate(v.examSubject.examDate, locale) })}`}
              </p>
              <p className="text-muted-foreground text-sm print:text-black">
                {t('blank.absentKey', { ab: t('absentShort') })}
              </p>
            </header>
            {v.students.length === 0 ? (
              <p className="text-muted-foreground">
                {t('blank.noStudents', { section: label('section', 'Section', { inText: true }) })}
              </p>
            ) : (
              <div className="bg-card overflow-x-auto rounded-xl border print:mt-4 print:overflow-visible print:rounded-none print:border-0">
                <table className="register-table w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr>
                      <th scope="col" className="w-14 border-b px-2 py-2 text-left font-medium">
                        {t('blank.roll')}
                      </th>
                      <th scope="col" className="border-b border-l px-2 py-2 text-left font-medium">
                        {t('blank.name')}
                      </th>
                      {parts.map((c) => (
                        <th
                          key={c.key}
                          scope="col"
                          className="w-24 border-b border-l px-2 py-2 text-center font-medium"
                        >
                          {name(c)}
                          <span className="text-muted-foreground block text-xs font-normal print:text-black">
                            {t('blank.outOf', { full: f(c.fullMarks) })}
                          </span>
                        </th>
                      ))}
                      {withTotal && (
                        <th
                          scope="col"
                          className="w-24 border-b border-l px-2 py-2 text-center font-medium"
                        >
                          {t('blank.total')}
                          <span className="text-muted-foreground block text-xs font-normal print:text-black">
                            {t('blank.outOf', { full: f(v.examSubject.fullMarks) })}
                          </span>
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {v.students.map((s) => (
                      <tr key={s.studentId} data-testid="blank-sheet-row">
                        <td className="border-b px-2 py-1 tabular-nums">
                          {s.roll != null ? formatIdentifier(s.roll) : ''}
                        </td>
                        <th
                          scope="row"
                          className="border-b border-l px-2 py-1 text-left font-normal"
                        >
                          <span className="block leading-snug">{name(s)}</span>
                          <span className="text-muted-foreground block text-xs tabular-nums print:text-black">
                            {formatIdentifier(s.studentCode)}
                          </span>
                        </th>
                        {parts.map((c) => (
                          <td key={c.key} className="h-11 border-b border-l" />
                        ))}
                        {withTotal && <td className="h-11 border-b border-l" />}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <footer className="mt-6 grid grid-cols-1 gap-8 text-sm break-inside-avoid sm:grid-cols-3 print:grid-cols-3">
              {(['examiner', 'checkedBy', 'date'] as const).map((k) => (
                <p key={k} className="border-t border-current pt-1">
                  {t(`blank.${k}`)}
                </p>
              ))}
            </footer>
          </div>
        )}
      </div>
    </PageGate>
  );
}
