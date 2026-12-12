import { describe, expect, it } from 'vitest';
import { usedByRoutineOnly } from '../routine/usage';
import { usedByDiaryOnly } from './usage';

describe('a setup row the class diary keeps', () => {
  it('only the diary (withdrawn entries count): its own text', () => {
    const section = {
      usage: {
        enrolments: 0,
        attendance: 0,
        teachers: 0,
        subjectTeachers: 0,
        routine: 0,
        diary: 3,
      },
    };
    expect(usedByDiaryOnly(section)).toBe(true);
    expect(usedByRoutineOnly(section)).toBe(false);
    expect(
      usedByDiaryOnly({
        usage: { attendance: 0, subjectTeachers: 0, choices: 0, routine: 0, diary: 1 },
      }),
    ).toBe(true);
  });

  it('anything else too, or no diary entry: another text', () => {
    expect(usedByDiaryOnly({ usage: { enrolments: 2, diary: 1 } })).toBe(false);
    expect(usedByDiaryOnly({ usage: { routine: 1, diary: 1 } })).toBe(false);
    expect(usedByDiaryOnly({ usage: { routine: 0, diary: 0 } })).toBe(false);
    expect(usedByDiaryOnly(undefined)).toBe(false);
    expect(usedByDiaryOnly({ code: 'IN_USE' })).toBe(false);
  });
});
