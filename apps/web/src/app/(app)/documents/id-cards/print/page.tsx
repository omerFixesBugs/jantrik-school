'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  A4_PAPER,
  PRINT_MAX_STUDENTS,
  formatCount,
  pageSize,
  type DocumentFont,
  type IdCardIssueResult,
  type IdCardPrintData,
  type Sheet,
} from '@jantrik/shared';
import { BadgeCheckIcon, ChevronLeftIcon, PrinterIcon, RulerIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import {
  PrintPages,
  printSheet,
  type PrintPaper,
  type PrintSides,
} from '@/components/documents/print-sheet';
import { TestPage } from '@/components/documents/test-page';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys, useDocumentError, useFitZoom } from '@/lib/documents/api';
import { partRanges } from '@/lib/documents/fit';
import { ImageCache } from '@/lib/documents/image-cache';
import { usedFaces } from '@/lib/documents/print-assets';
import { usePrintAssets } from '@/lib/documents/use-print-assets';
import { useLabel } from '@/lib/hooks';

const FACE_VAR: Record<DocumentFont, string> = {
  body: '--font-body',
  display: '--font-display',
  latin: '--font-latin',
  arabic: '--font-arabic',
};
const SAMPLE = 'অআকখ০১২ Aa01';

/**
 * Loads every face and weight the template uses (and the Latin face, which draws the ASCII digits
 * of identifiers on a Bangla card), by next/font's own family names. A face that fails to load
 * prints in the fallback; it never blocks the page.
 */
async function loadFaces(faces: { font: DocumentFont; weight: number }[]): Promise<void> {
  const root = getComputedStyle(document.documentElement);
  const loads = faces.flatMap(({ font, weight }) =>
    [FACE_VAR[font], FACE_VAR.latin].map((v) => {
      const family = root.getPropertyValue(v).trim();
      return family
        ? document.fonts.load(`${weight} 12pt ${family}`, SAMPLE).catch(() => [])
        : Promise.resolve([]);
    }),
  );
  await Promise.all(loads);
  await document.fonts.ready;
}

/**
 * The ID card print page (sprint 1 P8, decision P8-D): exact CR80 pages or A4 sheets with crop
 * marks, front and back, printed by the browser (its own "Save as PDF" makes a PDF). The Print
 * button waits until every face has loaded and every photo has decoded; text that still does not
 * fit after shrinking is listed. A test page checks the printer's scale.
 */
export default function IdCardPrintPage() {
  const params = useSearchParams();
  // Another part (or template, or section) is another print: its body starts over, with nothing
  // loaded, no fonts waited for and no overflow counted. A change of search params alone keeps a
  // page mounted in the App Router, so the key does it (review round 2 of #41).
  const print = ['template', 'section', 'part', 'student']
    .map((k) => params.get(k) ?? '')
    .join('|');
  // The images decoded so far, for every part: a part opened again fetches nothing; all are
  // revoked when the page closes.
  const [cache] = useState(() => new ImageCache());
  useEffect(() => () => cache.clear(), [cache]);
  return <PrintBody key={print} cache={cache} />;
}

/** One print: its data, its images, its fonts, its overflow, its toolbar and its pages. */
function PrintBody({ cache }: { cache: ImageCache }) {
  const t = useTranslations('documents.print');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const params = useSearchParams();
  const router = useRouter();
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const tenantId = session?.tenant?.id;

  const templateId = params.get('template') ?? '';
  const sectionId = params.get('section') ?? '';
  const part = Math.max(1, Number(params.get('part')) || 1);
  // One student's card (the register's "Print again", P9a) instead of a section's part.
  const studentId = params.get('student') ?? '';
  const paper: PrintPaper = params.get('paper') === 'card' ? 'card' : 'sheet';
  const sidesParam = params.get('sides');
  const sides: PrintSides = sidesParam === 'front' || sidesParam === 'back' ? sidesParam : 'both';
  const duplexParam = params.get('duplex');
  const duplex: Sheet['duplex'] | null =
    duplexParam === 'long' || duplexParam === 'short' || duplexParam === 'none'
      ? duplexParam
      : null;

  const print = useQuery({
    queryKey: [
      ...documentKeys.all(tenantId),
      'id-card-print',
      templateId,
      sectionId,
      part,
      studentId,
    ],
    queryFn: () =>
      client.api<IdCardPrintData>('/documents/id-cards/print-data', {
        method: 'POST',
        json: studentId ? { templateId, studentIds: [studentId] } : { templateId, sectionId, part },
      }),
    enabled: !!templateId && (!!sectionId || !!studentId),
    staleTime: Infinity,
    // Issued cards count a print on every load: nothing kept once the page closes, so printing
    // again within minutes is counted too (review round 1 of #57).
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const data = print.data;
  const assets = usePrintAssets(data, cache);

  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    if (!data) return;
    let live = true;
    const older = Object.values(data.versions ?? {}).flatMap((v) => [v.front, v.back]);
    void loadFaces(usedFaces([data.template.front, data.template.back, ...older])).then(() => {
      if (live) setFontsReady(true);
    });
    return () => {
      live = false;
    };
  }, [data]);

  // Which cards (student:side) still have text that does not fit after shrinking.
  const [overflow, setOverflow] = useState<ReadonlySet<string>>(new Set());
  const onFit = useCallback((key: string, over: boolean) => {
    setOverflow((prev) => {
      if (prev.has(key) === over) return prev;
      const next = new Set(prev);
      if (over) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const overflowingCards = new Set([...overflow].map((k) => k.split(':')[0])).size;

  const [testPage, setTestPage] = useState(false);
  const sheet = data && paper === 'sheet' ? printSheet(data.template, duplex) : null;
  const widthMm = data
    ? (sheet ? A4_PAPER.w : pageSize(data.template.page, data.template.orientation).w) / 10
    : A4_PAPER.w / 10;
  const [fitRef, zoom] = useFitZoom(testPage ? A4_PAPER.w / 10 : widthMm);

  const ready = !!data && assets.done && fontsReady;

  // Issuing (P9a, S31): cards for the students of this part without one, or new cards for all
  // (the old ones are revoked as replaced). The print data then carries each card's QR.
  const [confirmAll, setConfirmAll] = useState(false);
  const [issuedNote, setIssuedNote] = useState<string | null>(null);
  const withoutCard = data?.students.filter((s) => !s.card).map((s) => s.student.id) ?? [];
  const withCard = data ? data.students.length - withoutCard.length : 0;
  const issue = useMutation({
    mutationFn: (replace: boolean) =>
      client.api<IdCardIssueResult>('/documents/id-cards/issue', {
        method: 'POST',
        json: {
          templateId,
          // Everyone: also the students whose live card has another design (left out of the
          // print), so new cards in this design replace theirs too.
          studentIds: replace
            ? [
                ...data!.students.map((s) => s.student.id),
                ...data!.elsewhere.map((e) => e.studentId),
              ]
            : withoutCard,
          replace,
        },
      }),
    onSuccess: async (r) => {
      setConfirmAll(false);
      setIssuedNote(
        [
          t('issued', { count: formatCount(r.issued.length, locale) }),
          r.skipped.length ? t('skipped', { count: formatCount(r.skipped.length, locale) }) : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      await print.refetch();
    },
  });
  const hasQr =
    !!data &&
    [data.template.front, data.template.back].some((s) => s?.elements.some((e) => e.type === 'qr'));
  const status = !data
    ? ''
    : !assets.done
      ? t('preparingPhotos', {
          loaded: formatCount(assets.loaded, locale),
          total: formatCount(assets.total, locale),
        })
      : !fontsReady
        ? t('preparingFonts')
        : t('ready', { count: formatCount(data.students.length, locale) });

  return (
    <PageGate page="documents">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-col gap-3 print:hidden">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/documents/id-cards"
              className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 text-sm"
            >
              <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
              {t('back')}
            </Link>
            <span className="flex-1" />
            <Button
              variant="outline"
              onClick={() => setTestPage((v) => !v)}
              aria-pressed={testPage}
              data-testid="doc-test-page-toggle"
            >
              <RulerIcon aria-hidden />
              {testPage ? t('backToCards') : t('testPage')}
            </Button>
            <Button
              onClick={() => window.print()}
              disabled={!testPage && !ready}
              data-testid="print"
            >
              <PrinterIcon aria-hidden />
              {t('print')}
            </Button>
          </div>
          {data && (
            <div className="flex flex-col gap-1 text-sm">
              <p aria-live="polite" data-testid="doc-print-status">
                {status}
                {data.parts > 1 &&
                  ` ${t('part', {
                    part: formatCount(data.part, locale),
                    parts: formatCount(data.parts, locale),
                  })}`}
              </p>
              <p className="text-muted-foreground">{t('hundredPercent')}</p>
              {hasQr && (
                <p className="text-muted-foreground" data-testid="doc-print-qr-state">
                  {t('qrState', {
                    issued: formatCount(withCard, locale),
                    notIssued: formatCount(withoutCard.length, locale),
                  })}
                </p>
              )}
              {data.elsewhere.length > 0 && (
                <p className="text-warning" data-testid="doc-print-elsewhere">
                  {t('elsewhere', { count: formatCount(data.elsewhere.length, locale) })}
                </p>
              )}
              {issuedNote && (
                <p className="text-success" role="status" data-testid="doc-print-issued">
                  {issuedNote}
                </p>
              )}
              {issue.isError && <p className="text-destructive">{explain(issue.error)}</p>}
              {data.students.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {withoutCard.length > 0 && (
                    <Button
                      onClick={() => issue.mutate(false)}
                      disabled={issue.isPending}
                      data-testid="doc-issue-missing"
                    >
                      <BadgeCheckIcon aria-hidden />
                      {t('issueMissing', { count: formatCount(withoutCard.length, locale) })}
                    </Button>
                  )}
                  {withCard + data.elsewhere.length > 0 && (
                    <Button
                      variant="outline"
                      onClick={() => setConfirmAll(true)}
                      disabled={issue.isPending}
                      data-testid="doc-issue-all"
                    >
                      {t('issueAll')}
                    </Button>
                  )}
                </div>
              )}
              {overflowingCards > 0 && fontsReady && (
                <p className="text-destructive" data-testid="doc-print-overflow">
                  {t('overflow', { count: formatCount(overflowingCards, locale) })}
                </p>
              )}
              {assets.failed && <p className="text-warning">{t('photosFailed')}</p>}
              {data.parts > 1 && (
                <div className="flex flex-col gap-2 pt-1" data-testid="doc-print-parts">
                  <p className="text-muted-foreground">
                    {t('parts', { count: formatCount(data.total, locale) })}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {partRanges(data.total, PRINT_MAX_STUDENTS).map((p) => (
                      <Button
                        key={p.part}
                        variant={p.part === data.part ? 'default' : 'outline'}
                        aria-pressed={p.part === data.part}
                        onClick={() => {
                          const query = new URLSearchParams(params.toString());
                          query.set('part', String(p.part));
                          router.replace(`/documents/id-cards/print?${query}`);
                        }}
                      >
                        {t('partRange', {
                          from: formatCount(p.from, locale),
                          to: formatCount(p.to, locale),
                        })}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        <div ref={fitRef} className="w-full min-w-0">
          {print.isPending && !!templateId ? (
            <Skeleton className="rounded-card h-96 print:hidden" />
          ) : print.isError || !templateId ? (
            <Alert variant="destructive" className="print:hidden">
              <AlertDescription>{explain(print.error)}</AlertDescription>
            </Alert>
          ) : testPage ? (
            <TestPage locale={locale} zoom={zoom} />
          ) : data && data.students.length === 0 ? (
            <p className="text-muted-foreground py-6 text-center print:hidden">
              {t('empty', { student: label('student', 'student', { inText: true }) })}
            </p>
          ) : data ? (
            <PrintPages
              template={data.template}
              common={data.common}
              people={data.students}
              versions={data.versions}
              paper={paper}
              sides={sides}
              duplex={duplex}
              institute={assets.institute}
              photos={assets.photos}
              fontsReady={fontsReady}
              onFit={onFit}
              zoom={zoom}
            />
          ) : null}
        </div>
      </div>
      <Dialog open={confirmAll} onOpenChange={(o) => !o && setConfirmAll(false)}>
        <DialogContent className="sm:max-w-md" data-testid="doc-issue-all-dialog">
          <DialogHeader>
            <DialogTitle>{t('issueAll')}</DialogTitle>
            <DialogDescription>
              {t('issueAllConfirm', {
                count: formatCount(
                  (data?.students.length ?? 0) + (data?.elsewhere.length ?? 0),
                  locale,
                ),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmAll(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => issue.mutate(true)}
              disabled={issue.isPending}
              data-testid="doc-issue-all-confirm"
            >
              {t('issueAllYes')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageGate>
  );
}
