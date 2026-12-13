'use client';

import { useMutation } from '@tanstack/react-query';
import {
  defaultInvigilators,
  formatCount,
  formatDate,
  formatWallClock,
  MAX_INVIGILATORS_PER_ROOM,
  toAsciiDigits,
  type InvigilationDutyView,
  type InvigilationRoomView,
  type InvigilationRoster,
  type InvigilationSittingView,
  type InvigilationTeacher,
  type PersonRef,
} from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon, Wand2Icon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamError, useExamQuery, useInvalidateExams } from '@/lib/exams/api';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { ExamDialog, LoadError, useName } from './kit';

// The exam invigilation roster (workload item 9, docs/exams.md → Invigilation; OWNER/ADMIN):
// generate it, change, swap, add or remove a duty, and print it (A4 by date, or a slip per
// teacher). Picking a teacher already on duty at that sitting swaps the two.

type View = 'roster' | 'slips';

const ERRORS = [
  'TEACHER_AWAY',
  'TEACHER_BUSY',
  'CHIEF_TAKEN',
  'ROOM_FULL',
  'NOT_A_SITTING',
  'ROOM_NOT_IN_SITTING',
  'NO_SITTINGS',
  'SAME_TEACHER',
];

const personName = (p: PersonRef, locale: Locale) => displayName(p.nameBn, p.name, locale) || '—';

function useExplain() {
  const t = useTranslations('exams.invigilation.errors');
  const fallback = useExamError();
  return (e: unknown) =>
    e instanceof ApiError && e.code && ERRORS.includes(e.code) ? t(e.code) : fallback(e);
}

/** One roster write (the API answers with the whole roster, or nothing for a removal). */
function useRosterWrite(examId: string) {
  const t = useTranslations('exams.invigilation');
  const { client } = useAuth();
  const invalidate = useInvalidateExams();
  const explain = useExplain();
  return useMutation({
    mutationFn: (req: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; json?: unknown }) =>
      client.api<InvigilationRoster | undefined>(`/exams/${examId}/invigilation${req.path}`, {
        method: req.method,
        ...(req.json === undefined ? {} : { json: req.json }),
      }),
    onSuccess: (_, req) => {
      invalidate();
      toast.success(req.method === 'DELETE' ? t('removed') : t('saved'));
    },
    onError: (e) => toast.error(explain(e)),
  });
}

export function InvigilationScreen() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('exams.invigilation');
  const q = useExamQuery<InvigilationRoster>(`/exams/${id}/invigilation`);
  const [view, setView] = useState<View>('roster');
  const [generating, setGenerating] = useState(false);
  const data = q.data;
  const hasSittings = !!data && data.sittings.length > 0;
  const hasDuties = !!data && data.sittings.some((s) => s.rooms.some((r) => r.duties.length > 0));
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Link
            href={`/exams/${id}?tab=students`}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 text-sm"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {t('back')}
          </Link>
          <span className="flex-1" />
          {data?.exam.status === 'OPEN' && hasSittings && (
            <Button
              variant="outline"
              onClick={() => setGenerating(true)}
              data-testid="invigilation-generate"
            >
              <Wand2Icon aria-hidden />
              {hasDuties ? t('regenerate') : t('generate')}
            </Button>
          )}
          <Button onClick={() => window.print()} disabled={!hasSittings} data-testid="print">
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
        <header className="flex flex-wrap items-end justify-between gap-3 print:hidden">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="text-xl font-semibold">{t('title')}</h1>
            <p className="text-muted-foreground max-w-prose text-sm">{t('hint')}</p>
          </div>
          {hasSittings && (
            <SegmentedControl
              label={t('show')}
              value={view}
              onChange={setView}
              options={[
                { value: 'roster', label: t('view.roster') },
                { value: 'slips', label: t('view.slips') },
              ]}
              testId="invigilation-view"
            />
          )}
        </header>
        {q.isLoading ? (
          <Skeleton className="rounded-card h-96" />
        ) : q.error || !data ? (
          <LoadError error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <Body data={data} view={view} examId={id} />
        )}
        {generating && data && (
          <GenerateDialog data={data} examId={id} onClose={() => setGenerating(false)} />
        )}
      </div>
    </PageGate>
  );
}

function Body({ data, view, examId }: { data: InvigilationRoster; view: View; examId: string }) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const editable = data.exam.status === 'OPEN';
  return (
    <>
      <div className="flex flex-col gap-2 print:hidden">
        {!editable && (
          <Alert>
            <AlertDescription>{t('notOpen')}</AlertDescription>
          </Alert>
        )}
        {data.sittings.length === 0 && (
          <Alert>
            <AlertDescription>{t('noSittings')}</AlertDescription>
          </Alert>
        )}
        {data.unscheduledPapers > 0 && (
          <Alert>
            <AlertDescription>
              {t('unscheduled', { count: formatCount(data.unscheduledPapers, locale) })}
            </AlertDescription>
          </Alert>
        )}
        {data.unseated > 0 && (
          <Alert>
            <AlertDescription>
              {t('unseated', { count: formatCount(data.unseated, locale) })}
            </AlertDescription>
          </Alert>
        )}
      </div>
      {data.stale.length > 0 && <StaleList data={data} examId={examId} editable={editable} />}
      {data.sittings.length > 0 &&
        (view === 'roster' ? (
          <RosterSheet data={data} examId={examId} editable={editable} />
        ) : (
          <Slips data={data} />
        ))}
      {data.sittings.length > 0 && <Load teachers={data.teachers} />}
    </>
  );
}

/** The print's heading line: the institute, the exam and what this is. */
function useHeading(data: InvigilationRoster) {
  const t = useTranslations('exams.invigilation');
  const name = useName();
  return `${data.institute.name} · ${name(data.exam)} · ${t('title')}`;
}

function RosterSheet({
  data,
  examId,
  editable,
}: {
  data: InvigilationRoster;
  examId: string;
  editable: boolean;
}) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const name = useName();
  const heading = useHeading(data);
  const days = new Map<string, InvigilationSittingView[]>();
  for (const s of data.sittings) days.set(s.date, [...(days.get(s.date) ?? []), s]);
  return (
    <div
      className="invigilation-print print-area flex flex-col gap-6"
      data-testid="invigilation-roster"
    >
      {[...days].map(([date, sittings]) => (
        <section
          key={date}
          className="invigilation-day bg-card rounded-card shadow-card flex flex-col gap-4 border p-(--panel-p) print:border-0 print:p-0 print:shadow-none"
        >
          <div className="flex flex-col gap-0.5">
            <span className="text-muted-foreground text-xs print:text-black">{heading}</span>
            <h2 className="text-lg font-semibold">{formatDate(date, locale, 'full')}</h2>
          </div>
          {sittings.map((s) => (
            <div
              key={s.startTime}
              className="flex flex-col gap-2"
              data-testid="invigilation-sitting"
            >
              <div className="flex flex-col gap-0.5">
                <h3 className="font-semibold">
                  {t('startsAt', { time: formatWallClock(s.startTime, locale) })}
                </h3>
                <p className="text-muted-foreground text-sm print:text-black">
                  {s.papers.map((p) => `${name(p.classLevel)}: ${name(p.subject)}`).join(' · ')}
                </p>
              </div>
              <ul className="divide-y border-y">
                {s.rooms.map((room) => (
                  <RoomRow
                    key={room.room.id}
                    examId={examId}
                    sitting={s}
                    room={room}
                    teachers={data.teachers}
                    editable={editable}
                  />
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function RoomRow({
  examId,
  sitting,
  room,
  teachers,
  editable,
}: {
  examId: string;
  sitting: InvigilationSittingView;
  room: InvigilationRoomView;
  teachers: InvigilationTeacher[];
  editable: boolean;
}) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const write = useRosterWrite(examId);
  // Who is on duty anywhere at this sitting: picking them swaps rather than double-books.
  const onDuty = new Map<string, InvigilationDutyView>(
    sitting.rooms.flatMap((r) => r.duties.map((d) => [d.teacher.id, d] as const)),
  );
  const hasChief = room.duties.some((d) => d.role === 'CHIEF');
  return (
    <li className="flex flex-col gap-2 py-2.5 sm:flex-row sm:gap-4" data-testid="invigilation-room">
      <div className="flex shrink-0 flex-col sm:w-44">
        <span className="font-semibold">{room.room.name}</span>
        <span className="text-muted-foreground text-xs print:text-black">
          {t('candidates', { count: formatCount(room.candidates, locale) })}
        </span>
      </div>
      <ul className="flex min-w-0 flex-1 flex-col gap-2">
        {room.duties.length === 0 && (
          <li>
            <Pill tone="warning">{t('nobody')}</Pill>
          </li>
        )}
        {room.duties.map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center gap-2"
            data-testid="invigilation-duty"
          >
            <span className="font-medium">{personName(d.teacher, locale)}</span>
            <Pill tone={d.role === 'CHIEF' ? 'info' : 'neutral'}>{t(`role.${d.role}`)}</Pill>
            {d.byHand && <Pill className="print:hidden">{t('byHand')}</Pill>}
            {d.away && (
              <Pill tone="warning" className="print:hidden">
                {t('away')}
              </Pill>
            )}
            {d.ownSubject && (
              <Pill tone="warning" className="print:hidden">
                {t('ownSubject')}
              </Pill>
            )}
            {editable && (
              <span className="flex flex-wrap items-center gap-1 print:hidden">
                <TeacherSelect
                  label={t('changeLabel', { name: personName(d.teacher, locale) })}
                  placeholder={t('change')}
                  teachers={teachers.filter((x) => x.id !== d.teacher.id)}
                  onDuty={onDuty}
                  disabled={write.isPending}
                  onPick={(teacherId) => {
                    const other = onDuty.get(teacherId);
                    write.mutate(
                      other
                        ? { path: '/swap', method: 'POST', json: { a: d.id, b: other.id } }
                        : { path: `/duties/${d.id}`, method: 'PATCH', json: { teacherId } },
                    );
                  }}
                />
                {d.role === 'ASSISTANT' && !hasChief && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11"
                    disabled={write.isPending}
                    onClick={() =>
                      write.mutate({
                        path: `/duties/${d.id}`,
                        method: 'PATCH',
                        json: { role: 'CHIEF' },
                      })
                    }
                  >
                    {t('makeChief')}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-h-11"
                  disabled={write.isPending}
                  onClick={() => write.mutate({ path: `/duties/${d.id}`, method: 'DELETE' })}
                  data-testid="invigilation-remove"
                >
                  {t('remove')}
                </Button>
              </span>
            )}
          </li>
        ))}
        {editable && room.duties.length < MAX_INVIGILATORS_PER_ROOM && (
          <li className="print:hidden">
            <TeacherSelect
              label={t('addLabel', { room: room.room.name })}
              placeholder={t('add')}
              teachers={teachers.filter((x) => !onDuty.has(x.id))}
              onDuty={onDuty}
              disabled={write.isPending}
              onPick={(teacherId) =>
                write.mutate({
                  path: '/duties',
                  method: 'POST',
                  json: {
                    date: sitting.date,
                    startTime: sitting.startTime,
                    roomId: room.room.id,
                    teacherId,
                    role: hasChief ? 'ASSISTANT' : 'CHIEF',
                  },
                })
              }
              testId="invigilation-add"
            />
          </li>
        )}
      </ul>
    </li>
  );
}

/** A teacher picker that acts on choosing (no separate save); each option shows their load. */
function TeacherSelect({
  label,
  placeholder,
  teachers,
  onDuty,
  disabled,
  onPick,
  testId,
}: {
  label: string;
  placeholder: string;
  teachers: InvigilationTeacher[];
  onDuty: Map<string, InvigilationDutyView>;
  disabled: boolean;
  onPick: (teacherId: string) => void;
  testId?: string;
}) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  return (
    <select
      aria-label={label}
      value=""
      disabled={disabled}
      onChange={(e) => e.target.value && onPick(e.target.value)}
      className={cn(
        'border-input bg-card h-(--control-h) max-w-full min-w-0 rounded-md border ps-2.5 pe-2 text-sm outline-none',
        'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3 disabled:opacity-60',
      )}
      data-testid={testId}
    >
      <option value="">{placeholder}</option>
      {teachers.map((x) => (
        <option key={x.id} value={x.id}>
          {onDuty.has(x.id)
            ? t('busyNow', { name: personName(x, locale) })
            : `${personName(x, locale)} · ${t('dutyCount', { count: formatCount(x.duties, locale) })}`}
        </option>
      ))}
    </select>
  );
}

/** One slip per teacher with a duty: their dates, times, rooms and roles. */
function Slips({ data }: { data: InvigilationRoster }) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const heading = useHeading(data);
  const byTeacher = new Map<
    string,
    { teacher: PersonRef; rows: { date: string; startTime: string; room: string; role: string }[] }
  >();
  for (const s of data.sittings) {
    for (const r of s.rooms) {
      for (const d of r.duties) {
        const slip = byTeacher.get(d.teacher.id) ?? { teacher: d.teacher, rows: [] };
        slip.rows.push({
          date: s.date,
          startTime: s.startTime,
          room: r.room.name,
          role: t(`role.${d.role}`),
        });
        byTeacher.set(d.teacher.id, slip);
      }
    }
  }
  const slips = [...byTeacher.values()].sort((a, b) =>
    personName(a.teacher, locale).localeCompare(personName(b.teacher, locale)),
  );
  return (
    <div
      className="invigilation-print print-area grid gap-4 sm:grid-cols-2 print:grid-cols-2"
      data-testid="invigilation-slips"
    >
      {slips.length === 0 && <p className="text-muted-foreground">{t('slipEmpty')}</p>}
      {slips.map((slip) => (
        <article
          key={slip.teacher.id}
          className="invigilation-slip bg-card rounded-card flex flex-col gap-2 border p-(--panel-p) print:rounded-none print:border-black"
          data-testid="invigilation-slip"
        >
          <div className="flex flex-col gap-0.5">
            <span className="text-muted-foreground text-xs print:text-black">{heading}</span>
            <h2 className="font-semibold">
              {t('slipTitle')}: {personName(slip.teacher, locale)}
            </h2>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-foreground border-b text-xs print:text-black">
                <th className="py-1 text-start font-medium">{t('date')}</th>
                <th className="py-1 text-start font-medium">{t('time')}</th>
                <th className="py-1 text-start font-medium">{t('room')}</th>
                <th className="py-1 text-start font-medium" aria-hidden />
              </tr>
            </thead>
            <tbody>
              {slip.rows.map((row) => (
                <tr key={`${row.date}-${row.startTime}`} className="border-b last:border-0">
                  <td className="py-1">{formatDate(row.date, locale)}</td>
                  <td className="font-numeric py-1">{formatWallClock(row.startTime, locale)}</td>
                  <td className="py-1">{row.room}</td>
                  <td className="py-1">{row.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-6 self-end border-t border-current px-4 pt-1 text-xs">
            {t('signature')}
          </p>
        </article>
      ))}
    </div>
  );
}

/** Duties set by hand whose sitting or room is gone: remove them (never printed). */
function StaleList({
  data,
  examId,
  editable,
}: {
  data: InvigilationRoster;
  examId: string;
  editable: boolean;
}) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const write = useRosterWrite(examId);
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p) print:hidden"
      aria-labelledby="invigilation-stale-title"
      data-testid="invigilation-stale"
    >
      <div className="flex flex-col gap-1">
        <h2 id="invigilation-stale-title" className="text-base font-semibold">
          {t('stale')}
        </h2>
        <p className="text-muted-foreground text-sm">{t('staleHint')}</p>
      </div>
      <ul className="divide-y">
        {data.stale.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <span className="font-medium">{personName(d.teacher, locale)}</span>
            <span className="text-muted-foreground text-sm">
              {formatDate(d.date, locale)} · {formatWallClock(d.startTime, locale)} · {d.room.name}
            </span>
            {editable && (
              <Button
                variant="ghost"
                size="sm"
                className="min-h-11"
                disabled={write.isPending}
                onClick={() => write.mutate({ path: `/duties/${d.id}`, method: 'DELETE' })}
              >
                {t('remove')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Duties per teacher, fewest first: how even the roster is. */
function Load({ teachers }: { teachers: InvigilationTeacher[] }) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const shown = teachers
    .filter((x) => x.role === 'TEACHER' || x.duties > 0)
    .sort((a, b) => a.duties - b.duties);
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p) print:hidden"
      aria-labelledby="invigilation-load-title"
      data-testid="invigilation-load"
    >
      <h2 id="invigilation-load-title" className="text-base font-semibold">
        {t('load')}
      </h2>
      <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((x) => (
          <li key={x.id} className="flex items-baseline justify-between gap-2">
            <span className="truncate">{personName(x, locale)}</span>
            <span className="font-numeric text-muted-foreground shrink-0">
              {t('dutyCount', { count: formatCount(x.duties, locale) })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Generate (or again, IV-3): invigilators per room, IV-1's default unless changed here. */
function GenerateDialog({
  data,
  examId,
  onClose,
}: {
  data: InvigilationRoster;
  examId: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.invigilation');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const invalidate = useInvalidateExams();
  const explain = useExplain();
  const rooms = new Map<string, { id: string; name: string; capacity: number }>();
  for (const s of data.sittings) for (const r of s.rooms) rooms.set(r.room.id, r.room);
  const hasDuties = data.sittings.some((s) => s.rooms.some((r) => r.duties.length > 0));
  // Again: each room starts at the most it has now in a sitting, so a number set before stays.
  const current = new Map<string, number>();
  for (const s of data.sittings) {
    for (const r of s.rooms)
      current.set(r.room.id, Math.max(current.get(r.room.id) ?? 0, r.duties.length));
  }
  const [counts, setCounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      [...rooms.values()].map((r) => [
        r.id,
        formatCount(hasDuties ? (current.get(r.id) ?? 0) : defaultInvigilators(r.capacity), locale),
      ]),
    ),
  );
  const parsed = (id: string) => Number.parseInt(toAsciiDigits(counts[id] ?? ''), 10);
  const valid = [...rooms.keys()].every((id) => {
    const n = parsed(id);
    return Number.isInteger(n) && n >= 0 && n <= MAX_INVIGILATORS_PER_ROOM;
  });
  const generate = useMutation({
    mutationFn: () =>
      client.api<InvigilationRoster>(`/exams/${examId}/invigilation/generate`, {
        method: 'POST',
        json: {
          perRoom: [...rooms.values()]
            .filter((r) => parsed(r.id) !== defaultInvigilators(r.capacity))
            .map((r) => ({ roomId: r.id, count: parsed(r.id) })),
        },
      }),
    onSuccess: (roster) => {
      invalidate();
      const short = roster.sittings
        .flatMap((s) => s.rooms)
        .reduce((n, r) => {
          const want = rooms.has(r.room.id) ? parsed(r.room.id) : r.suggested;
          return n + Math.max(0, want - r.duties.length);
        }, 0);
      if (short > 0) toast.warning(t('short', { count: formatCount(short, locale) }));
      else toast.success(t('generated'));
      onClose();
    },
    onError: (e) => toast.error(explain(e)),
  });
  return (
    <ExamDialog
      onClose={onClose}
      title={t('generateTitle')}
      description={t('generateHint')}
      submitLabel={hasDuties ? t('regenerate') : t('generate')}
      pending={generate.isPending || !valid}
      onSubmit={() => generate.mutate()}
      testId="invigilation-generate-dialog"
    >
      {hasDuties && (
        <Alert>
          <AlertDescription>{t('regenerateWarn')}</AlertDescription>
        </Alert>
      )}
      <ul className="flex flex-col gap-1">
        {[...rooms.values()].map((r) => (
          <li key={r.id}>
            <label className="flex min-h-(--control-h) items-center gap-3">
              <span className="flex-1">
                {t('roomCount', { room: r.name, seats: formatCount(r.capacity, locale) })}
              </span>
              <Input
                inputMode="numeric"
                className="w-20 text-center"
                value={counts[r.id] ?? ''}
                aria-invalid={
                  !Number.isInteger(parsed(r.id)) || parsed(r.id) > MAX_INVIGILATORS_PER_ROOM
                }
                onChange={(e) => setCounts({ ...counts, [r.id]: e.target.value })}
              />
            </label>
          </li>
        ))}
      </ul>
    </ExamDialog>
  );
}
