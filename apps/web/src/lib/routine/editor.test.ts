import type { RoutineBusyView, RoutineCellInput, RoutineSectionRef } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  applyCell,
  applyEveryDay,
  busyWith,
  changedSlots,
  clearCell,
  draftCells,
  draftConflicts,
  draftFrom,
  isEmptyValue,
} from './editor';

const saved: RoutineCellInput[] = [
  { weekday: 6, periodId: 'p1', subjectId: 'ban', teacherId: 't1', roomId: 'r1', note: null },
  { weekday: 7, periodId: 'p1', subjectId: 'math', teacherId: 't2', roomId: null, note: null },
];

const other: RoutineSectionRef = {
  id: 's2',
  name: 'খ',
  shiftId: null,
  isActive: true,
  sortOrder: 1,
  classLevel: { id: 'c6', nameBn: '৬ষ্ঠ শ্রেণি', nameEn: 'Class 6', nameAr: null, sortOrder: 6 },
};
const busy: RoutineBusyView[] = [
  { weekday: 1, periodId: 'p1', teacherId: 't1', roomId: 'r2', sectionId: 's2', section: other },
  // The section's own cells never clash with themselves.
  { weekday: 6, periodId: 'p1', teacherId: 't1', roomId: 'r1', sectionId: 's1', section: other },
];

const value = (over: Partial<RoutineCellInput> = {}) => ({
  subjectId: 'ban',
  teacherId: null,
  roomId: null,
  note: null,
  ...over,
});

describe('the editor draft', () => {
  it('sets, replaces and clears a cell; an empty one is cleared', () => {
    let d = draftFrom(saved);
    d = applyCell(d, 1, 'p2', value({ teacherId: 't3', note: '  ল্যাব ' }));
    expect(d.get('1:p2')).toEqual({
      weekday: 1,
      periodId: 'p2',
      subjectId: 'ban',
      teacherId: 't3',
      roomId: null,
      note: 'ল্যাব',
    });
    d = applyCell(d, 1, 'p2', value({ subjectId: null, note: '   ' }));
    expect(d.has('1:p2')).toBe(false);
    d = clearCell(d, 6, 'p1');
    expect(draftCells(d)).toEqual([saved[1]]);
    expect(isEmptyValue(value({ subjectId: null, note: 'খেলাধুলা' }))).toBe(false);
  });

  it('every day at this period', () => {
    const d = applyEveryDay(draftFrom([]), [6, 7, 1], 'p3', value({ teacherId: 't1' }));
    expect(draftCells(d).map((c) => [c.weekday, c.periodId, c.teacherId])).toEqual([
      [6, 'p3', 't1'],
      [7, 'p3', 't1'],
      [1, 'p3', 't1'],
    ]);
  });

  it('counts what changed since the save: added, changed and cleared', () => {
    let d = draftFrom(saved);
    expect(changedSlots(saved, d).size).toBe(0);
    d = applyCell(d, 6, 'p1', value({ teacherId: 't9', roomId: 'r1' }));
    d = clearCell(d, 7, 'p1');
    d = applyCell(d, 2, 'p2', value());
    expect([...changedSlots(saved, d)].sort()).toEqual(['2:p2', '6:p1', '7:p1']);
    // Back as saved: nothing changed.
    d = applyCell(d, 6, 'p1', value({ teacherId: 't1', roomId: 'r1' }));
    expect(changedSlots(saved, d).has('6:p1')).toBe(false);
  });

  it('finds clashes with the other sections, never with its own cells', () => {
    let d = draftFrom(saved);
    expect(draftConflicts(d, busy, 's1')).toEqual([]);
    d = applyCell(d, 1, 'p1', value({ teacherId: 't1', roomId: 'r2' }));
    expect(draftConflicts(d, busy, 's1').map((c) => c.kind)).toEqual(['TEACHER', 'ROOM']);
    expect(busyWith(busy, 1, 'p1', { teacherId: 't1', roomId: null })).toMatchObject({
      teacher: { sectionId: 's2' },
      room: null,
    });
    expect(busyWith(busy, 1, 'p1', { teacherId: 't5', roomId: 'r2' }).room?.sectionId).toBe('s2');
  });
});
