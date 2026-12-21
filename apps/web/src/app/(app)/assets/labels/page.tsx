'use client';

import {
  assetTagPath,
  formatCount,
  formatIdentifier,
  labelTitle,
  type AssetLabels,
} from '@jantrik/shared';
import { PrinterIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { TextField } from '@/components/form-kit';
import { AssetsNotice, BackLink, useAssetsError, useAssetsQuery } from '@/components/assets/kit';
import { QrCodeSvg } from '@/components/documents/qr-code';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { LABELS_PER_SHEET, assetQuery, labelSheets, typedCount } from '@/lib/assets';
import { idPart } from '@/lib/documents/ids';

/**
 * QR labels to print (OWNER/ADMIN, P2-6.4): the assets chosen (`ids`) or those the list's filters
 * match, each a QR of `<this site>/assets/tag/<tag>` with the tag in text, the name shortened and
 * the institute's name, on A4 sheets of 3 × 8 (70 × 37 mm). Places already used on a sheet can
 * be skipped.
 */
export default function AssetLabelsPage() {
  return (
    <PageGate page="assets">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <Labels />
      </Suspense>
    </PageGate>
  );
}

type Label = AssetLabels['labels'][number];

function Labels() {
  const t = useTranslations('assets.labels');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const query = assetQuery(useSearchParams());
  const [skip, setSkip] = useState('0');
  // The QR's address starts with the site the labels are printed from (no institute, no secret).
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const q = useAssetsQuery<AssetLabels>(`/assets/labels?${query}`);
  const labels = q.data?.labels ?? [];
  const sheets = labelSheets(labels, Math.min(typedCount(skip) ?? 0, LABELS_PER_SHEET - 1));
  const one = query.get('ids')?.split(',').length === 1 ? query.get('ids') : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href={one ? `/assets/${idPart(one)}` : `/assets?${query}`} label={t('back')} />
        <Button
          onClick={() => window.print()}
          disabled={labels.length === 0}
          data-testid="labels-print"
        >
          <PrinterIcon aria-hidden />
          {t('print')}
        </Button>
      </div>
      <TextField
        id="labels-skip"
        label={t('skip')}
        hint={t('skipHint')}
        value={skip}
        onChange={setSkip}
        inputMode="numeric"
        className="max-w-64 print:hidden"
      />
      <p className="text-muted-foreground text-sm print:hidden" data-testid="labels-summary">
        {t('summary', {
          labels: formatCount(labels.length, locale),
          sheets: formatCount(sheets.length, locale),
        })}
      </p>
      {q.data?.truncated && (
        <AssetsNotice>{t('cut', { shown: formatCount(labels.length, locale) })}</AssetsNotice>
      )}
      {q.isError ? (
        <AssetsNotice>{describe(q.error)}</AssetsNotice>
      ) : !q.data || !origin ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : labels.length === 0 ? (
        <AssetsNotice>{t('none')}</AssetsNotice>
      ) : (
        <div className="assets-print assets-print-labels print-area flex flex-col gap-6">
          {sheets.map((sheet, i) => (
            <Sheet key={i} sheet={sheet} institute={q.data.institute} origin={origin} />
          ))}
        </div>
      )}
    </div>
  );
}

function Sheet({
  sheet,
  institute,
  origin,
}: {
  sheet: (Label | null)[];
  institute: string;
  origin: string;
}) {
  return (
    <section
      className="assets-sheet bg-card grid grid-cols-3 rounded-xl border shadow-xs"
      data-testid="label-sheet"
    >
      {sheet.map((l, i) =>
        l ? (
          <div
            key={l.id}
            className="assets-label flex min-w-0 items-center gap-2 border-r border-b border-dashed p-2"
            data-testid="label"
            data-tag={l.tagCode}
          >
            <div className="assets-qr aspect-square w-[42%] shrink-0">
              <QrCodeSvg value={`${origin}${assetTagPath(l.tagCode)}`} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[0.6rem] leading-tight">{institute}</span>
              <span className="line-clamp-2 text-xs leading-tight font-medium break-words">
                {labelTitle(l.name, 40)}
              </span>
              <span className="font-mono text-xs leading-none font-semibold tracking-wide">
                {formatIdentifier(l.tagCode)}
              </span>
            </div>
          </div>
        ) : (
          <div
            key={`empty-${i}`}
            className="assets-label border-r border-b border-dashed"
            aria-hidden
          />
        ),
      )}
    </section>
  );
}
