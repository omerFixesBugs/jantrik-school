import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { alreadyEnrolled, enrolProblems, yearToEnrol } from './student-enrol';

const current = { id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', name: '2027' };
const enrolment = (year: { id: string; name: string }, isCurrent: boolean) => ({
  id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c',
  academicYear: { ...year, isCurrent },
  classLevel: { id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d', nameBn: 'ষষ্ঠ', nameEn: 'Six' },
  section: null,
  studyGroup: null,
  roll: null,
});
const lastYear = enrolment({ id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5e', name: '2026' }, false);

// Review round 3 of #168: a student restored from the recycle bin after the year began (the
// promotion skipped them while deactivated) has no class in it; the profile offers to add one.
describe('the year a student is added to from the profile', () => {
  it('the current year, for an active student with no class in it', () => {
    expect(
      yearToEnrol({ status: 'ACTIVE', deletedAt: null, enrolments: [lastYear] }, current),
    ).toEqual(current);
    expect(yearToEnrol({ status: 'ACTIVE', deletedAt: null, enrolments: [] }, current)).toEqual(
      current,
    );
  });

  it('none when enrolled in it, not active, deactivated, or no current year', () => {
    const now = enrolment(current, true);
    expect(
      yearToEnrol({ status: 'ACTIVE', deletedAt: null, enrolments: [now, lastYear] }, current),
    ).toBeNull();
    expect(
      yearToEnrol({ status: 'TRANSFERRED', deletedAt: null, enrolments: [lastYear] }, current),
    ).toBeNull();
    expect(
      yearToEnrol(
        { status: 'INACTIVE', deletedAt: '2026-12-01T04:00:00.000Z', enrolments: [lastYear] },
        current,
      ),
    ).toBeNull();
    expect(
      yearToEnrol({ status: 'ACTIVE', deletedAt: null, enrolments: [lastYear] }, null),
    ).toBeNull();
  });
});

// Re-review of round 3: the "Add to <year>" form said nothing when sent without a class, and a 409
// ALREADY_ENROLLED (field academicYearId, which has no input) read "fix the fields marked in red".
describe('the "Add to <year>" form', () => {
  it('needs a class before it is sent', () => {
    expect(enrolProblems({ classLevelId: '' })).toEqual({ classLevelId: 'required' });
    expect(enrolProblems({ classLevelId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d' })).toEqual({});
  });

  it('tells "already in that year" apart from form problems', () => {
    const body = { code: 'ALREADY_ENROLLED', field: 'academicYearId' };
    expect(alreadyEnrolled(new ApiError(409, 'ALREADY_ENROLLED', 'Already', undefined, body))).toBe(
      true,
    );
    expect(alreadyEnrolled(new ApiError(409, 'ROLL_TAKEN', 'Taken', undefined, {}))).toBe(false);
    expect(alreadyEnrolled(new ApiError(422, 'ALREADY_ENROLLED', 'Other', undefined, {}))).toBe(
      false,
    );
    expect(alreadyEnrolled(new Error('Network error'))).toBe(false);
    expect(alreadyEnrolled(null)).toBe(false);
  });
});
