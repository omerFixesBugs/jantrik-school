import { describe, expect, it } from 'vitest';
import { usedByRoutineOnly } from './usage';

describe('a setup row the class routine keeps', () => {
  it('only the routine: its cells, bell periods or versions', () => {
    expect(usedByRoutineOnly({ usage: { enrolments: 0, attendance: 0, routine: 2 } })).toBe(true);
    expect(usedByRoutineOnly({ usage: { sections: 0, routinePeriods: 1 } })).toBe(true);
    expect(
      usedByRoutineOnly({ usage: { sections: 0, enrolments: 0, current: 0, routineVersions: 1 } }),
    ).toBe(true);
  });

  it('anything else too, or nothing of the routine: the usual text', () => {
    expect(usedByRoutineOnly({ usage: { sections: 3, routinePeriods: 1 } })).toBe(false);
    expect(usedByRoutineOnly({ usage: { sections: 0, enrolments: 0, current: 1 } })).toBe(false);
    expect(usedByRoutineOnly({ usage: { routine: 0, enrolments: 0 } })).toBe(false);
    expect(usedByRoutineOnly(undefined)).toBe(false);
    expect(usedByRoutineOnly({ code: 'IN_USE' })).toBe(false);
  });
});
