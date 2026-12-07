'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  STAFF_LEAVE_LIMITS,
  formatCount,
  formatYear,
  type StaffLeaveApplicationView,
  type StaffLeavePerson,
  type StaffLeavePreview,
  type StaffLeaveTypeView,
} from '@jantrik/shared';
import { ArrowLeftIcon, RotateCcwIcon, SendIcon, TriangleAlertIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { SelectField, TextField } from '@/components/form-kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  allowanceNotes,
  leaveAttemptAfter,
  leaveBody,
  leaveFieldsLocked,
  leaveFormProblem,
  leaveKeys,
  leaveTypeName,
  type LeaveForm,
  type LeaveFormProblem,
} from '@/lib/staff-leave';
import { randomId } from '@/lib/uuid';
import { cn } from '@/lib/utils';
import {
  LeaveEmpty,
  LeaveFormError,
  LeaveLoadError,
  leavePersonName,
  useInvalidateLeave,
  useLeaveDates,
  useLeaveError,
  useLeaveRoles,
  useWorkingDays,
} from './kit';

const EMPTY: LeaveForm = { typeId: '', from: '', to: '', reason: '', userId: null };

/**
 * Applying for leave (phone first): the type, the days, the reason; what the days come to and
 * what is left of the allowance after them, before sending (warns, never blocks: SL-8). An owner
 * or admin may enter a paper application for someone else (SL-4). A save with no answer keeps its
 * request id and its fields, so sending again can never make a second application (SL-17).
 */
export function ApplyForm() {
  const t = useTranslations('staffLeave.apply');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { isDecider } = useLeaveRoles();
  const describe = useLeaveError();
  const invalidate = useInvalidateLeave();
  const router = useRouter();
  const id = useId();

  const types = useQuery({
    queryKey: leaveKeys.types(tenantId),
    queryFn: () => client.api<StaffLeaveTypeView[]>('/staff-leave/types'),
  });
  const people = useQuery({
    queryKey: leaveKeys.people(tenantId),
    queryFn: () => client.api<StaffLeavePerson[]>('/staff-leave/people'),
    enabled: isDecider,
  });

  const [form, setForm] = useState<LeaveForm>(EMPTY);
  const [onBehalf, setOnBehalf] = useState(false);
  const [tried, setTried] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (requestId: string) =>
      client.api<StaffLeaveApplicationView>('/staff-leave/applications', {
        method: 'POST',
        json: leaveBody(form, requestId),
      }),
  });
  const saved = save.isSuccess;
  const locked = leaveFieldsLocked({ saving: save.isPending, saved, pendingId });
  const problem = leaveFormProblem(form, { onBehalf });

  const set = (patch: Partial<LeaveForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem || save.isPending || saved) return;
    // A new attempt gets a new id; sending again after no answer reuses the one it had.
    const requestId = pendingId ?? randomId();
    setPendingId(requestId);
    setFailure(null);
    try {
      await save.mutateAsync(requestId);
      setPendingId(null);
      invalidate();
      toast.success(t('saved'));
      // A paper application waits among the requests; one's own among one's leave.
      router.push(onBehalf ? '/leave/requests' : '/leave');
    } catch (error) {
      setPendingId(leaveAttemptAfter(error, requestId));
      setFailure(describe(error));
    }
  };

  if (types.isPending) return <Skeleton className="h-96 w-full" />;
  if (types.isError) {
    return (
      <LeaveLoadError
        message={`${t('loadFailed')} ${describe(types.error)}`}
        onRetry={() => void types.refetch()}
      />
    );
  }
  const active = types.data.filter((type) => type.isActive);
  if (active.length === 0) {
    return (
      <LeaveEmpty
        title={t('noTypes')}
        text={isDecider ? t('noTypesDecider') : t('noTypesHint')}
        testId="leave-no-types"
        action={
          isDecider ? (
            <ButtonLink href="/leave/types" className="min-h-11">
              {t('setupTypes')}
            </ButtonLink>
          ) : undefined
        }
      />
    );
  }
  const chosenType = active.find((type) => type.id === form.typeId) ?? null;
  const shown = (p: LeaveFormProblem) => tried && problem === p;
  const reasonLength = [...form.reason.trim()].length;

  return (
    <form
      className="bg-card rounded-card shadow-card flex flex-col gap-5 border p-(--panel-p)"
      onSubmit={(e) => void submit(e)}
      noValidate
      data-testid="leave-apply-form"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
      </div>

      {isDecider && (
        <fieldset className="flex flex-col gap-2" disabled={locked}>
          <legend className="mb-1.5 text-sm font-medium">{t('for')}</legend>
          <div className="flex flex-wrap gap-2">
            {([false, true] as const).map((other) => (
              <label
                key={String(other)}
                className={cn(
                  'flex min-h-(--touch-min) cursor-pointer items-center gap-2 rounded-full border px-4 text-sm font-medium',
                  onBehalf === other ? 'border-primary-ink bg-primary-soft' : 'bg-card',
                )}
              >
                <input
                  type="radio"
                  name={`${id}-for`}
                  className="accent-primary size-4"
                  checked={onBehalf === other}
                  onChange={() => {
                    setOnBehalf(other);
                    if (!other) set({ userId: null });
                  }}
                  data-testid={other ? 'leave-for-other' : 'leave-for-self'}
                />
                {other ? t('forOther') : t('forSelf')}
              </label>
            ))}
          </div>
          {onBehalf && (
            <SelectField
              id={`${id}-person`}
              label={t('person')}
              value={form.userId ?? ''}
              onChange={(v) => set({ userId: v || null })}
              placeholder={people.isPending ? t('peopleLoading') : t('personPlaceholder')}
              options={(people.data ?? [])
                .filter((p) => p.userId !== session?.user.id)
                .map((p) => ({ value: p.userId, label: leavePersonName(p, locale) }))}
              hint={t('forOtherHint')}
              error={shown('person') ? t('problems.person') : null}
              required
              disabled={locked}
            />
          )}
        </fieldset>
      )}

      <SelectField
        id={`${id}-type`}
        label={t('type')}
        value={form.typeId}
        onChange={(v) => set({ typeId: v })}
        placeholder={t('typePlaceholder')}
        options={active.map((type) => ({
          value: type.id,
          label: type.paid
            ? leaveTypeName(type, locale)
            : t('typeUnpaid', { name: leaveTypeName(type, locale) }),
        }))}
        error={shown('type') ? t('problems.type') : null}
        required
        disabled={locked}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id={`${id}-from`}
          type="date"
          label={t('from')}
          value={form.from}
          onChange={(v) =>
            set({
              from: v as LeaveForm['from'],
              ...(form.to === '' ? { to: v as LeaveForm['to'] } : {}),
            })
          }
          error={shown('from') ? t('problems.from') : null}
          required
          disabled={locked}
          data-testid="leave-from"
        />
        <TextField
          id={`${id}-to`}
          type="date"
          label={t('to')}
          value={form.to}
          onChange={(v) => set({ to: v as LeaveForm['to'] })}
          min={form.from || undefined}
          error={shown('to') ? t('problems.to') : shown('order') ? t('problems.order') : null}
          required
          disabled={locked}
          data-testid="leave-to"
        />
      </div>

      {chosenType && form.from && form.to && form.from <= form.to && (
        <ApplyPreview
          typeId={chosenType.id}
          from={form.from}
          to={form.to}
          userId={onBehalf ? form.userId : null}
          unpaid={!chosenType.paid}
        />
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-reason`}>
          {t('reason')}
          <span aria-hidden className="text-destructive">
            *
          </span>
        </Label>
        <textarea
          id={`${id}-reason`}
          value={form.reason}
          onChange={(e) => set({ reason: e.target.value })}
          rows={3}
          maxLength={STAFF_LEAVE_LIMITS.reasonMax}
          required
          disabled={locked}
          aria-invalid={shown('reason') || undefined}
          aria-describedby={`${id}-reason-hint`}
          data-testid="leave-reason"
          className={cn(
            'border-input bg-card min-h-24 w-full min-w-0 rounded-md border px-2.5 py-2 text-(length:--input-fs) outline-none',
            'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3',
            'aria-invalid:border-destructive disabled:opacity-60',
          )}
        />
        <p
          id={`${id}-reason-hint`}
          className={cn('text-sm', shown('reason') ? 'text-destructive' : 'text-muted-foreground')}
          role={shown('reason') ? 'alert' : undefined}
        >
          {shown('reason')
            ? t('problems.reason', {
                min: formatCount(STAFF_LEAVE_LIMITS.reasonMin, locale),
                max: formatCount(STAFF_LEAVE_LIMITS.reasonMax, locale),
              })
            : t('reasonHint', {
                count: formatCount(reasonLength, locale),
                max: formatCount(STAFF_LEAVE_LIMITS.reasonMax, locale),
              })}
        </p>
      </div>

      {pendingId && !save.isPending && (
        <p
          className="bg-warning-soft text-warning rounded-card flex items-start gap-2 px-3 py-2 text-sm"
          role="status"
          data-testid="leave-no-answer"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t('noAnswer')}
        </p>
      )}
      <LeaveFormError error={failure && !pendingId ? failure : null} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <ButtonLink href="/leave" variant="outline" className="min-h-11">
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {t('back')}
        </ButtonLink>
        <div className="flex flex-wrap gap-2">
          {pendingId && !save.isPending && (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                // The fields open again under a new request id. Safe: had the lost save gone through,
                // the same days would be refused as overlapping it (SL-7).
                setPendingId(null);
                setFailure(null);
              }}
              data-testid="leave-start-over"
            >
              <RotateCcwIcon aria-hidden />
              {t('edit')}
            </Button>
          )}
          <Button
            type="submit"
            className="min-h-11"
            disabled={save.isPending || saved}
            aria-busy={save.isPending || undefined}
            data-testid="leave-submit"
          >
            <SendIcon aria-hidden />
            {save.isPending ? t('saving') : pendingId ? t('sendAgain') : t('submit')}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** The days the range comes to and the allowance after it, as the API counts them. */
function ApplyPreview({
  typeId,
  from,
  to,
  userId,
  unpaid,
}: {
  typeId: string;
  from: string;
  to: string;
  userId: string | null;
  unpaid: boolean;
}) {
  const t = useTranslations('staffLeave.apply');
  const tErrors = useTranslations('staffLeave.errors');
  const tStatus = useTranslations('staffLeave.status');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const dates = useLeaveDates();
  const days = useWorkingDays();
  const query = `typeId=${typeId}&from=${from}&to=${to}${userId ? `&userId=${userId}` : ''}`;
  const preview = useQuery({
    queryKey: leaveKeys.preview(session?.tenant?.id, query),
    queryFn: () => client.api<StaffLeavePreview>(`/staff-leave/preview?${query}`),
    staleTime: 30_000,
  });
  const p = preview.data;
  if (!p) {
    return preview.isPending ? <Skeleton className="h-16 w-full" /> : null;
  }
  const f = (n: number) => formatCount(n, locale);
  return (
    <div
      className="bg-muted/60 rounded-card flex flex-col gap-1.5 px-4 py-3 text-sm"
      aria-live="polite"
      data-testid="leave-preview"
    >
      {p.problem ? (
        <p className="text-destructive font-medium" data-testid="leave-preview-problem">
          {tErrors(p.problem)}
        </p>
      ) : p.workingDays === 0 ? (
        <p className="text-destructive font-medium" data-testid="leave-preview-problem">
          {tErrors('NO_WORKING_DAYS')}
        </p>
      ) : (
        <>
          <p className="font-numeric font-semibold" data-testid="leave-preview-days">
            {days(p.workingDays)}
          </p>
          <p className="text-muted-foreground">{t('workingDaysHint')}</p>
          <ul className="flex flex-col gap-0.5">
            {allowanceNotes(p).map(({ year, note }) => (
              <li
                key={year}
                className={cn('font-numeric', note.kind === 'over' && 'text-warning font-medium')}
              >
                {note.kind === 'over'
                  ? t('afterOver', { year: formatYear(year, locale), over: f(note.over) })
                  : note.kind === 'within'
                    ? t('afterLeft', { year: formatYear(year, locale), left: f(note.left) })
                    : t('afterNoLimit', { year: formatYear(year, locale), taken: f(note.taken) })}
              </li>
            ))}
          </ul>
          {unpaid && <p className="text-muted-foreground">{t('unpaidNote')}</p>}
        </>
      )}
      {p.overlap && (
        <p className="text-destructive font-medium" data-testid="leave-preview-overlap">
          {t('overlap', {
            dates: dates(p.overlap.from, p.overlap.to),
            status: tStatus(p.overlap.status),
          })}
        </p>
      )}
    </div>
  );
}
