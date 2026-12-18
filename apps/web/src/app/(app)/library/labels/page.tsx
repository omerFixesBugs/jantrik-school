'use client';

import { formatCount, labelTitle, toAsciiDigits, type LibraryLabel } from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { TextField } from '@/components/form-kit';
import { Code128 } from '@/components/library/barcode';
import {
  BackLink,
  LibraryNotice,
  useLibraryError,
  useLibraryQuery,
} from '@/components/library/kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { idPart } from '@/lib/documents/ids';
import { useMeContext } from '@/lib/hooks';
import { LABELS_PER_SHEET, labelSheets } from '@/lib/library';

/**
 * Labels to print (P2-4.4): a title's copies, or the newest copies added, as Code 128 barcodes
 * with the number in text and the title shortened, on A4 sheets of 3 × 8 (70 × 37 mm). Places
 * already used on a sheet can be skipped.
 */
export default function LabelsPage() {
  return (
    <PageGate page="library">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <Labels />
      </Suspense>
    </PageGate>
  );
}

const asCount = (v: string, max: number): number => {
  const n = Number(toAsciiDigits(v.trim()));
  return Number.isInteger(n) ? Math.min(Math.max(n, 0), max) : 0;
};

function Labels() {
  const t = useTranslations('library.labels');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const search = useSearchParams();
  const titleId = idParam(search.get('titleId'));
  const [newest, setNewest] = useState('24');
  const [skip, setSkip] = useState('0');
  const path = titleId ? `/library/labels?titleId=${idPart(titleId)}` : '/library/labels?recent=1';
  const q = useLibraryQuery<LibraryLabel[]>(path);
  const labels = q.data ? (titleId ? q.data : q.data.slice(0, asCount(newest, q.data.length))) : [];
  const sheets = labelSheets(labels, asCount(skip, LABELS_PER_SHEET - 1));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink
          href={titleId ? `/library/catalogue/${idPart(titleId)}` : '/library'}
          label={titleId ? t('backToTitle') : t('back')}
        />
        <Button
          onClick={() => window.print()}
          disabled={labels.length === 0}
          data-testid="labels-print"
        >
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        {!titleId && (
          <TextField
            id="labels-newest"
            label={t('newest')}
            value={newest}
            onChange={setNewest}
            inputMode="numeric"
            className="max-w-48"
          />
        )}
        <TextField
          id="labels-skip"
          label={t('skip')}
          hint={t('skipHint')}
          value={skip}
          onChange={setSkip}
          inputMode="numeric"
          className="max-w-64"
        />
      </div>
      <p className="text-muted-foreground text-sm print:hidden">
        {t('summary', {
          labels: formatCount(labels.length, locale),
          sheets: formatCount(sheets.length, locale),
        })}
      </p>
      {q.isError ? (
        <LibraryNotice>{describe(q.error)}</LibraryNotice>
      ) : !q.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : labels.length === 0 ? (
        <LibraryNotice>{t('none')}</LibraryNotice>
      ) : (
        <div className="library-print library-print-labels print-area flex flex-col gap-6">
          {sheets.map((sheet, i) => (
            <Sheet key={i} sheet={sheet} />
          ))}
        </div>
      )}
    </div>
  );
}

function Sheet({ sheet }: { sheet: (LibraryLabel | null)[] }) {
  const { data: context } = useMeContext();
  return (
    <section
      className="library-sheet bg-card grid grid-cols-3 rounded-xl border shadow-xs"
      data-testid="label-sheet"
    >
      {sheet.map((l, i) =>
        l ? (
          <div
            key={l.copyId}
            className="library-label flex min-w-0 flex-col items-center justify-center gap-0.5 border-r border-b border-dashed p-2 text-center"
            data-testid="label"
            data-accession={l.accessionNo}
          >
            <span className="w-full truncate text-[0.65rem] leading-tight">
              {context?.tenant.name}
            </span>
            <span className="w-full truncate text-xs leading-tight font-medium">
              {labelTitle(l.title, 34)}
            </span>
            <Code128 text={l.accessionNo} className="library-barcode h-10 w-full" />
            <span className="font-mono text-xs leading-none tracking-wider">{l.accessionNo}</span>
          </div>
        ) : (
          <div
            key={`empty-${i}`}
            className="library-label border-r border-b border-dashed"
            aria-hidden
          />
        ),
      )}
    </section>
  );
}
