'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  formatIdentifier,
  toAsciiDigits,
  type PromotionRunDetail,
  type PromotionUndoPreview,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/form-kit';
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
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel } from '@/lib/hooks';
import { pick } from './kit';

const UNDO_ERRORS = new Set([
  'UNDO_BLOCKED',
  'STUDENT_LIMIT',
  'RUN_STOPPED',
  'CONFIRM_MISMATCH',
  'NOT_APPLIED',
  'NOT_A_NEW_YEAR',
  'PREVIEW_CHANGED',
  'RUN_APPLYING',
]);

/** The confirmation is the same name trimmed, case, digits and composition aside, as the server compares it. */
const sameName = (s: string) => toAsciiDigits(s.normalize('NFC')).trim().toLowerCase();

/**
 * Undoing an applied run (workload item e, OWNER): what would go back, every student who stops it
 * and why, and the new year's name typed again. Its preview is read each time it opens.
 */
export function UndoRunDialog({
  run,
  open,
  onOpenChange,
}: {
  run: PromotionRunDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('promotion.run.undo');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState('');
  const year = run.toYear.name;
  const f = (n: number) => formatCount(n, locale);

  const preview = useQuery({
    queryKey: ['promotion', session?.tenant?.id, 'undo-preview', run.id],
    queryFn: () =>
      client.api<PromotionUndoPreview>(`/promotions/${run.id}/undo/preview`, { method: 'POST' }),
    enabled: open,
    staleTime: 0,
    gcTime: 0,
  });
  const p = preview.data;

  const message = (e: unknown) =>
    e instanceof ApiError && e.code && UNDO_ERRORS.has(e.code)
      ? t(`errors.${e.code}`)
      : describe(e);
  const undo = useMutation({
    mutationFn: () =>
      client.api<PromotionRunDetail>(`/promotions/${run.id}/undo`, {
        method: 'POST',
        json: { version: p!.version, confirm },
      }),
    onSuccess: () => {
      for (const key of ['promotion', 'setup', 'me-context'])
        void queryClient.invalidateQueries({ queryKey: [key] });
      toast.success(t('done'));
      close();
    },
    onError: (e) => {
      toast.error(message(e));
      // The list changed: read it again (the new version, or who stops it now).
      if (e instanceof ApiError && e.code !== 'CONFIRM_MISMATCH') void preview.refetch();
    },
  });
  const mismatch =
    undo.error instanceof ApiError && undo.error.code === 'CONFIRM_MISMATCH'
      ? t('errors.CONFIRM_MISMATCH')
      : null;
  const typed = sameName(confirm) === sameName(year);
  /** Closing forgets the typed name: reopening asks for it again (review S8). */
  const close = () => {
    setConfirm('');
    undo.reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent data-testid="undo-run-dialog" data-year={year} className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title', { classLevel: pick(locale, run.classLevel) })}</DialogTitle>
          <DialogDescription>{t('body')}</DialogDescription>
        </DialogHeader>
        {preview.isPending ? (
          <Skeleton className="h-24" />
        ) : preview.isError || !p ? (
          <Alert variant="destructive">
            <AlertDescription>{message(preview.error)}</AlertDescription>
          </Alert>
        ) : p.status !== 'APPLIED' ? (
          // Undone (or never applied) meanwhile, e.g. by another owner.
          <Alert variant="destructive" data-testid="undo-not-applied">
            <AlertDescription>{t('errors.NOT_APPLIED')}</AlertDescription>
          </Alert>
        ) : p.yearStarted ? (
          <Alert variant="destructive" data-testid="undo-year-started">
            <AlertDescription>{t('yearStarted', { year })}</AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <ul className="flex list-disc flex-col gap-1 ps-5" data-testid="undo-counts">
              {p.counts.enrolments > 0 && (
                <li>
                  {t('enrolments', { n: p.counts.enrolments, count: f(p.counts.enrolments), year })}
                </li>
              )}
              {p.counts.leavers > 0 && (
                <li>{t('leavers', { n: p.counts.leavers, count: f(p.counts.leavers) })}</li>
              )}
              {p.counts.untouched > 0 && (
                <li>{t('untouched', { n: p.counts.untouched, count: f(p.counts.untouched) })}</li>
              )}
            </ul>
            {p.blocked.length > 0 && (
              <Alert variant="destructive" data-testid="undo-blocked">
                <AlertDescription className="flex flex-col gap-2">
                  <span>{t('blocked', { n: p.blocked.length, count: f(p.blocked.length) })}</span>
                  <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
                    {p.blocked.map((b) => (
                      <li key={b.rowId} data-testid="undo-blocked-row">
                        <span className="font-medium">{pick(locale, b.student)}</span>{' '}
                        <span className="text-muted-foreground tabular-nums">
                          {formatIdentifier(b.student.studentCode)}
                        </span>
                        <span className="block">
                          {b.reasons
                            .map((r) =>
                              t(`reasons.${r}`, {
                                year,
                                classLevel: label('class_level', 'Class', { inText: true }),
                                section: label('section', 'Section', { inText: true }),
                              }),
                            )
                            .join(' · ')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {p.overLimit && (
              <Alert variant="destructive" data-testid="undo-over-limit">
                <AlertDescription>
                  {t('overLimit', {
                    limit: f(p.overLimit.limit),
                    active: f(p.overLimit.active),
                    returning: f(p.overLimit.returning),
                  })}
                </AlertDescription>
              </Alert>
            )}
            {p.canUndo && (
              <TextField
                id="undo-confirm"
                label={t('confirmLabel', { year })}
                value={confirm}
                onChange={setConfirm}
                error={mismatch}
                autoComplete="off"
              />
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => undo.mutate()}
            disabled={!p?.canUndo || !typed || undo.isPending || preview.isFetching}
            data-testid="undo-run-confirm"
          >
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
