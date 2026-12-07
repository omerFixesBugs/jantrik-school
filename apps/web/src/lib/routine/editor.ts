import {
  routineCellChanges,
  routineConflicts,
  routineSlotKey,
  type RoutineBusyView,
  type RoutineCellInput,
  type RoutineConflict,
} from '@jantrik/shared';

// The routine editor's draft (build program item 9, RT-14): a section's week as edited, by day
// and period, before the whole week is saved. Pure, so the screen and its tests share it.

export type RoutineDraft = ReadonlyMap<string, RoutineCellInput>;

/** What a cell holds, without its place. */
export type CellValue = Pick<RoutineCellInput, 'subjectId' | 'teacherId' | 'roomId' | 'note'>;

export function draftFrom(cells: readonly RoutineCellInput[]): RoutineDraft {
  return new Map(cells.map((c) => [routineSlotKey(c.weekday, c.periodId), { ...c }]));
}

const tidy = (v: CellValue): CellValue => ({
  subjectId: v.subjectId || null,
  teacherId: v.teacherId || null,
  roomId: v.roomId || null,
  note: v.note?.trim() ? v.note.trim() : null,
});

/** A cell that says nothing (no subject, no note) is cleared. */
export const isEmptyValue = (v: CellValue): boolean => {
  const t = tidy(v);
  return t.subjectId === null && t.note === null;
};

/** Set one cell (an empty value clears it). */
export function applyCell(
  draft: RoutineDraft,
  weekday: number,
  periodId: string,
  value: CellValue,
): RoutineDraft {
  const next = new Map(draft);
  const key = routineSlotKey(weekday, periodId);
  if (isEmptyValue(value)) next.delete(key);
  else next.set(key, { weekday, periodId, ...tidy(value) });
  return next;
}

/** The same value on every day at this period ("every day at this period"). */
export function applyEveryDay(
  draft: RoutineDraft,
  days: readonly number[],
  periodId: string,
  value: CellValue,
): RoutineDraft {
  return days.reduce((d, weekday) => applyCell(d, weekday, periodId, value), draft);
}

export const clearCell = (draft: RoutineDraft, weekday: number, periodId: string): RoutineDraft =>
  applyCell(draft, weekday, periodId, {
    subjectId: null,
    teacherId: null,
    roomId: null,
    note: null,
  });

export const draftCells = (draft: RoutineDraft): RoutineCellInput[] => [...draft.values()];

/** The slots changed since the last save (added, changed or cleared). */
export function changedSlots(saved: readonly RoutineCellInput[], draft: RoutineDraft): Set<string> {
  const { added, changed, removed } = routineCellChanges(saved, draftCells(draft));
  return new Set(
    [...added, ...changed.map((c) => c.after), ...removed].map((c) =>
      routineSlotKey(c.weekday, c.periodId),
    ),
  );
}

/** The draft's clashes with the other sections (the server checks the same before saving). */
export const draftConflicts = (
  draft: RoutineDraft,
  busy: readonly RoutineBusyView[],
  sectionId: string,
): RoutineConflict[] => routineConflicts(draftCells(draft), busy, sectionId);

/** The other section busy at a slot with this teacher or room, if any (the dialog's live check). */
export function busyWith(
  busy: readonly RoutineBusyView[],
  weekday: number,
  periodId: string,
  value: Pick<CellValue, 'teacherId' | 'roomId'>,
): { teacher: RoutineBusyView | null; room: RoutineBusyView | null } {
  const here = busy.filter((b) => b.weekday === weekday && b.periodId === periodId);
  return {
    teacher: value.teacherId ? (here.find((b) => b.teacherId === value.teacherId) ?? null) : null,
    room: value.roomId ? (here.find((b) => b.roomId === value.roomId) ?? null) : null,
  };
}
