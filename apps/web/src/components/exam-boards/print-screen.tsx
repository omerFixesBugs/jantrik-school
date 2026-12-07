'use client';

import {
  boardFeeTotals,
  formatBdPhone,
  formatBoardSerial,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTaka,
  printSelection,
  type BoardCandidateView,
  type BoardListResponse,
} from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { LoadError } from '@/components/exams/kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuthedImage, useAuthedImageState } from '@/lib/authed-image';
import { useBoardQuery } from '@/lib/exam-boards/api';
import { parseBoardPrint } from '@/lib/exam-boards/print';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { Arabic, BackLink, BoardLogo, useExamYearText } from './kit';

// The printed registration forms (BR-10: one A4 portrait page per candidate) and the candidate
// list with the fee total (BR-11: A4 landscape), the Hifz prints' isolation and named pages
// (globals.css → .board-print). Every layout is a default (verify against a real Befaq form):
// the note is on the print dialog, never on the page.

/** `/exams/boards/print?year&marhala&kind&pick[&sel][&from&to]` (a bad link: a message). */
export function BoardPrintScreen() {
  const t = useTranslations('exams.boards.print');
  const params = useSearchParams();
  const request = parseBoardPrint(params);
  const q = useBoardQuery<BoardListResponse>(
    request ? `/exam-boards/years/${request.yearId}/marhalas/${request.marhalaId}` : null,
  );
  if (!request) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('badLink')}</AlertDescription>
      </Alert>
    );
  }
  if (q.isError) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isPending) return <Skeleton className="h-96" />;
  const rows = printSelection(q.data.candidates, request.choice);
  return (
    <PrintFrame
      data={q.data}
      count={rows.length}
      kind={request.kind}
      back={`/exams/boards/years/${request.yearId}/${request.marhalaId}`}
    >
      {request.kind === 'FORMS' ? (
        rows.map((c) => <RegistrationForm key={c.id} data={q.data} candidate={c} />)
      ) : (
        <CandidateList data={q.data} rows={rows} />
      )}
    </PrintFrame>
  );
}

function PrintFrame({
  data,
  count,
  kind,
  back,
  children,
}: {
  data: BoardListResponse;
  count: number;
  kind: 'FORMS' | 'LIST';
  back: string;
  children: ReactNode;
}) {
  const t = useTranslations('exams.boards.print');
  const locale = useLocale() as Locale;
  const [waiting, setWaiting] = useState(false);
  // The board's logo (both prints) and the institute's (the forms): Print waits until they are
  // fetched (or failed), the same fetches the pages show them from.
  const boardLogo = useAuthedImageState(
    data.board.logoFileId ? `/exam-boards/${data.board.id}/logo` : null,
    data.board.logoFileId,
  );
  const instituteLogo = useAuthedImageState(
    kind === 'FORMS' && data.institute.logoFileId ? '/institute/profile/logo' : null,
    data.institute.logoFileId,
  );
  const logosIn = boardLogo.settled && instituteLogo.settled;
  // Arabic is shaped by Noto Naskh Arabic, and the logos must be drawn: print once the fonts are
  // in and every image on the pages is decoded (BR-10).
  const print = () => {
    setWaiting(true);
    const images = Array.from(document.querySelectorAll<HTMLImageElement>('.board-print img'));
    void Promise.all([
      document.fonts.ready,
      ...images.map((img) => img.decode().catch(() => undefined)),
    ]).then(() => {
      setWaiting(false);
      window.print();
    });
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href={back}>{t('back')}</BackLink>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-muted-foreground text-sm" data-testid="board-print-count">
            {kind === 'FORMS'
              ? t('formsCount', { count, n: formatCount(count, locale) })
              : t('rowsCount', { count, n: formatCount(count, locale) })}
          </span>
          <Button
            onClick={print}
            disabled={count === 0 || waiting || !logosIn}
            className="min-h-11"
            data-testid="board-print-button"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
      </div>
      {data.list.finalizedAt === null && (
        <Alert className="print:hidden">
          <AlertDescription>{t('draftWarning')}</AlertDescription>
        </Alert>
      )}
      {count === 0 ? (
        <p className="text-muted-foreground print:hidden" data-testid="board-print-empty">
          {t('nothing')}
        </p>
      ) : (
        <div
          className={cn(
            'board-print print-area flex flex-col gap-6',
            kind === 'FORMS' ? 'board-forms' : 'board-list',
          )}
          data-testid={kind === 'FORMS' ? 'board-print-forms' : 'board-print-list'}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** The board's head: logo, names in Bangla and Arabic, address; then the title and lines. */
function BoardHeader({
  data,
  title,
  children,
}: {
  data: BoardListResponse;
  title: ReactNode;
  children?: ReactNode;
}) {
  const locale = useLocale() as Locale;
  const yearText = useExamYearText();
  const b = data.board;
  const address = locale === 'bn' ? (b.addressBn ?? b.addressEn) : (b.addressEn ?? b.addressBn);
  return (
    <header className="flex flex-col items-center gap-1 text-center">
      <div className="flex items-center justify-center gap-3">
        <BoardLogo board={b} className="size-16" />
        <div className="flex flex-col items-center">
          <p className="text-lg font-semibold" data-testid="board-print-board">
            {displayName(b.nameBn, b.nameEn, locale)}
          </p>
          <Arabic value={b.nameAr} className="text-base" />
          {address && <p className="text-xs">{address}</p>}
          <Arabic value={b.addressAr} className="text-xs" />
        </div>
      </div>
      <h1 className="mt-1 text-lg font-semibold">{title}</h1>
      <p className="text-sm font-medium" data-testid="board-print-year">
        {yearText(data.year)}
      </p>
      {children}
    </header>
  );
}

/** "term: value" pairs in a wrapping row. */
function Facts({ facts }: { facts: { term: string; value: ReactNode }[] }) {
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      {facts.map((f) => (
        <div key={f.term} className="flex gap-1">
          <dt>{f.term}:</dt>
          <dd className="font-medium">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function useInstitute(data: BoardListResponse) {
  const locale = useLocale() as Locale;
  const i = data.institute;
  return {
    name: (locale === 'bn' ? (i.nameBn ?? i.nameEn) : (i.nameEn ?? i.nameBn)) ?? i.name,
    address: locale === 'bn' ? (i.addressBn ?? i.addressEn) : (i.addressEn ?? i.addressBn),
    phone: i.phone ? formatBdPhone(i.phone) : null,
    headTitle:
      (locale === 'bn' ? (i.headTitleBn ?? i.headTitleEn) : (i.headTitleEn ?? i.headTitleBn)) ??
      null,
    headName:
      (locale === 'bn' ? (i.headNameBn ?? i.headNameEn) : (i.headNameEn ?? i.headNameBn)) ?? null,
  };
}

function Signature({ role, name, note }: { role: string; name?: string | null; note: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 border-t border-current pt-1 text-center text-sm">
      <span className="font-medium">{role}</span>
      {name && <span>{name}</span>}
      <span className="text-xs">{note}</span>
    </div>
  );
}

/** One candidate's registration form: one A4 portrait page (BR-10). */
function RegistrationForm({
  data,
  candidate: c,
}: {
  data: BoardListResponse;
  candidate: BoardCandidateView;
}) {
  const t = useTranslations('exams.boards.print');
  const tf = useTranslations('exams.boards.field');
  const locale = useLocale() as Locale;
  const institute = useInstitute(data);
  const instituteLogo = useAuthedImage(
    data.institute.logoFileId ? '/institute/profile/logo' : null,
    data.institute.logoFileId,
  );
  const marhala = displayName(data.marhala.nameBn, data.marhala.nameEn, locale);
  const people: { who: string; bn: string | null; en: string | null; ar: string | null }[] = [
    { who: tf('candidate'), bn: c.nameBn, en: c.nameEn, ar: c.nameAr },
    { who: tf('father'), bn: c.fatherNameBn, en: c.fatherNameEn, ar: c.fatherNameAr },
    { who: tf('mother'), bn: c.motherNameBn, en: c.motherNameEn, ar: c.motherNameAr },
  ];
  return (
    <article
      className="board-page bg-card flex flex-col gap-4 rounded-xl border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none"
      data-testid="board-form"
    >
      <BoardHeader
        data={data}
        title={
          <span className="flex flex-wrap items-baseline justify-center gap-x-3">
            <span>{t('formTitle')}</span>
            <Arabic value={t('formTitleAr')} />
          </span>
        }
      />
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Facts
            facts={[
              {
                term: t('serial'),
                value: (
                  <span data-testid="board-form-serial">
                    {formatBoardSerial(c.serialNo, locale)}
                  </span>
                ),
              },
              {
                term: t('registrationNo'),
                value: c.registrationNo ? formatIdentifier(c.registrationNo) : '____________',
              },
            ]}
          />
          <Facts
            facts={[
              {
                term: t('marhala'),
                value: (
                  <span className="flex flex-wrap gap-x-2">
                    {marhala}
                    <Arabic value={data.marhala.nameAr} />
                  </span>
                ),
              },
            ]}
          />
          <Facts
            facts={[
              {
                term: t('markaz'),
                value: (
                  <span className="flex flex-wrap gap-x-2">
                    {data.list.markazNameBn ?? '____________'}
                    <Arabic value={data.list.markazNameAr} />
                    {data.list.markazCode && (
                      <span>({formatIdentifier(data.list.markazCode)})</span>
                    )}
                  </span>
                ),
              },
            ]}
          />
          <div className="flex items-center gap-2 text-sm">
            {instituteLogo && (
              // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the logo
              <img src={instituteLogo} alt="" className="size-8 object-contain" />
            )}
            <Facts
              facts={[
                { term: t('institute'), value: institute.name },
                {
                  term: t('ilhaqNo'),
                  value: data.board.ilhaqNo ? formatIdentifier(data.board.ilhaqNo) : '________',
                },
              ]}
            />
          </div>
          {institute.address && <p className="text-xs">{institute.address}</p>}
        </div>
        <div
          className="flex h-[40mm] w-[30mm] shrink-0 items-center justify-center border border-dashed border-current p-1 text-center text-xs"
          aria-label={t('photo')}
        >
          {t('photo')}
        </div>
      </div>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="w-[18%] border p-1.5 text-start">{tf('who')}</th>
            <th className="border p-1.5 text-start">{tf('bangla')}</th>
            <th className="border p-1.5 text-start">{tf('english')}</th>
            <th className="border p-1.5 text-right">{tf('arabic')}</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.who}>
              <th className="border p-1.5 text-start font-medium">{p.who}</th>
              <td className="h-9 border p-1.5" lang="bn">
                {p.bn}
              </td>
              <td className="border p-1.5" lang="en">
                {p.en}
              </td>
              <td
                className="border p-1.5 text-start"
                lang="ar"
                dir="rtl"
                data-testid="board-form-ar"
              >
                {p.ar}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Facts
        facts={[
          {
            term: tf('dateOfBirth'),
            value: c.dateOfBirth ? formatDate(c.dateOfBirth, locale) : '____________',
          },
          {
            // The class at registration, kept on the candidate (BR-21), never today's.
            term: t('class'),
            value: c.registeredFrom
              ? [
                  displayName(c.registeredFrom.classNameBn, c.registeredFrom.classNameEn, locale),
                  c.registeredFrom.sectionName,
                  c.registeredFrom.rollNo
                    ? t('roll', { roll: formatIdentifier(c.registeredFrom.rollNo) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(', ')
              : '____________',
          },
        ]}
      />
      <p className="text-sm">{t('declaration')}</p>
      <div className="mt-auto grid grid-cols-2 gap-16 pt-12">
        <Signature role={t('candidateSignature')} note={t('signatureDate')} />
        <Signature
          role={institute.headTitle ?? t('head')}
          name={institute.headName}
          note={t('signatureSeal')}
        />
      </div>
    </article>
  );
}

/** The candidate list with the fee total: A4 landscape (BR-11). */
function CandidateList({ data, rows }: { data: BoardListResponse; rows: BoardCandidateView[] }) {
  const t = useTranslations('exams.boards.print');
  const tf = useTranslations('exams.boards.field');
  const locale = useLocale() as Locale;
  const institute = useInstitute(data);
  const totals = boardFeeTotals(data.list, rows.length);
  const contact = [institute.address, institute.phone].filter(Boolean).join(' · ');
  return (
    <article
      className="bg-card flex flex-col gap-3 rounded-xl border p-4 shadow-xs sm:p-6 print:rounded-none print:border-0 print:p-0 print:shadow-none"
      data-testid="board-list"
    >
      <BoardHeader data={data} title={t('listTitle')}>
        <p className="text-sm font-medium">{institute.name}</p>
        {contact && <p className="text-xs">{contact}</p>}
        <Facts
          facts={[
            {
              term: t('marhala'),
              value: (
                <span className="flex flex-wrap gap-x-2">
                  {displayName(data.marhala.nameBn, data.marhala.nameEn, locale)}
                  <Arabic value={data.marhala.nameAr} />
                </span>
              ),
            },
            {
              term: t('markaz'),
              value:
                [
                  data.list.markazNameBn,
                  data.list.markazCode ? `(${formatIdentifier(data.list.markazCode)})` : null,
                ]
                  .filter(Boolean)
                  .join(' ') || '—',
            },
            {
              term: t('ilhaqNo'),
              value: data.board.ilhaqNo ? formatIdentifier(data.board.ilhaqNo) : '—',
            },
          ]}
        />
      </BoardHeader>
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full min-w-[720px] border-collapse text-sm print:min-w-0">
          <thead>
            <tr>
              <th className="w-[6%] border p-1.5 text-start">{t('serial')}</th>
              <th className="border p-1.5 text-start">{tf('nameBn')}</th>
              <th className="border p-1.5 text-right">{tf('nameAr')}</th>
              <th className="border p-1.5 text-start">{tf('fatherNameBn')}</th>
              <th className="w-[12%] border p-1.5 text-start">{tf('dateOfBirth')}</th>
              <th className="w-[13%] border p-1.5 text-start">{t('registrationNo')}</th>
              <th className="w-[10%] border p-1.5 text-end">{t('fee')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id} data-testid="board-list-row">
                <td className="border p-1.5 tabular-nums">
                  {formatBoardSerial(c.serialNo, locale)}
                </td>
                <td className="border p-1.5" lang="bn">
                  {c.nameBn ?? c.nameEn}
                </td>
                <td className="border p-1.5 text-start" lang="ar" dir="rtl">
                  {c.nameAr}
                </td>
                <td className="border p-1.5">{c.fatherNameBn ?? c.fatherNameEn}</td>
                <td className="border p-1.5">
                  {c.dateOfBirth ? formatDate(c.dateOfBirth, locale) : ''}
                </td>
                <td className="border p-1.5">
                  {c.registrationNo ? formatIdentifier(c.registrationNo) : ''}
                </td>
                <td className="border p-1.5 text-end tabular-nums">
                  {formatTaka(totals.perCandidatePaisa, locale)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="border p-1.5" colSpan={6} data-testid="board-list-total-label">
                {t('totalLine', {
                  count: rows.length,
                  n: formatCount(rows.length, locale),
                  fee: formatTaka(totals.perCandidatePaisa, locale),
                })}
              </td>
              <td className="border p-1.5 text-end tabular-nums" data-testid="board-list-total">
                {formatTaka(totals.totalPaisa, locale)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="board-keep mt-10 grid grid-cols-2 gap-16">
        <div />
        <Signature
          role={institute.headTitle ?? t('head')}
          name={institute.headName}
          note={t('signatureSeal')}
        />
      </div>
    </article>
  );
}
