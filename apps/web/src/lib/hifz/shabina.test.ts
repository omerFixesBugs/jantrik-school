import type { HifzShabinaView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  blankShabina,
  sameShabina,
  setParasSet,
  shabinaFormOf,
  shabinaFormProblems,
  shabinaInput,
} from './shabina';

// The weekly shabina form (HR-5, HR-6): what is sent, what is refused, when nothing changed.

const saved: HifzShabinaView = {
  id: 'w1',
  studentId: 'a',
  sectionId: 's',
  weekStart: '2026-11-28',
  parasSet: 3,
  parasRecited: 2,
  lokma: 4,
  mistakes: 6,
  remark: 'মাশাআল্লাহ',
  version: 2,
  submissionId: 'x',
  recordedBy: { id: 'u', name: 'Ustad', nameBn: null },
  updatedAt: '2026-12-04T12:00:00.000Z',
};

describe('the shabina form', () => {
  it('starts blank (no shabina held) or from the saved week', () => {
    expect(blankShabina()).toEqual({
      parasSet: 0,
      parasRecited: 0,
      lokma: 0,
      mistakes: 0,
      remark: '',
    });
    expect(sameShabina(blankShabina(), null)).toBe(true);
    expect(shabinaFormOf(saved)).toEqual({
      parasSet: 3,
      parasRecited: 2,
      lokma: 4,
      mistakes: 6,
      remark: 'মাশাআল্লাহ',
    });
    expect(sameShabina(shabinaFormOf(saved), saved)).toBe(true);
    expect(sameShabina({ ...shabinaFormOf(saved), lokma: 5 }, saved)).toBe(false);
    expect(sameShabina({ ...shabinaFormOf(saved), remark: ' মাশাআল্লাহ ' }, saved)).toBe(true);
  });

  it('fewer paras set pulls the recited down', () => {
    expect(setParasSet(shabinaFormOf(saved), 1)).toMatchObject({ parasSet: 1, parasRecited: 1 });
    expect(setParasSet(shabinaFormOf(saved), 5)).toMatchObject({ parasSet: 5, parasRecited: 2 });
  });

  it('refuses recited over set, counts out of range and a long remark', () => {
    expect(shabinaFormProblems(shabinaFormOf(saved))).toEqual([]);
    expect(shabinaFormProblems({ ...blankShabina(), parasSet: 2, parasRecited: 3 })).toEqual([
      'RECITED_RANGE',
    ]);
    expect(shabinaFormProblems({ ...blankShabina(), parasSet: 31 })).toEqual(['SET_RANGE']);
    expect(shabinaFormProblems({ ...blankShabina(), lokma: 1000 })).toEqual(['COUNT_RANGE']);
    expect(shabinaFormProblems({ ...blankShabina(), remark: 'ক'.repeat(301) })).toEqual([
      'REMARK_LONG',
    ]);
  });

  it('sends the week by its Saturday, the remark trimmed (empty: none)', () => {
    const at = {
      studentId: 'a',
      sectionId: 's',
      weekStart: '2026-11-28',
      submissionId: 'sub',
      baseVersion: 2,
    };
    expect(shabinaInput({ ...shabinaFormOf(saved), remark: '  ' }, at)).toEqual({
      ...at,
      parasSet: 3,
      parasRecited: 2,
      lokma: 4,
      mistakes: 6,
      remark: null,
    });
  });
});
