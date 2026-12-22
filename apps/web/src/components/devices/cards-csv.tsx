'use client';

import { useMutation } from '@tanstack/react-query';
import {
  CARD_IMPORT_MAX_BYTES,
  formatCount,
  formatIdentifier,
  type CardImportResult,
  type CardImportRow,
} from '@jantrik/shared';
import { DownloadIcon, FileSpreadsheetIcon, UploadIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { PREVIEW_ROWS_SHOWN, previewRows } from '@/lib/devices/cards';
import { cn } from '@/lib/utils';
import { CardNo, HolderText, holderName, useCardsError, useInvalidateCards } from './cards-kit';

/*
 * The cards CSV (phase 2 item 9b-1, P2-9.16): download everyone with their active cards (Bangla or
 * English names), fill in card_no (card_no_hex under HEX), upload; a file of the other format is
 * refused whole (CARD_FORMAT_MISMATCH). The upload is checked first and shows what each row
 * would do; applying adds only the OK rows (the server checks again). It never ends a card.
 */

const STATUS_TONE: Record<CardImportRow['status'], PillTone> = {
  OK: 'success',
  UNCHANGED: 'neutral',
  ERROR: 'destructive',
};

export function CardsCsvMenu() {
  const t = useTranslations('devices.cards.csv');
  const message = useCardsError();
  const { client } = useAuth();
  const [importing, setImporting] = useState(false);
  const download = async (locale: Locale) => {
    try {
      const blob = await client.download(`/attendance/cards.csv?locale=${locale}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cards-${locale}.csv`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (e) {
      toast.error(message(e));
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="outline" data-testid="cards-csv">
              <FileSpreadsheetIcon aria-hidden />
              {t('button')}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onClick={() => void download('bn')} data-testid="cards-csv-bn">
            <DownloadIcon aria-hidden />
            {t('downloadBn')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void download('en')} data-testid="cards-csv-en">
            <DownloadIcon aria-hidden />
            {t('downloadEn')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setImporting(true)} data-testid="cards-csv-upload">
            <UploadIcon aria-hidden />
            {t('upload')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {importing && <CardsImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}

function CardsImportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('devices.cards.csv.import');
  const locale = useLocale() as Locale;
  const message = useCardsError();
  const invalidate = useInvalidateCards();
  const { client } = useAuth();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CardImportResult | null>(null);
  const tooBig = file !== null && file.size > CARD_IMPORT_MAX_BYTES;
  const f = (n: number) => formatCount(n, locale);

  const send = (apply: boolean) => {
    const body = new FormData();
    body.append('file', file!);
    return client.api<CardImportResult>(`/attendance/cards/import/${apply ? 'apply' : 'preview'}`, {
      method: 'POST',
      body,
    });
  };
  const check = useMutation({
    mutationFn: () => send(false),
    onSuccess: setPreview,
    onError: (e) => toast.error(message(e)),
  });
  const apply = useMutation({
    mutationFn: () => send(true),
    onSuccess: (r) => {
      invalidate();
      onClose();
      const n = {
        n: r.counts.ok,
        count: f(r.counts.ok),
        e: r.counts.error,
        errors: f(r.counts.error),
      };
      toast.success(
        r.counts.ok === 0
          ? t('appliedNone')
          : r.counts.error > 0
            ? t('appliedSkipped', n)
            : t('applied', n),
      );
    },
    onError: (e) => toast.error(message(e)),
  });

  const rows = preview ? previewRows(preview) : [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl"
        data-testid="cards-import"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        {!preview ? (
          <div className="flex flex-col gap-3">
            <label
              className={cn(
                'bg-canvas hover:border-primary/50 flex min-h-28 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 text-center',
                'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-3',
              )}
            >
              <UploadIcon aria-hidden className="text-muted-foreground size-6" />
              <span className="font-medium break-all">{file ? file.name : t('choose')}</span>
              <span className="text-muted-foreground text-sm">{t('limits')}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                data-testid="cards-file"
              />
            </label>
            {tooBig && (
              <p className="text-destructive text-sm" role="alert">
                {t('tooBig')}
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3" data-testid="cards-preview">
            <div className="flex flex-wrap gap-2" aria-live="polite">
              <Pill tone="success">{t('countOk', { count: f(preview.counts.ok) })}</Pill>
              <Pill tone="neutral">
                {t('countUnchanged', { count: f(preview.counts.unchanged) })}
              </Pill>
              <Pill tone={preview.counts.error > 0 ? 'destructive' : 'neutral'}>
                {t('countError', { count: f(preview.counts.error) })}
              </Pill>
            </div>
            {preview.counts.error > 0 && (
              <p className="text-muted-foreground text-sm">{t('errorsSkipped')}</p>
            )}
            {rows.length > 0 && (
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm" data-testid="cards-preview-table">
                  <caption className="sr-only">{t('title')}</caption>
                  <thead>
                    <tr className="text-muted-foreground border-b">
                      <th scope="col" className="px-3 py-2 text-start font-medium">
                        {t('colRow')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-start font-medium">
                        {t('colPerson')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-start font-medium">
                        {t('colCard')}
                      </th>
                      <th scope="col" className="px-3 py-2 text-start font-medium">
                        {t('colStatus')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, PREVIEW_ROWS_SHOWN).map((r) => (
                      <tr
                        key={r.row}
                        className="border-b align-top last:border-0"
                        data-testid="cards-preview-row"
                        data-status={r.status}
                      >
                        <td className="px-3 py-2">
                          <span dir="ltr" className="tabular-nums">
                            {formatIdentifier(r.row)}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          {r.person ? (
                            <HolderText person={r.person} />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {r.cardNo ? (
                            <CardNo value={r.cardNo} />
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col items-start gap-1">
                            <Pill tone={STATUS_TONE[r.status]}>{t(`status.${r.status}`)}</Pill>
                            {r.error && (
                              <span className="text-destructive text-sm">
                                {t(`error.${r.error}`)}
                              </span>
                            )}
                            {r.holder && (
                              <span className="text-muted-foreground text-sm">
                                {t('takenBy', { name: holderName(r.holder, locale) })}
                              </span>
                            )}
                            {r.newDeviceId && (
                              <span className="text-muted-foreground text-sm">
                                {t('newId', { id: r.newDeviceId })}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {rows.length > PREVIEW_ROWS_SHOWN && (
              <p className="text-muted-foreground text-sm">
                {t('moreRows', {
                  n: rows.length - PREVIEW_ROWS_SHOWN,
                  count: f(rows.length - PREVIEW_ROWS_SHOWN),
                })}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {preview ? (
            <>
              <Button variant="outline" onClick={() => setPreview(null)}>
                {t('another')}
              </Button>
              <Button
                onClick={() => apply.mutate()}
                disabled={preview.counts.ok === 0 || apply.isPending}
                data-testid="cards-apply"
              >
                {t('apply', { n: preview.counts.ok, count: f(preview.counts.ok) })}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>
                {t('cancel')}
              </Button>
              <Button
                onClick={() => check.mutate()}
                disabled={!file || tooBig || check.isPending}
                data-testid="cards-check"
              >
                {t('check')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
