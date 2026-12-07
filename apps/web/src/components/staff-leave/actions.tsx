'use client';

import { useQuery } from '@tanstack/react-query';
import {
  STAFF_LEAVE_LIMITS,
  formatCount,
  formatYear,
  type StaffLeaveActions,
  type StaffLeaveApplicationView,
  type StaffLeavePreview,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { allowanceNotes, leaveKeys } from '@/lib/staff-leave';
import { useInvalidateLeave, useLeaveError } from './kit';

type Action = keyof StaffLeaveActions;

/** Each action: its route, and whether it takes a note (none, optional, required). */
const ACTIONS: Record<
  Action,
  { path: string; field: 'note' | 'reason' | null; required: boolean; destructive: boolean }
> = {
  decide: { path: 'approve', field: 'note', required: false, destructive: false },
  cancel: { path: 'cancel', field: null, required: false, destructive: true },
  requestCancel: { path: 'cancel-request', field: 'reason', required: false, destructive: false },
  withdraw: { path: 'withdraw', field: 'reason', required: true, destructive: true },
  acceptCancel: { path: 'cancel-request/accept', field: null, required: false, destructive: true },
  declineCancel: {
    path: 'cancel-request/decline',
    field: 'note',
    required: true,
    destructive: false,
  },
};
/** "Refuse" shares `decide` with "approve" but has its own route and needs a note. */
const REFUSE = { path: 'refuse', field: 'note' as const, required: true, destructive: true };

type Shown = Action | 'refuse';
const ORDER: Shown[] = [
  'decide',
  'refuse',
  'acceptCancel',
  'declineCancel',
  'withdraw',
  'requestCancel',
  'cancel',
];

/**
 * The buttons for what the asking person may do with an application now (the API decides the
 * same: `actions`), each in a dialog with its note: approve (note optional), refuse (note
 * required), withdraw (reason required), cancel, ask to cancel, accept or decline a request.
 */
export function ApplicationActions({ a }: { a: StaffLeaveApplicationView }) {
  const t = useTranslations('staffLeave.actions');
  const [open, setOpen] = useState<Shown | null>(null);
  const shown = ORDER.filter((s) => (s === 'refuse' ? a.actions.decide : a.actions[s]));
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {shown.map((s) => (
        <Button
          key={s}
          type="button"
          size="sm"
          variant={s === 'decide' ? 'default' : 'outline'}
          className="min-h-(--touch-min)"
          onClick={() => setOpen(s)}
          data-testid={`leave-action-${s}`}
        >
          {t(`${s}.button`)}
        </Button>
      ))}
      {open && <ActionDialog a={a} action={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ActionDialog({
  a,
  action,
  onClose,
}: {
  a: StaffLeaveApplicationView;
  action: Shown;
  onClose: () => void;
}) {
  const t = useTranslations('staffLeave.actions');
  const { client } = useAuth();
  const invalidate = useInvalidateLeave();
  const describe = useLeaveError();
  const spec = action === 'refuse' ? REFUSE : ACTIONS[action];
  const run = async (text: string | null) => {
    await client.api(`/staff-leave/applications/${a.id}/${spec.path}`, {
      method: 'POST',
      json: spec.field ? { [spec.field]: text } : {},
    });
    invalidate();
    toast.success(t(`${action}.done`));
    onClose();
  };
  return (
    <NoteDialog
      title={t(`${action}.title`)}
      description={t(`${action}.hint`)}
      field={spec.field ? { label: t(`${action}.field`), required: spec.required } : null}
      confirmLabel={t(`${action}.confirm`)}
      destructive={spec.destructive}
      onConfirm={run}
      errorText={describe}
      onClose={onClose}
      testId={`leave-dialog-${action}`}
    >
      {action === 'decide' && <DecisionAllowance a={a} />}
    </NoteDialog>
  );
}

/** Before approving: the person's allowance of the type after this leave (warns, never blocks). */
function DecisionAllowance({ a }: { a: StaffLeaveApplicationView }) {
  const t = useTranslations('staffLeave.actions');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const query = `typeId=${a.type.id}&from=${a.from}&to=${a.to}&userId=${a.person.id}`;
  const preview = useQuery({
    queryKey: leaveKeys.preview(session?.tenant?.id, query),
    queryFn: () => client.api<StaffLeavePreview>(`/staff-leave/preview?${query}`),
  });
  if (!preview.data) return null;
  const f = (n: number) => formatCount(n, locale);
  return (
    <ul className="flex flex-col gap-1 text-sm" data-testid="leave-decision-allowance">
      {allowanceNotes(preview.data).map(({ year, note }) => (
        <li key={year} className={note.kind === 'over' ? 'text-warning font-medium' : undefined}>
          {note.kind === 'over'
            ? t('afterOver', { year: formatYear(year, locale), over: f(note.over) })
            : note.kind === 'within'
              ? t('afterLeft', { year: formatYear(year, locale), left: f(note.left) })
              : t('afterNoLimit', { year: formatYear(year, locale), taken: f(note.taken) })}
        </li>
      ))}
    </ul>
  );
}

/**
 * A dialog that confirms a step, with a note when it takes one: checked here first (3–500
 * characters when required), then `onConfirm` does the request and throws on failure, shown
 * inside the dialog so it can be fixed and tried again.
 */
export function NoteDialog({
  title,
  description,
  field,
  confirmLabel,
  destructive,
  onConfirm,
  errorText,
  onClose,
  testId,
  children,
}: {
  title: string;
  description?: string;
  field: { label: string; required: boolean } | null;
  confirmLabel: string;
  destructive: boolean;
  onConfirm: (text: string | null) => Promise<void>;
  errorText: (error: unknown) => string;
  onClose: () => void;
  testId?: string;
  children?: ReactNode;
}) {
  const t = useTranslations('staffLeave.actions');
  const id = useId();
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const length = [...text.trim()].length;
  const short = field?.required === true && length < STAFF_LEAVE_LIMITS.noteMin;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (short || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await onConfirm(field && length > 0 ? text.trim() : null);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        data-testid={testId}
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <DialogHeader className="pe-8">
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {children}
          {field && (
            <TextField
              id={`${id}-note`}
              label={field.label}
              value={text}
              onChange={setText}
              hint={field.required ? t('noteRequired') : t('noteOptional')}
              error={tried && short ? t('noteShort') : null}
              required={field.required}
              maxLength={STAFF_LEAVE_LIMITS.noteMax}
              autoComplete="off"
              data-testid="leave-dialog-note"
            />
          )}
          {failure && (
            <p className="text-destructive text-sm" role="alert" data-testid="leave-dialog-error">
              {failure}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} className="min-h-11">
              {t('back')}
            </Button>
            <Button
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={busy}
              aria-busy={busy || undefined}
              className="min-h-11"
              data-testid="leave-dialog-confirm"
            >
              {busy ? t('working') : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
