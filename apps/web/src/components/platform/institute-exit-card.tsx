'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  formatDate,
  EXIT_EXPORT_DAYS,
  type IsoDate,
  type PlatformInstituteDetail,
  type PlatformInstituteExit,
} from '@jantrik/shared';
import { DoorOpenIcon, Undo2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { DateInput } from '@/components/date-input';
import { Field, SectionCard, TextField } from '@/components/form-kit';
import { calendarDate, fieldErrorsOf, usePlatformError } from '@/components/platform/institute-kit';
import { FormDialog } from '@/components/setup/setup-kit';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { usePlatformToday } from '@/lib/platform/hooks';
import { platformApi } from '@/lib/platform/platform-api';

const textareaClass =
  'min-h-24 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive dark:bg-input/30';

/**
 * The institute's exit from the platform side (docs/exit.md → The exit lifecycle): record one with
 * the link name typed to confirm, see its dates and whether read-only started, cancel it (X-M).
 * Nothing here deletes data: the purge is a separate command (X2b). An exit the system recorded
 * (a lapsed self-serve trial, self-serve step 4a) has no admin: it says "the system" and its kind.
 */
export function InstituteExitCard({ d }: { d: PlatformInstituteDetail }) {
  const t = useTranslations('platformInstitutes');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const key = ['platform-institute-exits', d.id];
  const exitsQ = useQuery({
    queryKey: key,
    queryFn: () => platformApi<PlatformInstituteExit[]>(`/platform/institutes/${d.id}/exits`),
  });
  const [dialog, setDialog] = useState<'record' | 'cancel' | null>(null);
  const done = (list: PlatformInstituteExit[], message: string) => {
    queryClient.setQueryData(key, list);
    // Read again: an exit whose access ends today makes the institute read-only after the answer
    // was built, so the answer still shows it not read-only (review round 2, nit 2).
    void queryClient.invalidateQueries({ queryKey: key });
    // The institute's status may have changed (read-only at once, or a cancel after read-only).
    void queryClient.invalidateQueries({ queryKey: ['platform-institute', d.id] });
    toast.success(message);
    setDialog(null);
  };
  const date = (value: string) => formatDate(calendarDate(value), locale, 'medium');
  const open = exitsQ.data?.find((e) => e.cancelledAt === null && e.deletedAt === null);
  const earlier = exitsQ.data?.filter((e) => e !== open) ?? [];
  const canRecord = !open && ['TRIAL', 'ACTIVE', 'SUSPENDED'].includes(d.status);
  return (
    <SectionCard
      id="institute-exit"
      title={t('exitTitle')}
      hint={t('exitHint')}
      actions={
        open ? (
          <Button variant="outline" onClick={() => setDialog('cancel')} data-testid="cancel-exit">
            <Undo2Icon aria-hidden />
            {t('exitCancel')}
          </Button>
        ) : canRecord ? (
          <Button variant="outline" onClick={() => setDialog('record')} data-testid="record-exit">
            <DoorOpenIcon aria-hidden />
            {t('exitRecord')}
          </Button>
        ) : null
      }
    >
      {exitsQ.isPending ? (
        <Skeleton className="h-10" />
      ) : !open ? (
        <p className="text-muted-foreground text-sm">{t('exitNone')}</p>
      ) : (
        <div className="flex flex-col gap-2 text-sm" data-testid="exit-open">
          <p className="flex flex-wrap items-center gap-2">
            <Badge variant={open.archivedAt ? 'warning' : 'info'}>
              {open.archivedAt
                ? t('exitReadOnly', {
                    date: formatDate(new Date(open.archivedAt), locale, 'medium'),
                  })
                : t('exitNotYet')}
            </Badge>
            {open.kind !== 'ADMIN' && (
              <Badge variant="secondary" data-testid="exit-kind">
                {t(`exitKind_${open.kind}`)}
              </Badge>
            )}
          </p>
          <p>
            {t('exitOpen', {
              accessEndsOn: date(open.accessEndsOn),
              exportUntil: date(open.exportUntil),
              deleteAfter: date(open.deleteAfter),
            })}
          </p>
          <p className="text-muted-foreground" data-testid="exit-recorded-by">
            {open.requestedBy === null
              ? t('exitRecordedBySystem', {
                  date: formatDate(new Date(open.requestedAt), locale, 'medium'),
                  reason: open.reason,
                })
              : t('exitRecordedBy', {
                  who: open.requestedBy,
                  date: formatDate(new Date(open.requestedAt), locale, 'medium'),
                  reason: open.reason,
                })}
          </p>
        </div>
      )}
      {earlier.length > 0 && (
        <div className="mt-3 flex flex-col gap-1 text-sm" data-testid="exit-history">
          <span className="font-medium">{t('exitHistory')}</span>
          {earlier.map((e) => (
            <span key={e.id} className="text-muted-foreground">
              {t(e.requestedBy === null ? 'exitHistoryItemSystem' : 'exitHistoryItem', {
                date: formatDate(new Date(e.requestedAt), locale, 'medium'),
                cancelled: e.cancelledAt
                  ? formatDate(new Date(e.cancelledAt), locale, 'medium')
                  : '—',
                reason: e.cancelReason ?? '',
              })}
            </span>
          ))}
        </div>
      )}
      {dialog === 'record' && (
        <RecordExitDialog
          d={d}
          onClose={() => setDialog(null)}
          onDone={(l) => done(l, t('exitRecorded'))}
          explain={explain}
        />
      )}
      {dialog === 'cancel' && open && (
        <CancelExitDialog
          d={d}
          kind={open.kind}
          readOnly={open.archivedAt !== null}
          back={open.previousStatus}
          onClose={() => setDialog(null)}
          onDone={(l) => done(l, t('exitCancelled'))}
          explain={explain}
        />
      )}
    </SectionCard>
  );
}

function RecordExitDialog({
  d,
  onClose,
  onDone,
  explain,
}: {
  d: PlatformInstituteDetail;
  onClose: () => void;
  onDone: (list: PlatformInstituteExit[]) => void;
  explain: (e: unknown) => string;
}) {
  const t = useTranslations('platformInstitutes');
  const today = usePlatformToday();
  const [accessEndsOn, setAccessEndsOn] = useState<IsoDate | ''>(addDays(today, EXIT_EXPORT_DAYS));
  const [exportUntil, setExportUntil] = useState<IsoDate | ''>('');
  const [deleteAfter, setDeleteAfter] = useState<IsoDate | ''>('');
  const [reason, setReason] = useState('');
  const [confirmSlug, setConfirmSlug] = useState('');
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const record = useMutation({
    mutationFn: () =>
      platformApi<PlatformInstituteExit[]>(`/platform/institutes/${d.id}/exits`, {
        method: 'POST',
        json: {
          confirmSlug: confirmSlug.trim(),
          reason: reason.trim(),
          accessEndsOn,
          ...(exportUntil ? { exportUntil } : {}),
          ...(deleteAfter ? { deleteAfter } : {}),
        },
      }),
    onSuccess: onDone,
    onError: (e) => {
      setInvalid(fieldErrorsOf(e));
      toast.error(explain(e));
    },
  });
  const submit = () => {
    const bad = new Set<string>();
    if (reason.trim().length < 3) bad.add('reason');
    if (!accessEndsOn) bad.add('accessEndsOn');
    if (confirmSlug.trim() !== d.slug) bad.add('confirmSlug');
    setInvalid(bad);
    if (bad.size === 0) record.mutate();
  };
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('exitRecordTitle', { name: d.name })}
      description={t('exitRecordHint')}
      submitLabel={t('exitRecord')}
      pending={record.isPending}
      onSubmit={submit}
      testId="exit-dialog"
    >
      <Field
        id="exit-access"
        label={t('exitAccessEndsOn')}
        hint={t('exitAccessEndsOnHint')}
        error={invalid.has('accessEndsOn') ? t('exitErrorAccess') : null}
        required
      >
        <DateInput
          id="exit-access"
          value={accessEndsOn}
          min={today}
          onValueChange={setAccessEndsOn}
          data-testid="exit-access"
        />
      </Field>
      <Field
        id="exit-export"
        label={t('exitExportUntil')}
        hint={t('exitExportUntilHint')}
        error={invalid.has('exportUntil') ? t('exitErrorExport') : null}
      >
        <DateInput id="exit-export" value={exportUntil} onValueChange={setExportUntil} />
      </Field>
      <Field
        id="exit-delete"
        label={t('exitDeleteAfter')}
        hint={t('exitDeleteAfterHint')}
        error={invalid.has('deleteAfter') ? t('exitErrorDelete') : null}
      >
        <DateInput id="exit-delete" value={deleteAfter} onValueChange={setDeleteAfter} />
      </Field>
      <Field
        id="exit-reason"
        label={t('exitReason')}
        hint={t('exitReasonHint')}
        error={invalid.has('reason') ? t('errorReason') : null}
        required
      >
        <textarea
          id="exit-reason"
          className={textareaClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={invalid.has('reason') || undefined}
          data-testid="exit-reason"
        />
      </Field>
      <TextField
        id="exit-confirm"
        label={t('exitConfirm', { slug: d.slug })}
        value={confirmSlug}
        onChange={setConfirmSlug}
        error={invalid.has('confirmSlug') ? t('exitConfirmError', { slug: d.slug }) : null}
        autoComplete="off"
        spellCheck={false}
        required
        data-testid="exit-confirm"
      />
    </FormDialog>
  );
}

function CancelExitDialog({
  d,
  kind,
  readOnly,
  back,
  onClose,
  onDone,
  explain,
}: {
  d: PlatformInstituteDetail;
  kind: PlatformInstituteExit['kind'];
  readOnly: boolean;
  back: PlatformInstituteExit['previousStatus'];
  onClose: () => void;
  onDone: (list: PlatformInstituteExit[]) => void;
  explain: (e: unknown) => string;
}) {
  const t = useTranslations('platformInstitutes');
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const cancel = useMutation({
    mutationFn: () =>
      platformApi<PlatformInstituteExit[]>(`/platform/institutes/${d.id}/exits/cancel`, {
        method: 'POST',
        json: { reason: reason.trim() },
      }),
    onSuccess: onDone,
    onError: (e) => toast.error(explain(e)),
  });
  const submit = () => {
    const ok = reason.trim().length >= 3;
    setInvalid(!ok);
    if (ok) cancel.mutate();
  };
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('exitCancelTitle', { name: d.name })}
      description={
        readOnly
          ? t('exitCancelHint', { status: t(`status_${back ?? 'ACTIVE'}`) })
          : t('exitCancelHintNotYet')
      }
      submitLabel={t('exitCancel')}
      pending={cancel.isPending}
      onSubmit={submit}
      testId="exit-cancel-dialog"
    >
      {/* SS-4a.6: the next daily run lapses the trial again while its end date is still past. */}
      {kind === 'TRIAL_LAPSED' && (
        <p
          className="border-warning/40 bg-warning-soft rounded-lg border px-3 py-2 text-sm"
          data-testid="exit-cancel-trial-note"
        >
          {t('exitCancelTrialNote')}
        </p>
      )}
      {/* SS-5c.6: the next daily run lapses it again while an invoice is open past its grace. */}
      {kind === 'UNPAID' && (
        <p
          className="border-warning/40 bg-warning-soft rounded-lg border px-3 py-2 text-sm"
          data-testid="exit-cancel-unpaid-note"
        >
          {t('exitCancelUnpaidNote')}
        </p>
      )}
      <Field
        id="exit-cancel-reason"
        label={t('reason')}
        hint={t('reasonHint')}
        error={invalid ? t('errorReason') : null}
        required
      >
        <textarea
          id="exit-cancel-reason"
          className={textareaClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={invalid || undefined}
          data-testid="exit-cancel-reason"
        />
      </Field>
    </FormDialog>
  );
}
