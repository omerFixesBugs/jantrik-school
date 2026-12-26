'use client';

import {
  OMR_LIMITS,
  OMR_OPTION_LABELS,
  formatCount,
  toAsciiDigits,
  toBanglaDigits,
  type OmrPrintView,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';
import { QrCodeSvg } from '@/components/documents/qr-code';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useExamQuery } from '@/lib/exams/api';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { LoadError } from './kit';
import './omr-print.css';

// OMR answer sheets' print (exam tools part 3a, ET-3a.8): A4 portrait, one page per sheet. Each
// student of the section gets a sheet with the name, roll and student code printed (ASCII), their
// bubbles shaded and a QR of the candidate id; then blank sheets. Four corner markers for the
// camera reader (3b); up to 100 questions of ক খ গ ঘ in columns of up to 25.

/** Columns of digit bubbles for a student code: its digits (letters are the same for everyone). */
const MAX_CODE_DIGITS = 12;
const codeDigits = (code: string) => toAsciiDigits(code).replace(/\D/g, '').slice(-MAX_CODE_DIGITS);

export function OmrPrintScreen() {
  const t = useTranslations('exams.omr.print');
  const { id: examId } = useParams<{ id: string }>();
  const params = useSearchParams();
  const subject = params.get('subject') ?? '';
  const section = params.get('section') ?? '';
  const count = Number(params.get('count'));
  const blank = Number(params.get('blank') ?? '0');
  const valid =
    !!subject &&
    !!section &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= OMR_LIMITS.questions &&
    Number.isInteger(blank) &&
    blank >= 0 &&
    blank <= OMR_LIMITS.blankSheets;
  const print = useExamQuery<OmrPrintView>(
    valid
      ? `/exams/${examId}/subjects/${encodeURIComponent(subject)}/omr/print?sectionId=${encodeURIComponent(section)}`
      : null,
  );
  const data = print.data;
  const locale = useLocale() as Locale;
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <Link
            href={`/exams/${examId}/omr?${new URLSearchParams({ subject, tab: 'print', section })}`}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 text-sm"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {t('back')}
          </Link>
          <span className="flex-1" />
          {data && (
            <span className="text-muted-foreground text-sm" data-testid="omr-print-summary">
              {t('sheets', {
                students: formatCount(data.students.length, locale),
                blank: formatCount(blank, locale),
              })}
            </span>
          )}
          <Button onClick={() => window.print()} disabled={!data} data-testid="omr-print-button">
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
        {!valid ? (
          <Alert>
            <AlertDescription>{t('badParams')}</AlertDescription>
          </Alert>
        ) : print.isLoading ? (
          <Skeleton className="h-[60vh] rounded-xl" />
        ) : print.error || !data ? (
          <LoadError error={print.error} onRetry={() => void print.refetch()} />
        ) : (
          <div className="-mx-1 overflow-x-auto px-1">
            <div className="omr-print print-area flex w-max flex-col gap-6">
              {data.students.map((s) => (
                <OmrSheet key={s.studentId} data={data} count={count} student={s} />
              ))}
              {Array.from({ length: blank }, (_, i) => (
                <OmrSheet key={`blank-${i}`} data={data} count={count} student={null} />
              ))}
            </div>
          </div>
        )}
      </div>
    </PageGate>
  );
}

function OmrSheet({
  data,
  count,
  student,
}: {
  data: OmrPrintView;
  count: number;
  student: OmrPrintView['students'][number] | null;
}) {
  const t = useTranslations('exams.omr.sheet');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const name = (x: { nameBn: string | null; nameEn: string | null }) =>
    displayName(x.nameBn, x.nameEn, locale);
  const roll = student?.roll != null ? String(student.roll).padStart(4, '0').slice(-4) : null;
  const longest = Math.max(4, ...data.students.map((s) => codeDigits(s.studentCode).length));
  const code = student ? codeDigits(student.studentCode).padStart(longest, ' ') : null;
  const columns = Math.min(4, Math.ceil(count / 25));
  const rows = Math.ceil(count / columns);
  return (
    <article
      className="omr-sheet"
      data-testid={student ? 'omr-sheet' : 'omr-sheet-blank'}
      data-student={student?.studentId}
    >
      {(['tl', 'tr', 'bl', 'br'] as const).map((at) => (
        <span key={at} className="omr-mark" data-at={at} aria-hidden />
      ))}
      <header className="omr-head">
        <p className="omr-inst">{name(data.institute)}</p>
        <p>
          {name(data.exam)}{' '}
          {locale === 'bn' ? toBanglaDigits(data.exam.academicYear) : data.exam.academicYear}
        </p>
        <p className="omr-title">{t('title')}</p>
        <p>
          {name(data.classLevel)} · {label('section', t('section'))}: {data.section.name} ·{' '}
          {t('subject')}: {name(data.subject)} (<span dir="ltr">{data.subject.code}</span>)
        </p>
      </header>
      <section className="omr-box omr-id">
        <div className="omr-who">
          <p className="omr-field">
            <span>{t('name')}:</span>
            <span>{student ? name(student) : ''}</span>
          </p>
          <p className="omr-field">
            <span>{t('roll')}:</span>
            <span className="omr-ascii" dir="ltr">
              {student?.roll ?? ''}
            </span>
          </p>
          <p className="omr-field">
            <span>{t('code')}:</span>
            <span className="omr-ascii" dir="ltr" data-testid="omr-sheet-code">
              {student?.studentCode ?? ''}
            </span>
          </p>
          {student && (
            <div className="omr-qr" data-testid="omr-sheet-qr">
              <QrCodeSvg value={student.candidateId} />
            </div>
          )}
        </div>
        <DigitBubbles title={t('roll')} digits={roll ?? '    '} />
        <DigitBubbles title={t('code')} digits={code ?? ' '.repeat(longest)} />
        <div className="omr-group">
          <span className="omr-group-title">{t('set')}</span>
          <div className="omr-col">
            {OMR_OPTION_LABELS.map((l) => (
              <span key={l} className="omr-bubble">
                {l}
              </span>
            ))}
          </div>
        </div>
      </section>
      <section
        className="omr-box omr-answers"
        style={{ '--omr-rows': rows } as CSSProperties}
        data-testid="omr-sheet-answers"
      >
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="omr-q">
            <span className="omr-q-n">{formatCount(i + 1, locale)}</span>
            {OMR_OPTION_LABELS.map((l) => (
              <span key={l} className="omr-bubble">
                {l}
              </span>
            ))}
          </div>
        ))}
      </section>
      <footer className="omr-foot">
        <p className="min-w-0 flex-1">{t('rules')}</p>
        <p className="omr-sign">{t('signature')}</p>
      </footer>
    </article>
  );
}

/** A number's digit columns: a box with the digit written, then 0–9, its digit shaded. */
function DigitBubbles({ title, digits }: { title: string; digits: string }) {
  return (
    <div className="omr-group">
      <span className="omr-group-title">{title}</span>
      <div className="omr-cols" dir="ltr">
        {Array.from(digits).map((d, i) => (
          <div key={i} className="omr-col">
            <span className="omr-digit-box">{d.trim()}</span>
            {Array.from({ length: 10 }, (_, n) => (
              <span key={n} className="omr-bubble" data-on={String(n) === d ? '' : undefined}>
                {n}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
