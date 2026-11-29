'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MEAL_KINDS,
  formatCount,
  formatDate,
  toAsciiDigits,
  type BoardingChangeResult,
  type BoardingRoomsResponse,
  type BoardingRoomView,
  type MealKind,
  type MealPlanMemberView,
  type MealPlanView,
} from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  BoardingTabs,
  EndPreviewNote,
  FormError,
  StudentPicker,
  boardingKeys,
  useBoardingError,
  useChangeNotice,
  useEndPreview,
  useStudentName,
} from '@/components/boarding/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { ChoiceChip, SectionCard, TextField, ToggleField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { canConfirmEnd } from '@/lib/boarding';
import { canSee, navItem } from '@/lib/navigation';

/** OWNER/ADMIN only (MB-13); the API refuses anyone else too. */
export default function BoardingSetupPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('boarding'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Rooms />
        <Plans />
      </div>
    </ContextGate>
  );
}

function useSave() {
  const queryClient = useQueryClient();
  const describe = useBoardingError();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const run = async (send: () => Promise<unknown>, done: string, after?: () => void) => {
    setError(null);
    setSaving(true);
    try {
      await send();
      toast.success(done);
      await queryClient.invalidateQueries({ queryKey: ['boarding'] });
      after?.();
    } catch (err) {
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };
  return { run, error, saving };
}

// ─────────────────────────── Rooms ───────────────────────────

function Rooms() {
  const t = useTranslations('boarding.setup');
  const tCommon = useTranslations('boarding.common');
  const { client, session } = useAuth();
  const describe = useBoardingError();
  const rooms = useQuery({
    queryKey: boardingKeys.rooms(session?.tenant?.id),
    queryFn: () => client.api<BoardingRoomsResponse>('/boarding/rooms'),
  });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  if (rooms.isPending) return <Skeleton className="h-48 w-full" />;
  if (rooms.isError) {
    return <LoadError message={`${tCommon('loadFailed')} ${describe(rooms.error)}`} />;
  }
  return (
    <SectionCard
      id="boarding-setup-rooms"
      title={t('rooms')}
      hint={t('roomsHint')}
      actions={
        <Button size="sm" onClick={() => setEditing('new')} data-testid="boarding-add-room">
          <PlusIcon aria-hidden />
          {t('addRoom')}
        </Button>
      }
    >
      {editing === 'new' && <RoomForm room={null} onDone={() => setEditing(null)} />}
      <ul className="divide-y rounded-md border">
        {rooms.data.rooms.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium wrap-break-word">
                {r.name}
                {!r.isActive && (
                  <span className="text-muted-foreground ms-2 text-sm">{tCommon('inactive')}</span>
                )}
              </span>
              <Button size="sm" variant="outline" onClick={() => setEditing(r.id)}>
                {t('edit')}
              </Button>
            </div>
            {editing === r.id && <RoomForm room={r} onDone={() => setEditing(null)} />}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

/** Typed seat counts accept Bangla digits; the API refuses anything outside 1–100. */
const parseCount = (v: string) => {
  const n = Number(toAsciiDigits(v.trim()));
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : null;
};

function RoomForm({ room, onDone }: { room: BoardingRoomView | null; onDone: () => void }) {
  const t = useTranslations('boarding.setup');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const [name, setName] = useState(room?.name ?? '');
  const [building, setBuilding] = useState(room?.building ?? '');
  const [floor, setFloor] = useState(room?.floor ?? '');
  const [capacity, setCapacity] = useState(room ? formatCount(room.capacity, locale) : '');
  const [note, setNote] = useState(room?.note ?? '');
  const [active, setActive] = useState(room?.isActive ?? true);
  const save = useSave();
  const seats = parseCount(capacity);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || seats === null) return;
    const body = { name, building, floor, capacity: seats, note };
    void save.run(
      () =>
        room
          ? client.api(`/boarding/rooms/${room.id}`, {
              method: 'PATCH',
              json: { ...body, isActive: active },
            })
          : client.api('/boarding/rooms', { method: 'POST', json: body }),
      room ? t('saved') : t('created'),
      onDone,
    );
  };
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-md border p-3 sm:grid-cols-2" noValidate>
      <TextField
        id="room-name"
        label={t('name')}
        value={name}
        onChange={setName}
        maxLength={40}
        required
      />
      <TextField
        id="room-capacity"
        label={t('capacity')}
        value={capacity}
        onChange={setCapacity}
        inputMode="numeric"
        className="tabular-nums"
        required
        error={capacity && seats === null ? tCommon('required') : null}
      />
      <TextField
        id="room-building"
        label={t('building')}
        value={building}
        onChange={setBuilding}
        maxLength={40}
      />
      <TextField
        id="room-floor"
        label={t('floor')}
        value={floor}
        onChange={setFloor}
        maxLength={20}
      />
      <TextField
        id="room-note"
        label={t('note')}
        value={note}
        onChange={setNote}
        maxLength={200}
        className="sm:col-span-2"
      />
      {room && (
        <ToggleField id="room-active" checked={active} onChange={setActive} label={t('active')} />
      )}
      <div className="flex flex-col gap-2 sm:col-span-2">
        <FormError error={save.error} />
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={save.saving || !name.trim() || seats === null}
            data-testid="room-save"
          >
            {save.saving ? tCommon('saving') : t('save')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>
            {tCommon('cancel')}
          </Button>
        </div>
      </div>
    </form>
  );
}

// ─────────────────────────── Meal plans ───────────────────────────

function Plans() {
  const t = useTranslations('boarding.setup');
  const tMeal = useTranslations('boarding.meal');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useBoardingError();
  const plans = useQuery({
    queryKey: boardingKeys.plans(session?.tenant?.id),
    queryFn: () => client.api<MealPlanView[]>('/boarding/meal-plans'),
  });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (plans.isPending) return <Skeleton className="h-48 w-full" />;
  if (plans.isError) {
    return <LoadError message={`${tCommon('loadFailed')} ${describe(plans.error)}`} />;
  }
  return (
    <SectionCard
      id="boarding-setup-plans"
      title={t('plans')}
      hint={t('plansHint')}
      actions={
        <Button size="sm" onClick={() => setEditing('new')}>
          <PlusIcon aria-hidden />
          {t('addPlan')}
        </Button>
      }
    >
      {editing === 'new' && <PlanForm plan={null} onDone={() => setEditing(null)} />}
      <ul className="divide-y rounded-md border">
        {plans.data.map((p) => (
          <li key={p.id} className="flex flex-col gap-2 p-3" data-testid="meal-plan-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium wrap-break-word">
                  {locale === 'en' && p.nameEn ? p.nameEn : p.nameBn}
                  {!p.isActive && (
                    <span className="text-muted-foreground ms-2 text-sm">
                      {tCommon('inactive')}
                    </span>
                  )}
                </span>
                <span className="text-muted-foreground text-sm">
                  {p.meals.map((m) => tMeal(m)).join(', ')} ·{' '}
                  {t('membersCount', { count: formatCount(p.members, locale) })}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setOpen(open === p.id ? null : p.id)}
                >
                  {t('members')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(p.id)}>
                  {t('edit')}
                </Button>
              </div>
            </div>
            {editing === p.id && <PlanForm plan={p} onDone={() => setEditing(null)} />}
            {open === p.id && <Members plan={p} />}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-sm">
        <Link href="/fees/setup/heads" className="text-link hover:underline">
          {t('feesLink')}
        </Link>
      </p>
    </SectionCard>
  );
}

function PlanForm({ plan, onDone }: { plan: MealPlanView | null; onDone: () => void }) {
  const t = useTranslations('boarding.setup');
  const tMeal = useTranslations('boarding.meal');
  const tCommon = useTranslations('boarding.common');
  const { client } = useAuth();
  const [nameBn, setNameBn] = useState(plan?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(plan?.nameEn ?? '');
  const [meals, setMeals] = useState<MealKind[]>(plan?.meals ?? ['BREAKFAST', 'LUNCH', 'DINNER']);
  const [active, setActive] = useState(plan?.isActive ?? true);
  const save = useSave();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!nameBn.trim() || meals.length === 0) return;
    const body = { nameBn, nameEn, meals };
    void save.run(
      () =>
        plan
          ? client.api(`/boarding/meal-plans/${plan.id}`, {
              method: 'PATCH',
              json: { ...body, isActive: active },
            })
          : client.api('/boarding/meal-plans', { method: 'POST', json: body }),
      plan ? t('saved') : t('created'),
      onDone,
    );
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-md border p-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="plan-name-bn"
          label={t('nameBn')}
          value={nameBn}
          onChange={setNameBn}
          maxLength={80}
          required
        />
        <TextField
          id="plan-name-en"
          label={t('nameEn')}
          value={nameEn}
          onChange={setNameEn}
          maxLength={80}
          lang="en"
        />
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('meals')}</legend>
        <div className="flex flex-wrap gap-2">
          {MEAL_KINDS.map((m) => (
            <ChoiceChip
              key={m}
              type="checkbox"
              name="plan-meals"
              checked={meals.includes(m)}
              onChange={(on) =>
                setMeals((cur) =>
                  on
                    ? MEAL_KINDS.filter((k) => k === m || cur.includes(k))
                    : cur.filter((k) => k !== m),
                )
              }
            >
              {tMeal(m)}
            </ChoiceChip>
          ))}
        </div>
      </fieldset>
      {plan && (
        <ToggleField id="plan-active" checked={active} onChange={setActive} label={t('active')} />
      )}
      <FormError error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={save.saving || !nameBn.trim() || meals.length === 0}
        >
          {save.saving ? tCommon('saving') : t('save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}

/** A plan's members: add one from a day, end one (later unpaid meal dues are cancelled, MB-7). */
function Members({ plan }: { plan: MealPlanView }) {
  const t = useTranslations('boarding.setup');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const queryClient = useQueryClient();
  const describe = useBoardingError();
  const notice = useChangeNotice();
  const name = useStudentName();
  const rooms = useQuery<BoardingRoomsResponse>({
    queryKey: boardingKeys.rooms(tenantId),
    queryFn: () => client.api<BoardingRoomsResponse>('/boarding/rooms'),
  });
  const today = rooms.data?.today ?? '';
  const members = useQuery({
    queryKey: boardingKeys.members(tenantId, plan.id),
    queryFn: () => client.api<MealPlanMemberView[]>(`/boarding/meal-plans/${plan.id}/members`),
  });
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [ending, setEnding] = useState<string | null>(null);
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const preview = useEndPreview(
    `/boarding/meal-members/${ending ?? 'none'}/end-preview`,
    ending ? toDate || today : '',
  );
  const blocked = (preview.data?.blockedBy.length ?? 0) > 0;

  const send = async (path: string, method: 'POST' | 'PATCH', json: object, done: string) => {
    setError(null);
    setSaving(true);
    try {
      const result = await client.api<BoardingChangeResult<MealPlanMemberView>>(path, {
        method,
        json,
      });
      notice(result, done);
      await queryClient.invalidateQueries({ queryKey: ['boarding'] });
      setStudent(null);
      setEnding(null);
      setReason('');
    } catch (err) {
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <form
        className="flex flex-col gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!student) return;
          void send(
            `/boarding/meal-plans/${plan.id}/members`,
            'POST',
            { studentId: student.id, fromDate: fromDate || today },
            t('memberAdded'),
          );
        }}
      >
        <StudentPicker id={`member-student-${plan.id}`} value={student} onChange={setStudent} />
        <TextField
          id={`member-from-${plan.id}`}
          type="date"
          label={tCommon('fromDate')}
          value={fromDate || today}
          onChange={setFromDate}
          required
        />
        <Button type="submit" size="sm" disabled={saving || !student} className="self-start">
          {t('addMember')}
        </Button>
      </form>
      <FormError error={error} />
      {members.data && members.data.length === 0 && (
        <p className="text-muted-foreground text-sm">{t('noMembers')}</p>
      )}
      <ul className="divide-y">
        {(members.data ?? []).map((m) => (
          <li key={m.id} className="flex flex-col gap-2 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex min-w-0 flex-col">
                <span className="font-medium wrap-break-word">{name(m.student)}</span>
                <span className="text-muted-foreground text-sm">
                  {m.removed
                    ? tCommon('removed')
                    : m.toDate
                      ? tCommon('range', {
                          from: formatDate(m.fromDate, locale),
                          to: formatDate(m.toDate, locale),
                        })
                      : tCommon('since', { date: formatDate(m.fromDate, locale) })}
                </span>
              </span>
              {!m.removed && (m.toDate === null || m.toDate >= today) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setEnding(ending === m.id ? null : m.id)}
                >
                  {t('endMember')}
                </Button>
              )}
            </div>
            {ending === m.id && (
              <form
                className="grid gap-3 sm:grid-cols-2"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (reason.trim().length < 3) return;
                  void send(
                    `/boarding/meal-members/${m.id}/end`,
                    'PATCH',
                    { toDate: toDate || today, reason },
                    t('memberEnded'),
                  );
                }}
              >
                <TextField
                  id={`member-to-${m.id}`}
                  type="date"
                  label={tCommon('toDate')}
                  value={toDate || today}
                  onChange={setToDate}
                  required
                />
                <TextField
                  id={`member-reason-${m.id}`}
                  label={tCommon('reason')}
                  value={reason}
                  onChange={setReason}
                  maxLength={200}
                  required
                />
                <div className="sm:col-span-2">
                  <EndPreviewNote preview={preview.data} error={preview.error} />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!canConfirmEnd({ saving, reason, loading: preview.isLoading, blocked })}
                  className="self-start"
                >
                  {t('endMember')}
                </Button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
