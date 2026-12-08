'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  DEFAULT_STAFF_LEAVE_TYPES,
  STAFF_LEAVE_LIMITS,
  formatCount,
  toAsciiDigits,
  type StaffLeaveTypeView,
} from '@jantrik/shared';
import { ArchiveIcon, ArchiveRestoreIcon, PencilIcon, PlusIcon, SparklesIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { TextField, ToggleField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import {
  DeciderGate,
  LeaveEmpty,
  LeaveFormError,
  LeaveLoadError,
  LeaveTabs,
  useInvalidateLeave,
  useLeaveError,
} from '@/components/staff-leave/kit';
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
import { leaveKeys, leaveTypeName } from '@/lib/staff-leave';

export default function LeaveTypesPage() {
  return (
    <DeciderGate>
      <div className="flex flex-col gap-(--section-gap)">
        <LeaveTabs />
        <Types />
      </div>
    </DeciderGate>
  );
}

/**
 * The institute's leave types (SL-1): each with its yearly allowance in working days (or no
 * limit) and whether it is paid. A type is never deleted (applications name it); it is retired,
 * and new applications can no longer use it. The usual three are one tap away (the allowances
 * are a starting point for the institute to check).
 */
function Types() {
  const t = useTranslations('staffLeave.types');
  const { client, session } = useAuth();
  const describe = useLeaveError();
  const invalidate = useInvalidateLeave();
  const [editing, setEditing] = useState<StaffLeaveTypeView | 'new' | null>(null);
  const q = useQuery({
    queryKey: leaveKeys.types(session?.tenant?.id),
    queryFn: () => client.api<StaffLeaveTypeView[]>('/staff-leave/types'),
  });
  const defaults = useMutation({
    mutationFn: () => client.api('/staff-leave/types/defaults', { method: 'POST' }),
    onSuccess: () => {
      invalidate();
      toast.success(t('defaultsDone'));
    },
    onError: (error) => toast.error(describe(error)),
  });
  const toggle = useMutation({
    mutationFn: (type: StaffLeaveTypeView) =>
      client.api(`/staff-leave/types/${type.id}`, {
        method: 'PATCH',
        json: { isActive: !type.isActive },
      }),
    onSuccess: (_, type) => {
      invalidate();
      toast.success(type.isActive ? t('retired') : t('restored'));
    },
    onError: (error) => toast.error(describe(error)),
  });

  if (q.isError) {
    return (
      <LeaveLoadError
        message={`${t('loadFailed')} ${describe(q.error)}`}
        onRetry={() => void q.refetch()}
      />
    );
  }
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const types = q.data;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="leave-types">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        {types.length > 0 && (
          <Button
            className="min-h-11"
            onClick={() => setEditing('new')}
            data-testid="leave-type-add"
          >
            <PlusIcon aria-hidden />
            {t('add')}
          </Button>
        )}
      </div>

      {types.length === 0 ? (
        <LeaveEmpty
          title={t('emptyTitle')}
          text={t('emptyText')}
          testId="leave-types-empty"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                className="min-h-11"
                onClick={() => defaults.mutate()}
                disabled={defaults.isPending}
                data-testid="leave-types-defaults"
              >
                <SparklesIcon aria-hidden />
                {t('defaults')}
              </Button>
              <Button variant="outline" className="min-h-11" onClick={() => setEditing('new')}>
                <PlusIcon aria-hidden />
                {t('addOwn')}
              </Button>
            </div>
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {types.map((type) => (
            <TypeRow
              key={type.id}
              type={type}
              onEdit={() => setEditing(type)}
              onToggle={() => toggle.mutate(type)}
              busy={toggle.isPending}
            />
          ))}
        </ul>
      )}
      {types.length === 0 && <DefaultsPreview />}
      {editing && (
        <TypeDialog
          type={editing === 'new' ? null : editing}
          nextOrder={Math.max(0, ...types.map((x) => x.sortOrder)) + 1}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** What "the usual types" would add, so the choice is made knowing it. */
function DefaultsPreview() {
  const t = useTranslations('staffLeave.types');
  const locale = useLocale() as Locale;
  return (
    <section
      className="text-muted-foreground flex flex-col gap-1 text-sm"
      aria-label={t('defaults')}
    >
      <p>{t('defaultsList')}</p>
      <ul className="list-inside list-disc">
        {DEFAULT_STAFF_LEAVE_TYPES.map((d) => (
          <li key={d.nameBn} className="font-numeric">
            {leaveTypeName(d, locale)}:{' '}
            {d.yearlyDays === null
              ? t('noLimit')
              : t('allowance', { days: formatCount(d.yearlyDays, locale) })}
            {!d.paid && ` (${t('unpaid')})`}
          </li>
        ))}
      </ul>
      <p>{t('defaultsVerify')}</p>
    </section>
  );
}

function TypeRow({
  type,
  onEdit,
  onToggle,
  busy,
}: {
  type: StaffLeaveTypeView;
  onEdit: () => void;
  onToggle: () => void;
  busy: boolean;
}) {
  const t = useTranslations('staffLeave.types');
  const locale = useLocale() as Locale;
  const name = leaveTypeName(type, locale);
  return (
    <li
      className="bg-card rounded-card shadow-card flex flex-wrap items-center justify-between gap-3 border p-(--panel-p)"
      data-testid="leave-type"
      data-active={type.isActive}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-semibold break-words">{name}</span>
          {!type.paid && <Pill tone="neutral">{t('unpaid')}</Pill>}
          {!type.isActive && <Pill tone="warning">{t('retiredBadge')}</Pill>}
        </span>
        <span className="text-muted-foreground font-numeric text-sm">
          {type.yearlyDays === null
            ? t('noLimit')
            : t('allowance', { days: formatCount(type.yearlyDays, locale) })}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          className="min-h-(--touch-min)"
          onClick={onEdit}
          aria-label={t('editOf', { name })}
        >
          <PencilIcon aria-hidden />
          <span className="hidden sm:inline">{t('edit')}</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="min-h-(--touch-min)"
          onClick={onToggle}
          disabled={busy}
          aria-label={type.isActive ? t('retireOf', { name }) : t('restoreOf', { name })}
        >
          {type.isActive ? <ArchiveIcon aria-hidden /> : <ArchiveRestoreIcon aria-hidden />}
          <span className="hidden sm:inline">{type.isActive ? t('retire') : t('restore')}</span>
        </Button>
      </div>
    </li>
  );
}

/** Add a type or change one: its names, its allowance (empty: no limit), paid or not. */
function TypeDialog({
  type,
  nextOrder,
  onClose,
}: {
  type: StaffLeaveTypeView | null;
  nextOrder: number;
  onClose: () => void;
}) {
  const t = useTranslations('staffLeave.types');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = useLeaveError();
  const invalidate = useInvalidateLeave();
  const id = useId();
  const [nameBn, setNameBn] = useState(type?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(type?.nameEn ?? '');
  const [days, setDays] = useState(
    type?.yearlyDays === null || type === null ? '' : formatCount(type.yearlyDays, locale),
  );
  const [paid, setPaid] = useState(type?.paid ?? true);
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const daysAscii = toAsciiDigits(days.trim());
  const daysBad =
    daysAscii !== '' &&
    (!/^\d+$/.test(daysAscii) || Number(daysAscii) > STAFF_LEAVE_LIMITS.yearlyDaysMax);
  const nameBad = nameBn.trim() === '';
  const save = useMutation({
    mutationFn: () => {
      const body = {
        nameBn: nameBn.trim(),
        nameEn: nameEn.trim() || null,
        yearlyDays: daysAscii === '' ? null : Number(daysAscii),
        paid,
      };
      return type
        ? client.api(`/staff-leave/types/${type.id}`, { method: 'PATCH', json: body })
        : client.api('/staff-leave/types', {
            method: 'POST',
            json: { ...body, sortOrder: nextOrder },
          });
    },
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (nameBad || daysBad || save.isPending) return;
    setFailure(null);
    try {
      await save.mutateAsync();
      invalidate();
      toast.success(type ? t('saved') : t('added'));
      onClose();
    } catch (error) {
      setFailure(describe(error));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
        data-testid="leave-type-dialog"
      >
        <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <DialogHeader className="pe-8">
            <DialogTitle>{type ? t('editTitle') : t('addTitle')}</DialogTitle>
            <DialogDescription>{t('dialogHint')}</DialogDescription>
          </DialogHeader>
          <TextField
            id={`${id}-bn`}
            label={t('nameBn')}
            value={nameBn}
            onChange={setNameBn}
            maxLength={STAFF_LEAVE_LIMITS.typeName}
            error={tried && nameBad ? t('nameRequired') : null}
            required
            autoComplete="off"
            data-testid="leave-type-name-bn"
          />
          <TextField
            id={`${id}-en`}
            label={t('nameEn')}
            value={nameEn}
            onChange={setNameEn}
            maxLength={STAFF_LEAVE_LIMITS.typeName}
            autoComplete="off"
            lang="en"
          />
          <TextField
            id={`${id}-days`}
            label={t('yearlyDays')}
            value={days}
            onChange={setDays}
            inputMode="numeric"
            hint={t('yearlyDaysHint')}
            error={
              tried && daysBad
                ? t('yearlyDaysBad', { max: formatCount(STAFF_LEAVE_LIMITS.yearlyDaysMax, locale) })
                : null
            }
            autoComplete="off"
            data-testid="leave-type-days"
          />
          <ToggleField
            id={`${id}-paid`}
            checked={paid}
            onChange={setPaid}
            label={t('paid')}
            hint={t('paidHint')}
          />
          <LeaveFormError error={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} className="min-h-11">
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              disabled={save.isPending}
              aria-busy={save.isPending || undefined}
              className="min-h-11"
              data-testid="leave-type-save"
            >
              {type ? t('save') : t('addConfirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
