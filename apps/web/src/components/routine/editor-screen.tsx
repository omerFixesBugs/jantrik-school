'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  isoWeekday,
  routineSlotKey,
  type RoutineConflictView,
  type RoutineEditor,
  type RoutineSaveResponse,
  type RoutineSectionRef,
} from '@jantrik/shared';
import { AlertTriangleIcon, ChevronLeftIcon, CircleAlertIcon, Undo2Icon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ActionBar } from '@/components/form-layout';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';
import { useMediaQuery } from '@/lib/media';
import { displayName } from '@/lib/names';
import {
  applyCell,
  applyEveryDay,
  busyWith,
  changedSlots,
  clearCell,
  draftCells,
  draftConflicts,
  draftFrom,
  type CellValue,
  type RoutineDraft,
} from '@/lib/routine/editor';
import { routineColumns, type RoutineColumn } from '@/lib/routine/week';
import { cn } from '@/lib/utils';
import { invalidateRoutine, useRoutineEditor, useRoutineVersions } from './queries';
import { PickSelect, SELECT_CLASS as SELECT } from './pick-select';
import {
  RoutineLoadError,
  VersionStatePill,
  personName,
  useDayNames,
  usePeriodWords,
  useRoutineWords,
  useSectionText,
  useValidity,
} from './text';
import { DayTabs } from './week-view';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The codes a save answers with for one cell (422 with `cell`), each with its own words. */
const CELL_CODES = [
  'UNKNOWN_PERIOD',
  'PERIOD_IS_BREAK',
  'OTHER_SHIFT',
  'OFF_DAY',
  'UNKNOWN_SUBJECT',
  'SUBJECT_INACTIVE',
  'NOT_STAFF',
  'UNKNOWN_ROOM',
  'ROOM_INACTIVE',
] as const;

type ServerProblem =
  | { kind: 'changed' }
  | { kind: 'conflicts'; conflicts: RoutineConflictView[] }
  | { kind: 'cell'; code: string; weekday: number; periodId: string }
  | { kind: 'text'; text: string };

/**
 * `/routine/edit?version&section` (OWNER/ADMIN): a section's week as a grid of days and periods.
 * A cell takes a subject, a teacher (any staff; a warning when not the subject's own) and a room;
 * clashes with the other sections show at once, in words, and the whole week is saved together
 * (RT-14). The database refuses a clash a second writer would make (RT-8); the screen says which.
 */
export function RoutineEditorScreen() {
  const t = useTranslations('routine.editor');
  const params = useSearchParams();
  const rawVersion = params.get('version') ?? '';
  const rawSection = params.get('section') ?? '';
  const versionId = UUID_RE.test(rawVersion) ? rawVersion : null;
  const sectionId = UUID_RE.test(rawSection) ? rawSection : null;
  const q = useRoutineEditor(versionId, sectionId);
  if (!versionId || !sectionId) {
    return (
      <Link href="/routine" className="text-link inline-flex min-h-11 items-center">
        {t('back')}
      </Link>
    );
  }
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404) {
      return (
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground">{t('notFound')}</p>
          <Link href="/routine" className="text-link inline-flex min-h-11 items-center">
            {t('back')}
          </Link>
        </div>
      );
    }
    return <RoutineLoadError onRetry={() => void q.refetch()} />;
  }
  if (q.isPending) return <Skeleton className="rounded-card h-96" />;
  return (
    <EditorBody key={`${versionId}:${sectionId}`} editor={q.data} onReload={() => q.refetch()} />
  );
}

function useCellNames(editor: RoutineEditor) {
  const locale = useLocale() as Locale;
  return useMemo(() => {
    const subjects = new Map(editor.subjects.map((s) => [s.id, s]));
    const people = new Map(
      [...editor.formerTeachers, ...editor.staff].map((p) => [p.id, personName(p, locale)]),
    );
    const rooms = new Map(editor.rooms.map((r) => [r.id, r]));
    return {
      subject: (id: string | null) => {
        const s = id ? subjects.get(id) : undefined;
        return s ? displayName(s.nameBn, s.nameEn, locale) : null;
      },
      person: (id: string | null) => (id ? (people.get(id) ?? null) : null),
      room: (id: string | null) => (id ? (rooms.get(id)?.name ?? null) : null),
    };
  }, [editor, locale]);
}

function EditorBody({
  editor,
  onReload,
}: {
  editor: RoutineEditor;
  onReload: () => Promise<unknown>;
}) {
  const t = useTranslations('routine.editor');
  const tCommon = useTranslations('routine.common');
  const router = useRouter();
  const sectionText = useSectionText();
  const validity = useValidity();
  const words = useRoutineWords();
  const { long } = useDayNames();
  const period = usePeriodWords();
  const describe = useErrorMessage();
  const locale = useLocale() as Locale;
  const names = useCellNames(editor);
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const wide = useMediaQuery('(min-width: 768px)');
  const sectionId = editor.section.id;

  const [saved, setSaved] = useState({ cells: editor.cells, revision: editor.revision });
  const [draft, setDraft] = useState<RoutineDraft>(() => draftFrom(editor.cells));
  const [open, setOpen] = useState<{ weekday: number; periodId: string } | null>(null);
  const [problem, setProblem] = useState<ServerProblem | null>(null);
  const [day, setDay] = useState<number>(() =>
    editor.days.includes(isoWeekday(editor.today)) ? isoWeekday(editor.today) : editor.days[0]!,
  );

  const columns = routineColumns(editor.periods);
  const changed = changedSlots(saved.cells, draft);
  const conflicts = draftConflicts(draft, editor.busy, sectionId);
  const conflictSlots = new Set(conflicts.map((c) => routineSlotKey(c.weekday, c.periodId)));
  const dirty = changed.size > 0;
  const editable = editor.editable;
  const years = useRoutineVersions(editor.version.academicYearId);
  const sections = years.data?.sections ?? [editor.section];

  // Leaving with unsaved changes asks first (the browser's own prompt).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: () =>
      client.api<RoutineSaveResponse>(
        `/routine/versions/${editor.version.id}/sections/${sectionId}`,
        { method: 'PUT', json: { revision: saved.revision, cells: draftCells(draft) } },
      ),
    onSuccess: (res) => {
      setSaved({ cells: res.cells, revision: res.revision });
      setDraft(draftFrom(res.cells));
      setProblem(null);
      toast.success(t('saved'));
      void invalidateRoutine(queryClient, session?.tenant?.id);
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        const body = (error.body ?? {}) as {
          conflicts?: RoutineConflictView[];
          cell?: { weekday: number; periodId: string };
        };
        if (error.status === 409 && error.code === 'ROUTINE_CHANGED') {
          setProblem({ kind: 'changed' });
          return;
        }
        if (error.status === 409 && error.code === 'ROUTINE_CONFLICT') {
          setProblem({ kind: 'conflicts', conflicts: body.conflicts ?? [] });
          // Who is busy now: the draft's clashes then show on the grid.
          void onReload();
          return;
        }
        if (error.code && body.cell && (CELL_CODES as readonly string[]).includes(error.code)) {
          setProblem({ kind: 'cell', code: error.code, ...body.cell });
          return;
        }
        if (error.code === 'READ_ONLY' || error.code === 'NOT_IN_YEAR') {
          setProblem({ kind: 'text', text: t(`errors.${error.code}`) });
          return;
        }
      }
      setProblem({ kind: 'text', text: describe(error) });
    },
  });

  const reloadFresh = async () => {
    const res = (await onReload()) as { data?: RoutineEditor } | undefined;
    const fresh = res?.data;
    if (!fresh) return;
    setSaved({ cells: fresh.cells, revision: fresh.revision });
    setDraft(draftFrom(fresh.cells));
    setProblem(null);
  };

  const pickSection = (id: string) => {
    if (id === sectionId) return;
    if (dirty && !window.confirm(t('leaveConfirm'))) return;
    router.replace(
      `/routine/edit?${new URLSearchParams({ version: editor.version.id, section: id })}`,
    );
  };

  const where = (weekday: number, periodId: string) => {
    const column = columns.find((c) => c.period.id === periodId);
    return t('at', {
      day: long(weekday),
      period: column ? period.ordinal(column.ordinal, column.period.label) : '',
    });
  };
  const clashText = (c: {
    kind: 'TEACHER' | 'ROOM';
    teacher: string | null;
    room: string | null;
    section: RoutineSectionRef;
  }) =>
    c.kind === 'TEACHER'
      ? tCommon('teacherBusy', { teacher: c.teacher ?? '', section: sectionText(c.section) })
      : tCommon('roomBusy', { room: c.room ?? '', section: sectionText(c.section) });
  const busySections = new Map(editor.busy.map((b) => [b.sectionId, b.section]));
  const backHref = `/routine?${new URLSearchParams({
    view: 'section',
    id: sectionId,
    version: editor.version.id,
  })}`;
  const opened = open ? draft.get(routineSlotKey(open.weekday, open.periodId)) : undefined;

  return (
    <div className="flex flex-col gap-4" data-testid="routine-editor">
      <Link
        href={backHref}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('backToWeek')}
      </Link>
      <div className="bg-card rounded-card flex flex-wrap items-end justify-between gap-3 border px-4 py-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-semibold" data-testid="routine-editor-section">
            {sectionText(editor.section)}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>{validity(editor.version)}</span>
            <VersionStatePill state={editor.version.state} />
          </div>
        </div>
        {sections.length > 1 && (
          <PickSelect
            id="routine-editor-section-pick"
            label={words.section()}
            value={sectionId}
            onChange={pickSection}
            options={sections.map((s) => ({ value: s.id, label: sectionText(s) }))}
            className="w-full sm:w-auto sm:min-w-64"
          />
        )}
      </div>

      {!editable && (
        <Alert data-testid="routine-editor-readonly">
          <AlertDescription>{t('readOnly')}</AlertDescription>
        </Alert>
      )}
      {editor.periods.length === 0 && (
        <Alert data-testid="routine-editor-no-bell">
          <AlertDescription>{t('noBell')}</AlertDescription>
        </Alert>
      )}

      {problem && (
        <Alert variant="destructive" data-testid="routine-save-problem" role="alert">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{t('notSaved')}</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            {problem.kind === 'changed' ? (
              <>
                <span>{t('changedElsewhere', { section: words.section({ inText: true }) })}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="min-h-11 w-fit"
                  onClick={() => void reloadFresh()}
                  data-testid="routine-reload"
                >
                  {t('reload')}
                </Button>
              </>
            ) : problem.kind === 'conflicts' ? (
              <>
                <span>{t('clashedElsewhere')}</span>
                <ul className="list-disc ps-5">
                  {problem.conflicts.map((c) => (
                    <li key={`${c.kind}:${c.weekday}:${c.periodId}`}>
                      {where(c.weekday, c.periodId)}:{' '}
                      {clashText({
                        kind: c.kind,
                        teacher: c.teacher ? personName(c.teacher, locale) : null,
                        room: c.room?.name ?? null,
                        section: c.section,
                      })}
                    </li>
                  ))}
                </ul>
              </>
            ) : problem.kind === 'cell' ? (
              <span>
                {where(problem.weekday, problem.periodId)}:{' '}
                {t(`errors.${problem.code}`, { subject: words.subject({ inText: true }) })}
              </span>
            ) : (
              <span>{problem.text}</span>
            )}
          </AlertDescription>
        </Alert>
      )}

      {conflicts.length > 0 && (
        <Alert variant="destructive" data-testid="routine-conflicts">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>{t('conflictsTitle')}</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {conflicts.map((c) => {
                const section = busySections.get(c.sectionId);
                return (
                  <li key={`${c.kind}:${c.weekday}:${c.periodId}`}>
                    <button
                      type="button"
                      className="min-h-11 text-start underline-offset-2 hover:underline"
                      onClick={() => setOpen({ weekday: c.weekday, periodId: c.periodId })}
                      data-testid="routine-conflict"
                    >
                      {where(c.weekday, c.periodId)}:{' '}
                      {section
                        ? clashText({
                            kind: c.kind,
                            teacher: c.kind === 'TEACHER' ? names.person(c.teacherId) : null,
                            room: c.kind === 'ROOM' ? names.room(c.roomId) : null,
                            section,
                          })
                        : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {editor.periods.length > 0 &&
        (wide ? (
          <EditorTable
            editor={editor}
            columns={columns}
            draft={draft}
            changed={changed}
            conflictSlots={conflictSlots}
            onOpen={(weekday, periodId) => setOpen({ weekday, periodId })}
          />
        ) : (
          <div className="flex flex-col gap-3" data-testid="routine-editor-phone">
            <DayTabs
              days={editor.days}
              value={day}
              onChange={setDay}
              today={null}
              label={tCommon('day')}
              testId="routine-editor-days"
            />
            <ol className="bg-card rounded-card flex flex-col divide-y border">
              {columns.map((column) =>
                column.ordinal === null ? (
                  <li
                    key={column.period.id}
                    className="bg-muted/50 text-muted-foreground flex items-center gap-2 px-4 py-2 text-sm"
                  >
                    <span className="font-medium">{period.ordinal(null, column.period.label)}</span>
                    <span className="font-numeric">
                      {period.time(column.period.startTime, column.period.endTime)}
                    </span>
                  </li>
                ) : (
                  <li key={column.period.id} className="flex items-stretch gap-3 px-3 py-2">
                    <div className="flex w-20 shrink-0 flex-col justify-center text-sm">
                      <span className="font-semibold">{period.ordinal(column.ordinal, null)}</span>
                      <span className="text-muted-foreground font-numeric text-xs">
                        {period.time(column.period.startTime, column.period.endTime)}
                      </span>
                    </div>
                    <CellButton
                      editor={editor}
                      weekday={day}
                      column={column}
                      draft={draft}
                      changed={changed}
                      conflictSlots={conflictSlots}
                      onOpen={(weekday, periodId) => setOpen({ weekday, periodId })}
                    />
                  </li>
                ),
              )}
            </ol>
          </div>
        ))}

      {editable && (
        <ActionBar
          note={
            conflicts.length > 0
              ? t('fixConflicts')
              : dirty
                ? t('unsaved', { count: formatCount(changed.size, locale) })
                : t('allSaved')
          }
        >
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(draftFrom(saved.cells));
                setProblem(null);
              }}
              disabled={save.isPending}
              data-testid="routine-discard"
            >
              <Undo2Icon aria-hidden />
              {t('discard')}
            </Button>
          )}
          <Button
            onClick={() => save.mutate()}
            disabled={!dirty || conflicts.length > 0 || save.isPending}
            data-testid="routine-save"
          >
            {save.isPending ? t('saving') : t('save')}
          </Button>
        </ActionBar>
      )}

      {open && (
        <CellDialog
          key={`${open.weekday}:${open.periodId}`}
          editor={editor}
          weekday={open.weekday}
          periodId={open.periodId}
          value={opened}
          where={where(open.weekday, open.periodId)}
          clashText={clashText}
          readOnly={!editable}
          onClose={() => setOpen(null)}
          onApply={(value, everyDay) => {
            setDraft((d) =>
              everyDay
                ? applyEveryDay(
                    d,
                    editor.workingDays.filter((x) => editor.days.includes(x)),
                    open.periodId,
                    value,
                  )
                : applyCell(d, open.weekday, open.periodId, value),
            );
            setOpen(null);
          }}
          onClear={() => {
            setDraft((d) => clearCell(d, open.weekday, open.periodId));
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

function EditorTable({
  editor,
  columns,
  draft,
  changed,
  conflictSlots,
  onOpen,
}: {
  editor: RoutineEditor;
  columns: RoutineColumn[];
  draft: RoutineDraft;
  changed: Set<string>;
  conflictSlots: Set<string>;
  onOpen: (weekday: number, periodId: string) => void;
}) {
  const t = useTranslations('routine.editor');
  const tCommon = useTranslations('routine.common');
  const { long } = useDayNames();
  const period = usePeriodWords();
  return (
    <div className="bg-card rounded-card overflow-x-auto border">
      <table className="w-full border-collapse text-sm" data-testid="routine-editor-table">
        <caption className="sr-only">{t('gridCaption')}</caption>
        <thead>
          <tr className="border-b">
            <th scope="col" className="w-28 px-3 py-2 text-start font-medium">
              {tCommon('day')}
            </th>
            {columns.map((c) => (
              <th
                key={c.period.id}
                scope="col"
                className={cn(
                  'px-2 py-2 text-start align-top',
                  c.ordinal === null && 'bg-muted/60 w-14 text-center',
                )}
              >
                <span className="block font-semibold">
                  {period.ordinal(c.ordinal, c.period.label)}
                </span>
                <span className="text-muted-foreground font-numeric block text-xs font-normal">
                  {period.time(c.period.startTime, c.period.endTime)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {editor.days.map((weekday) => {
            const off = !editor.workingDays.includes(weekday);
            return (
              <tr key={weekday} className="border-b last:border-b-0">
                <th scope="row" className="px-3 py-2 text-start align-top">
                  <span className="block font-semibold">{long(weekday)}</span>
                  {off && (
                    <span className="text-muted-foreground block text-xs font-normal">
                      {tCommon('offDay')}
                    </span>
                  )}
                </th>
                {columns.map((column) =>
                  column.ordinal === null ? (
                    <td key={column.period.id} className="bg-muted/60" aria-hidden />
                  ) : (
                    <td key={column.period.id} className="min-w-32 p-1 align-top">
                      <CellButton
                        editor={editor}
                        weekday={weekday}
                        column={column}
                        draft={draft}
                        changed={changed}
                        conflictSlots={conflictSlots}
                        onOpen={onOpen}
                      />
                    </td>
                  ),
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** One cell of the grid: what it holds, marked when changed or clashing; opens the dialog. */
function CellButton({
  editor,
  weekday,
  column,
  draft,
  changed,
  conflictSlots,
  onOpen,
}: {
  editor: RoutineEditor;
  weekday: number;
  column: RoutineColumn;
  draft: RoutineDraft;
  changed: Set<string>;
  conflictSlots: Set<string>;
  onOpen: (weekday: number, periodId: string) => void;
}) {
  const t = useTranslations('routine.editor');
  const tCommon = useTranslations('routine.common');
  const { long } = useDayNames();
  const period = usePeriodWords();
  const names = useCellNames(editor);
  const key = routineSlotKey(weekday, column.period.id);
  const cell = draft.get(key);
  const off = !editor.workingDays.includes(weekday);
  // A new cell on a weekly off day is refused (RT-4); one already there can be changed or cleared.
  const locked = (off && !cell) || (!editor.editable && !cell);
  const clash = conflictSlots.has(key);
  const lines = cell
    ? [
        names.subject(cell.subjectId) ?? cell.note,
        names.person(cell.teacherId),
        names.room(cell.roomId),
      ]
    : [];
  const label = [
    long(weekday),
    period.ordinal(column.ordinal, null),
    cell ? lines.filter(Boolean).join(', ') : tCommon('free'),
    clash ? t('clashMark') : null,
    changed.has(key) ? t('changedMark') : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <button
      type="button"
      disabled={locked}
      onClick={() => onOpen(weekday, column.period.id)}
      aria-label={label}
      data-testid={`routine-cell-${weekday}-${column.ordinal}`}
      data-changed={changed.has(key) || undefined}
      data-clash={clash || undefined}
      className={cn(
        'focus-visible:ring-ring relative flex min-h-16 w-full min-w-0 flex-1 flex-col items-start justify-center gap-0.5 rounded-md border px-2.5 py-1.5 text-start text-sm transition-colors outline-none focus-visible:ring-2',
        cell ? 'bg-card hover:bg-muted/60' : 'border-dashed hover:bg-muted/40',
        changed.has(key) && 'border-primary bg-primary-soft/40',
        clash && 'border-destructive bg-destructive/5 border-2',
        locked && 'bg-muted/40 cursor-not-allowed opacity-60',
      )}
    >
      {cell ? (
        <>
          <span className="line-clamp-2 font-medium">
            {names.subject(cell.subjectId) ?? cell.note}
          </span>
          {cell.teacherId && (
            <span className="text-muted-foreground line-clamp-1 text-xs">
              {names.person(cell.teacherId)}
            </span>
          )}
          {cell.roomId && (
            <span className="text-muted-foreground line-clamp-1 text-xs">
              {names.room(cell.roomId)}
            </span>
          )}
        </>
      ) : (
        <span className="text-muted-foreground text-xs">{locked ? '' : t('addCell')}</span>
      )}
      {clash && (
        <AlertTriangleIcon
          aria-hidden
          className="text-destructive absolute end-1.5 top-1.5 size-4"
        />
      )}
    </button>
  );
}

/** A cell's subject, teacher, room and note, with the clash and the teacher warning as you pick. */
function CellDialog({
  editor,
  weekday,
  periodId,
  value,
  where,
  clashText,
  readOnly,
  onClose,
  onApply,
  onClear,
}: {
  editor: RoutineEditor;
  weekday: number;
  periodId: string;
  value: CellValue | undefined;
  where: string;
  clashText: (c: {
    kind: 'TEACHER' | 'ROOM';
    teacher: string | null;
    room: string | null;
    section: RoutineSectionRef;
  }) => string;
  readOnly: boolean;
  onClose: () => void;
  onApply: (value: CellValue, everyDay: boolean) => void;
  onClear: () => void;
}) {
  const t = useTranslations('routine.editor');
  const tCommon = useTranslations('routine.common');
  const locale = useLocale() as Locale;
  const words = useRoutineWords();
  const names = useCellNames(editor);
  const [subjectId, setSubjectId] = useState(value?.subjectId ?? '');
  const [teacherId, setTeacherId] = useState(value?.teacherId ?? '');
  const [roomId, setRoomId] = useState(value?.roomId ?? '');
  const [note, setNote] = useState(value?.note ?? '');
  const [everyDay, setEveryDay] = useState(false);

  const subject = editor.subjects.find((s) => s.id === subjectId);
  const busy = editor.busy.filter((b) => b.sectionId !== editor.section.id);
  const days = everyDay ? editor.workingDays.filter((d) => editor.days.includes(d)) : [weekday];
  const { long } = useDayNames();
  const clashes = days.flatMap((d) => {
    const found = busyWith(busy, d, periodId, {
      teacherId: teacherId || null,
      roomId: roomId || null,
    });
    return [
      found.teacher && {
        day: d,
        text: clashText({
          kind: 'TEACHER',
          teacher: names.person(teacherId || null),
          room: null,
          section: found.teacher.section,
        }),
      },
      found.room && {
        day: d,
        text: clashText({
          kind: 'ROOM',
          teacher: null,
          room: names.room(roomId || null),
          section: found.room.section,
        }),
      },
    ].filter((x): x is { day: number; text: string } => !!x);
  });
  const notTheirs =
    !!subject &&
    !!teacherId &&
    subject.teacherIds.length > 0 &&
    !subject.teacherIds.includes(teacherId);
  const subjectWord = words.subject({ inText: true });

  const theirs = subject ? editor.staff.filter((p) => subject.teacherIds.includes(p.id)) : [];
  const others = editor.staff.filter((p) => !theirs.includes(p));
  const former = editor.formerTeachers.find((p) => p.id === teacherId);
  const activeSubjects = editor.subjects.filter((s) => s.isActive || s.id === value?.subjectId);
  const rooms = editor.rooms.filter((r) => r.isActive || r.id === value?.roomId);
  const empty = !subjectId && !note.trim();

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="routine-cell-dialog">
        <DialogHeader>
          <DialogTitle>{where}</DialogTitle>
          <DialogDescription>{t('cellHint', { subject: subjectWord })}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="routine-cell-subject">{words.subject()}</Label>
            <select
              id="routine-cell-subject"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
              disabled={readOnly}
              className={SELECT}
              data-testid="routine-cell-subject"
            >
              <option value="">{t('noSubject')}</option>
              {activeSubjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {displayName(s.nameBn, s.nameEn, locale)}
                  {s.isActive ? '' : ` (${tCommon('inactive')})`}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="routine-cell-teacher">{tCommon('teacher')}</Label>
            <select
              id="routine-cell-teacher"
              value={teacherId}
              onChange={(e) => setTeacherId(e.target.value)}
              disabled={readOnly}
              className={SELECT}
              data-testid="routine-cell-teacher"
            >
              <option value="">{t('noTeacher')}</option>
              {former && (
                <option value={former.id}>
                  {personName(former, locale)} ({tCommon('former')})
                </option>
              )}
              {theirs.length > 0 && (
                <optgroup label={t('subjectTeachers', { subject: subjectWord })}>
                  {theirs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {personName(p, locale)}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label={theirs.length > 0 ? t('otherStaff') : t('allStaff')}>
                {others.map((p) => (
                  <option key={p.id} value={p.id}>
                    {personName(p, locale)}
                  </option>
                ))}
              </optgroup>
            </select>
            {notTheirs && (
              <p className="text-warning text-sm" data-testid="routine-cell-not-theirs">
                {t('notSubjectTeacher', {
                  teacher: names.person(teacherId) ?? '',
                  subject: subjectWord,
                })}
              </p>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="routine-cell-room">{tCommon('room')}</Label>
              <select
                id="routine-cell-room"
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
                disabled={readOnly}
                className={SELECT}
                data-testid="routine-cell-room"
              >
                <option value="">{t('noRoom')}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.isActive ? '' : ` (${tCommon('inactive')})`}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="routine-cell-note">{tCommon('note')}</Label>
              <Input
                id="routine-cell-note"
                value={note}
                maxLength={60}
                onChange={(e) => setNote(e.target.value)}
                disabled={readOnly}
                placeholder={t('notePlaceholder')}
                data-testid="routine-cell-note"
              />
            </div>
          </div>
          {!readOnly && editor.workingDays.length > 1 && (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                className="accent-primary size-5"
                checked={everyDay}
                onChange={(e) => setEveryDay(e.target.checked)}
                data-testid="routine-cell-every-day"
              />
              {t('everyDay')}
            </label>
          )}
          {clashes.length > 0 && (
            <div
              className="border-destructive/40 bg-destructive/5 text-destructive flex flex-col gap-1 rounded-md border px-3 py-2 text-sm"
              role="status"
              data-testid="routine-cell-clash"
            >
              {clashes.map((c, i) => (
                <p key={i} className="flex gap-2">
                  <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {everyDay ? `${long(c.day)}: ` : ''}
                    {c.text}
                  </span>
                </p>
              ))}
              <p className="text-muted-foreground">{t('clashHint')}</p>
            </div>
          )}
        </div>
        <DialogFooter>
          {!readOnly && value && (
            <Button
              variant="ghost"
              className="sm:me-auto"
              onClick={onClear}
              data-testid="routine-cell-clear"
            >
              {t('clearCell')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          {!readOnly && (
            <Button
              onClick={() =>
                onApply(
                  {
                    subjectId: subjectId || null,
                    teacherId: teacherId || null,
                    roomId: roomId || null,
                    note: note.trim() || null,
                  },
                  everyDay,
                )
              }
              disabled={empty && !value}
              data-testid="routine-cell-apply"
            >
              {t('apply')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
