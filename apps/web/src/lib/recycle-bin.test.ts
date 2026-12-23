import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  binCanRestore,
  binKinds,
  binName,
  binRestoreState,
  binSeesAll,
  RESTORED_QUERY_ROOTS,
  restoredHref,
  sectionFullOf,
} from './recycle-bin';

const ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const OTHER = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c';
const THIRD = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d';
const name = { nameBn: 'গণিত', nameEn: 'Mathematics' };

describe('the recycle bin: where restored work is', () => {
  it('a question: its subject’s bank; a paper: its builder; a routine: the setup; a student: the profile', () => {
    expect(
      restoredHref({
        entityId: ID,
        summary: {
          kind: 'QUESTION',
          subjectId: OTHER,
          subject: name,
          classLevel: name,
          chapter: null,
          questionKind: 'MCQ',
          marks: 1,
          picture: false,
        },
      }),
    ).toBe(`/exams/questions?subject=${OTHER}`);
    expect(
      restoredHref({
        entityId: ID,
        summary: {
          kind: 'QUESTION_PAPER',
          examId: OTHER,
          examSubjectId: THIRD,
          exam: name,
          subject: name,
          classLevel: name,
          mcq: 0,
          cq: 0,
        },
      }),
    ).toBe(`/exams/${OTHER}/papers/${ID}?subject=${THIRD}`);
    expect(
      restoredHref({
        entityId: ID,
        summary: {
          kind: 'ROUTINE_VERSION',
          academicYearId: OTHER,
          year: '2026',
          validFrom: '2026-08-01',
          note: null,
          periods: 0,
          cells: 0,
        },
      }),
    ).toBe('/routine/setup');
    expect(
      restoredHref({
        entityId: ID,
        summary: {
          kind: 'STUDENT',
          studentCode: 'SHS-2026-0001',
          name: name,
          statusBefore: 'ACTIVE',
          year: '2026',
          classLevel: name,
          section: 'ক',
          roll: 12,
        },
      }),
    ).toBe(`/students/${ID}`);
    // The profile and the lists are read again after a student comes back.
    expect(RESTORED_QUERY_ROOTS.STUDENT).toEqual(['student', 'students']);
  });

  it('never builds a link from something that is not an id', () => {
    expect(() =>
      restoredHref({
        entityId: '../../platform',
        summary: {
          kind: 'QUESTION_PAPER',
          examId: OTHER,
          examSubjectId: THIRD,
          exam: name,
          subject: name,
          classLevel: name,
          mcq: 0,
          cq: 0,
        },
      }),
    ).toThrow();
  });

  it('a kept name in the reader’s language, or the other one', () => {
    expect(binName(name, 'bn')).toBe('গণিত');
    expect(binName(name, 'en')).toBe('Mathematics');
    expect(binName({ nameBn: '', nameEn: 'Maths' }, 'bn')).toBe('Maths');
  });

  it('the whole bin for an owner or admin; a teacher filters and restores only their kinds', () => {
    expect(binSeesAll(['ADMIN'])).toBe(true);
    expect(binSeesAll(['TEACHER', 'OWNER'])).toBe(true);
    expect(binSeesAll(['TEACHER'])).toBe(false);
    expect(binKinds(['OWNER'])).toEqual([
      'QUESTION',
      'QUESTION_PAPER',
      'ROUTINE_VERSION',
      'STUDENT',
    ]);
    expect(binKinds(['TEACHER'])).toEqual(['QUESTION', 'QUESTION_PAPER']);
    expect(binCanRestore('STUDENT', ['ADMIN'])).toBe(true);
    expect(binCanRestore('STUDENT', ['TEACHER'])).toBe(false);
    expect(binCanRestore('ROUTINE_VERSION', ['TEACHER'])).toBe(false);
    expect(binCanRestore('QUESTION_PAPER', ['TEACHER'])).toBe(true);
  });

  // Review round 3 of #168: no Restore button the API would refuse with RESTORE_TOO_LATE.
  it('a row offers Restore only to who may, on or before its last day (the institute’s today)', () => {
    const item = { kind: 'QUESTION' as const, restoredAt: null, lastDay: '2026-07-17' };
    expect(binRestoreState(item, ['TEACHER'], '2026-07-17')).toBe('restore');
    expect(binRestoreState(item, ['ADMIN'], '2026-07-18')).toBe('tooLate');
    expect(binRestoreState({ ...item, kind: 'STUDENT' }, ['TEACHER'], '2026-07-01')).toBe(
      'adminOnly',
    );
    expect(binRestoreState({ ...item, kind: 'STUDENT' }, ['OWNER'], '2026-07-01')).toBe('restore');
    expect(
      binRestoreState({ ...item, restoredAt: '2026-07-01T04:00:00.000Z' }, ['ADMIN'], '2026-08-30'),
    ).toBe('restored');
  });
});

// The owner's decision of 22 Dec 2026 (7a): a student's restore into a full section is refused
// with its numbers, and the screen asks "Restore anyway".
describe('the recycle bin: a full section on a student’s restore', () => {
  const full = { sectionId: ID, sectionName: 'ক', capacity: 40, enrolled: 41 };
  const refused = (status: number, code: string | undefined, body: unknown) =>
    new ApiError(status, code, 'refused', undefined, body);

  it('409 SECTION_FULL gives the section and its numbers', () => {
    expect(
      sectionFullOf(refused(409, 'SECTION_FULL', { code: 'SECTION_FULL', message: 'x', ...full })),
    ).toEqual(full);
  });

  it('anything else, or a SECTION_FULL without its numbers, is not that question', () => {
    expect(sectionFullOf(refused(409, 'RESTORE_TAKEN', { code: 'RESTORE_TAKEN' }))).toBeNull();
    expect(sectionFullOf(refused(422, 'SECTION_FULL', full))).toBeNull();
    expect(sectionFullOf(refused(409, 'SECTION_FULL', { ...full, capacity: '40' }))).toBeNull();
    expect(sectionFullOf(refused(409, 'SECTION_FULL', null))).toBeNull();
    expect(sectionFullOf(new Error('offline'))).toBeNull();
  });
});
