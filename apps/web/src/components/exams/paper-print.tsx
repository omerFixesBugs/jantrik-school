'use client';

import {
  CQ_PART_LABELS,
  MCQ_OPTION_LABELS,
  MCQ_STATEMENTS_PROMPT,
  MCQ_STATEMENT_LABELS,
  PAPER_PRINT_WORDS,
  PAPER_SET_CODES,
  formatPaperMinutes,
  formatQuestionNumber,
  questionDir,
  toBanglaDigits,
  type PaperSetCode,
  type QuestionPaperLanguage,
  type QuestionPaperPrint,
  type QuestionPictureRef,
} from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ToggleField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage } from '@/lib/authed-image';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { LoadError } from './kit';

// A locked question paper's print (phase 2 item 2b, P2-2.20): A4 portrait, the institute's logo,
// name and address, the MCQs of the set chosen in two columns, each CQ in one block, the set's
// answer key on its own page (it can be left off). Every opening is audited by the API, so the
// print is fetched once per opening (never again on focus, never kept for the next opening).

export function PaperPrintScreen() {
  const t = useTranslations('exams.papers.print');
  const { id: examId, paperId } = useParams<{ id: string; paperId: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const { client, session } = useAuth();
  const examSubjectId = params.get('subject');
  const setCode: PaperSetCode =
    PAPER_SET_CODES.find((c) => c === params.get('set')) ?? PAPER_SET_CODES[0];
  const [withCq, setWithCq] = useState(true);
  const [withKey, setWithKey] = useState(true);
  const base = `/exams/${examId}/subjects/${examSubjectId}/papers/${paperId}`;
  const path = `${base}/print?set=${encodeURIComponent(setCode)}`;
  const print = useQuery({
    // Not under 'exams': a write elsewhere must not fetch (and audit) the print again.
    queryKey: ['paper-print', session?.tenant?.id, path],
    queryFn: () => client.api<QuestionPaperPrint>(path),
    enabled: !!examSubjectId,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const data = print.data;
  const builder = `/exams/${examId}/papers/${paperId}?subject=${examSubjectId}`;
  const pick = (code: PaperSetCode) =>
    router.replace(
      `/exams/${examId}/papers/${paperId}/print?subject=${examSubjectId}&set=${encodeURIComponent(code)}`,
      { scroll: false },
    );

  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <Link
            href={builder}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 text-sm"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {t('back')}
          </Link>
          <span className="flex-1" />
          {data && data.sets.length > 1 && (
            <SegmentedControl<PaperSetCode>
              label={t('set')}
              value={setCode}
              onChange={pick}
              options={data.sets.map((c) => ({ value: c, label: t('setOption', { set: c }) }))}
              testId="paper-print-set"
            />
          )}
          <Button onClick={() => window.print()} disabled={!data} data-testid="paper-print-button">
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
        {data && (
          <div className="flex flex-wrap gap-x-6 gap-y-2 print:hidden">
            {data.cq.questions.length > 0 && data.mcq.questions.length > 0 && (
              <ToggleField
                id="paper-print-cq"
                checked={withCq}
                onChange={setWithCq}
                label={t('withCq')}
              />
            )}
            {data.key.length > 0 && (
              <ToggleField
                id="paper-print-key"
                checked={withKey}
                onChange={setWithKey}
                label={t('withKey')}
                hint={t('withKeyHint')}
              />
            )}
          </div>
        )}
        {print.isLoading ? (
          <Skeleton className="h-[60vh] rounded-xl" />
        ) : print.error instanceof ApiError && print.error.code === 'PARTS_CHANGED' ? (
          // The subject's parts moved after the lock: a retry would not help; the builder unlocks.
          <Alert variant="destructive" data-testid="paper-print-parts-changed">
            <AlertDescription>{t('partsChanged')}</AlertDescription>
          </Alert>
        ) : print.error || !data ? (
          <LoadError error={print.error} onRetry={() => void print.refetch()} />
        ) : (
          <PaperSheets data={data} base={base} withCq={withCq} withKey={withKey} />
        )}
      </div>
    </PageGate>
  );
}

/** An A4 sheet on screen (black on white whatever the theme); on paper the page itself. */
const SHEET =
  'paper-sheet flex w-full max-w-[210mm] flex-col gap-3 rounded-md border border-neutral-300 bg-white p-4 text-neutral-950 shadow-sm sm:p-[12mm]';

/** The sheets as they print: black on white in the paper's language, whatever the screen's. */
function PaperSheets({
  data,
  base,
  withCq,
  withKey,
}: {
  data: QuestionPaperPrint;
  base: string;
  withCq: boolean;
  withKey: boolean;
}) {
  const lang = data.language;
  const w = PAPER_PRINT_WORDS[lang];
  const num = (n: number) => formatQuestionNumber(n, lang);
  const hasMcq = data.mcq.questions.length > 0;
  const hasCq = data.cq.questions.length > 0 && (withCq || !hasMcq);
  return (
    <div className="paper-print print-area flex flex-col items-center gap-6" lang={lang}>
      {hasMcq && (
        <article className={SHEET} data-testid="paper-sheet-mcq">
          <PaperHeader data={data} showSet />
          <SectionHead
            title={w.mcq}
            minutes={data.mcq.minutes}
            fullMarks={data.mcq.fullMarks}
            lang={lang}
          />
          <p className="paper-note text-sm">
            {w.answerAll} {w.rightMargin}
          </p>
          {data.instructions && (
            <p className="paper-note text-sm whitespace-pre-line">{data.instructions}</p>
          )}
          <ol
            className="paper-mcqs gap-x-8 sm:columns-2 print:columns-2"
            data-testid="paper-print-mcqs"
          >
            {data.mcq.questions.map((q) => {
              const labels = MCQ_OPTION_LABELS[q.language];
              return (
                <li
                  key={q.itemId}
                  className="paper-mcq mb-3 flex break-inside-avoid flex-col gap-1"
                  lang={q.language}
                  dir={questionDir(q.language)}
                  data-testid="paper-print-mcq"
                >
                  <p className="flex gap-1.5">
                    <span className="shrink-0 font-semibold">{num(q.number)}.</span>
                    <span className="min-w-0 flex-1 break-words whitespace-pre-line">{q.stem}</span>
                  </p>
                  {q.picture && <PrintPicture base={base} itemId={q.itemId} picture={q.picture} />}
                  {q.statements && (
                    <>
                      <ol className="ps-5">
                        {q.statements.map((s, i) => (
                          <li key={i} className="flex gap-1.5">
                            <span className="w-6 shrink-0" dir="ltr">
                              {MCQ_STATEMENT_LABELS[i]}.
                            </span>
                            <span className="min-w-0 break-words">{s}</span>
                          </li>
                        ))}
                      </ol>
                      <p className="ps-5">{MCQ_STATEMENTS_PROMPT[q.language]}</p>
                    </>
                  )}
                  <ol className="grid grid-cols-2 gap-x-3 ps-5">
                    {q.options.map((o, i) => (
                      <li key={i} className="flex gap-1.5">
                        <span className="shrink-0">({labels[i]})</span>
                        <span className="min-w-0 break-words">{o}</span>
                      </li>
                    ))}
                  </ol>
                </li>
              );
            })}
          </ol>
        </article>
      )}
      {hasCq && (
        <article className={SHEET} data-testid="paper-sheet-cq">
          <PaperHeader data={data} showSet={false} />
          <SectionHead
            title={w.cq}
            minutes={data.cq.minutes}
            fullMarks={data.cq.fullMarks}
            lang={lang}
          />
          <p className="paper-note text-sm">
            {data.cq.answerCount < data.cq.questions.length
              ? w.answerAny(num(data.cq.answerCount), num(data.cq.questions.length))
              : w.answerAll}{' '}
            {w.rightMargin}
          </p>
          {data.instructions && !hasMcq && (
            <p className="paper-note text-sm whitespace-pre-line">{data.instructions}</p>
          )}
          <ol className="flex flex-col gap-4">
            {data.cq.questions.map((q) => {
              const labels = CQ_PART_LABELS[q.language];
              return (
                <li
                  key={q.itemId}
                  className="paper-cq flex break-inside-avoid flex-col gap-1.5"
                  lang={q.language}
                  dir={questionDir(q.language)}
                  data-testid="paper-print-cq"
                >
                  <p className="flex gap-1.5">
                    <span className="shrink-0 font-semibold">{num(q.number)}.</span>
                    <span className="min-w-0 flex-1 break-words whitespace-pre-line">{q.stem}</span>
                  </p>
                  {q.picture && <PrintPicture base={base} itemId={q.itemId} picture={q.picture} />}
                  <ol className="flex flex-col gap-1 ps-6">
                    {q.parts.map((p, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <span className="w-6 shrink-0">{labels[i]}.</span>
                        <span className="min-w-0 flex-1 break-words whitespace-pre-line">
                          {p.text}
                        </span>
                        <span className="w-6 shrink-0 text-end tabular-nums">
                          {formatQuestionNumber(p.marks, q.language)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </li>
              );
            })}
          </ol>
        </article>
      )}
      {hasMcq && withKey && (
        <article className={cn(SHEET, 'paper-key')} data-testid="paper-sheet-key">
          <PaperHeader data={data} showSet />
          <h2 className="text-center text-base font-semibold">
            {w.key} · {w.set} {data.setCode}
          </h2>
          <ol
            className="paper-key-grid grid grid-cols-3 gap-x-6 sm:grid-cols-5 print:grid-cols-5"
            data-testid="paper-print-key"
          >
            {data.key.map((k) => (
              <li key={k.number} className="flex gap-2 border-b py-1" data-testid="paper-key-row">
                <span className="w-8 tabular-nums">{num(k.number)}.</span>
                <span className="font-semibold" lang={k.language}>
                  {MCQ_OPTION_LABELS[k.language][k.answer]}
                </span>
              </li>
            ))}
          </ol>
        </article>
      )}
    </div>
  );
}

/** The letterhead: logo, name and address from the institute's profile; the exam, class, subject. */
function PaperHeader({ data, showSet }: { data: QuestionPaperPrint; showSet: boolean }) {
  const lang = data.language;
  const w = PAPER_PRINT_WORDS[lang];
  const name = (bn: string | null, en: string | null) => displayName(bn, en, lang);
  const logo = useAuthedImage(
    data.institute.logoFileId ? '/institute/profile/logo' : null,
    data.institute.logoFileId,
  );
  const address = name(data.institute.addressBn, data.institute.addressEn);
  return (
    <header className="paper-head relative flex flex-col items-center gap-0.5 text-center">
      {showSet && (
        <p
          className="absolute end-0 top-0 rounded border border-black px-2 py-0.5 text-sm font-semibold"
          data-testid="paper-print-setcode"
        >
          {w.set}: {data.setCode}
        </p>
      )}
      <div className="flex items-center justify-center gap-3">
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the logo
          <img src={logo} alt="" className="size-14 object-contain" />
        )}
        <div className="flex flex-col items-center">
          <p className="text-lg font-semibold" data-testid="paper-print-institute">
            {name(data.institute.nameBn, data.institute.nameEn)}
          </p>
          {address && <p className="text-xs">{address}</p>}
        </div>
      </div>
      <p className="text-base font-semibold">
        {name(data.exam.nameBn, data.exam.nameEn)} {formatYear(data.exam.academicYear, lang)}
      </p>
      <p className="text-sm">
        {w.class}: {name(data.classLevel.nameBn, data.classLevel.nameEn)} · {w.subject}:{' '}
        {name(data.subject.nameBn, data.subject.nameEn)}
      </p>
    </header>
  );
}

/** "সময়: ৩০ মিনিট · পূর্ণমান: ৩০" under the section's name. */
function SectionHead({
  title,
  minutes,
  fullMarks,
  lang,
}: {
  title: string;
  minutes: number | null;
  fullMarks: number;
  lang: QuestionPaperLanguage;
}) {
  const w = PAPER_PRINT_WORDS[lang];
  return (
    <div className="flex flex-col gap-0.5 border-y border-black py-1">
      <h2 className="text-center text-base font-semibold">{title}</h2>
      <p className={cn('flex text-sm', minutes === null ? 'justify-end' : 'justify-between')}>
        {minutes !== null && (
          <span>
            {w.time}: {formatPaperMinutes(minutes, lang)}
          </span>
        )}
        <span>
          {w.fullMarks}: {formatQuestionNumber(fullMarks, lang)}
        </span>
      </p>
    </div>
  );
}

/** The academic year's name in the paper's digits ("2026" → "২০২৬", no grouping). */
function formatYear(year: string, lang: QuestionPaperLanguage): string {
  return lang === 'bn' ? toBanglaDigits(year) : year;
}

function PrintPicture({
  base,
  itemId,
  picture,
}: {
  base: string;
  itemId: string;
  picture: QuestionPictureRef;
}) {
  const url = useAuthedImage(`${base}/items/${itemId}/picture`, picture.id);
  if (!url) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the stored picture
    <img src={url} alt="" className="mx-auto max-h-48 max-w-full object-contain" />
  );
}
