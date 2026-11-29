import { describe, expect, it } from 'vitest';
import {
  HIFZ_PARAS,
  hifzPace,
  hifzParaMap,
  hifzParaState,
  hifzProjection,
  hifzSpanProblems,
  hifzSummary,
  sabaqPages,
  type HifzLessonFact,
} from './hifz.js';
import { hifzLessonSchema, hifzParaStateSchema, hifzVoidSchema } from './hifz-schema.js';

const lesson = (over: Partial<HifzLessonFact> & Pick<HifzLessonFact, 'date'>): HifzLessonFact => ({
  kind: 'SABAQ',
  paraFrom: 7,
  pageFrom: 12,
  paraTo: 7,
  pageTo: 13,
  lines: null,
  quality: 'GOOD',
  status: 'ACTIVE',
  ...over,
});

describe('hifzSpanProblems (positions: para 1–30, page 1–30 on the 15-line mushaf)', () => {
  it('accepts a sabaq of two pages in one para', () => {
    expect(
      hifzSpanProblems('SABAQ', { paraFrom: 7, pageFrom: 12, paraTo: 7, pageTo: 13 }, false),
    ).toEqual([]);
  });

  it('accepts amukhta of whole paras (no pages)', () => {
    expect(
      hifzSpanProblems('AMUKHTA', { paraFrom: 1, pageFrom: null, paraTo: 5, pageTo: null }, false),
    ).toEqual([]);
  });

  it('refuses paras and pages out of range', () => {
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 0, pageFrom: 1, paraTo: 31, pageTo: 1 }, false),
    ).toContain('PARA_RANGE');
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 3, pageFrom: 0, paraTo: 3, pageTo: 31 }, false),
    ).toContain('PAGE_RANGE');
  });

  it('refuses an end before the start', () => {
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 5, pageFrom: 3, paraTo: 4, pageTo: 9 }, false),
    ).toContain('ORDER');
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 5, pageFrom: 9, paraTo: 5, pageTo: 3 }, false),
    ).toContain('ORDER');
    // A whole para after a page of the same para is not "before".
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 5, pageFrom: 9, paraTo: 5, pageTo: null }, false),
    ).toEqual([]);
  });

  it('a sabaq spans at most two paras and names both pages', () => {
    expect(
      hifzSpanProblems('SABAQ', { paraFrom: 7, pageFrom: 19, paraTo: 8, pageTo: 1 }, false),
    ).toEqual([]);
    expect(
      hifzSpanProblems('SABAQ', { paraFrom: 7, pageFrom: 19, paraTo: 9, pageTo: 1 }, false),
    ).toContain('SABAQ_TOO_LONG');
    expect(
      hifzSpanProblems('SABAQ', { paraFrom: 7, pageFrom: null, paraTo: 7, pageTo: 2 }, false),
    ).toContain('SABAQ_PAGES');
  });

  it('only a sabaq completes a para', () => {
    expect(
      hifzSpanProblems('SABQI', { paraFrom: 7, pageFrom: 1, paraTo: 7, pageTo: 20 }, true),
    ).toContain('COMPLETES_NOT_SABAQ');
    expect(
      hifzSpanProblems('SABAQ', { paraFrom: 7, pageFrom: 19, paraTo: 7, pageTo: 20 }, true),
    ).toEqual([]);
  });
});

describe('sabaqPages', () => {
  it('counts the pages of one para, both ends included', () => {
    expect(sabaqPages({ paraFrom: 7, pageFrom: 12, paraTo: 7, pageTo: 13, lines: null })).toBe(2);
  });

  it('counts across a para end (20 pages a para)', () => {
    expect(sabaqPages({ paraFrom: 7, pageFrom: 20, paraTo: 8, pageTo: 1, lines: null })).toBe(2);
  });

  it('uses the lines when given (15 a page)', () => {
    expect(sabaqPages({ paraFrom: 7, pageFrom: 12, paraTo: 7, pageTo: 12, lines: 7 })).toBeCloseTo(
      7 / 15,
    );
  });

  it('a sabaq without pages counts nothing', () => {
    expect(sabaqPages({ paraFrom: 7, pageFrom: null, paraTo: 7, pageTo: null, lines: null })).toBe(
      0,
    );
  });
});

describe('hifzParaMap', () => {
  it('has a cell for every para; a missing row is not started', () => {
    const map = hifzParaMap([], []);
    expect(map).toHaveLength(HIFZ_PARAS);
    expect(map.map((c) => c.para)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(map.every((c) => c.state === 'NOT_STARTED' && !c.weak)).toBe(true);
  });

  it('takes the states from the rows, and the last revision from the lessons', () => {
    const map = hifzParaMap(
      [
        { para: 1, state: 'MEMORIZED', memorizedOn: '2026-10-01', weak: false },
        { para: 2, state: 'MEMORIZED', memorizedOn: '2026-11-01', weak: false },
        { para: 3, state: 'IN_PROGRESS', memorizedOn: null, weak: false },
      ],
      [
        lesson({
          date: '2026-11-20',
          kind: 'AMUKHTA',
          paraFrom: 1,
          paraTo: 2,
          pageFrom: null,
          pageTo: null,
        }),
        lesson({ date: '2026-11-25', kind: 'SABQI', paraFrom: 2, paraTo: 2 }),
        // A sabaq is a new lesson, not a revision.
        lesson({ date: '2026-11-26', kind: 'SABAQ', paraFrom: 3, paraTo: 3 }),
      ],
    );
    expect(map[0]).toMatchObject({
      state: 'MEMORIZED',
      memorizedOn: '2026-10-01',
      lastRevisedOn: '2026-11-20',
    });
    expect(map[1]).toMatchObject({ lastRevisedOn: '2026-11-25', lastQuality: 'GOOD' });
    expect(map[2]).toMatchObject({ state: 'IN_PROGRESS', lastRevisedOn: null });
  });

  it('a para is weak when marked so, or when its last revision was weak or to repeat', () => {
    const map = hifzParaMap(
      [
        { para: 4, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: true },
        { para: 5, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: false },
        { para: 6, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: false },
      ],
      [
        lesson({
          date: '2026-11-01',
          kind: 'AMUKHTA',
          paraFrom: 5,
          paraTo: 6,
          quality: 'REPEAT',
          pageFrom: null,
          pageTo: null,
        }),
        // Para 6 was heard again later, well.
        lesson({
          date: '2026-11-10',
          kind: 'AMUKHTA',
          paraFrom: 6,
          paraTo: 6,
          quality: 'GOOD',
          pageFrom: null,
          pageTo: null,
        }),
      ],
    );
    expect(map[3]!.weak).toBe(true);
    expect(map[4]!.weak).toBe(true);
    expect(map[5]!.weak).toBe(false);
  });

  it('ignores a voided lesson', () => {
    const map = hifzParaMap(
      [{ para: 9, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: false }],
      [
        lesson({
          date: '2026-11-12',
          kind: 'SABQI',
          paraFrom: 9,
          paraTo: 9,
          quality: 'WEAK',
          status: 'VOID',
        }),
      ],
    );
    expect(map[8]).toMatchObject({ weak: false, lastRevisedOn: null });
  });

  it('sums up', () => {
    const map = hifzParaMap(
      [
        { para: 1, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: true },
        { para: 2, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: false },
        { para: 3, state: 'IN_PROGRESS', memorizedOn: null, weak: false },
        { para: 4, state: 'NOT_STARTED', memorizedOn: null, weak: false },
      ],
      [],
    );
    expect(hifzSummary(map)).toEqual({ memorized: 2, inProgress: 1, notStarted: 27, weak: 1 });
  });
});

describe('hifzPace (pages a week, working days only)', () => {
  // 2026-11-01 is a Sunday. Friday (5) is the weekly off day here.
  const base = { today: '2026-11-14', days: 14, weeklyOffDays: [5], holidays: new Set<string>() };

  it('pages heard on working days, scaled to a working week', () => {
    // 14 days 1–14 Nov: Fridays 6 and 13 off → 12 working days; 12 sabaqs of 2 pages = 24 pages.
    const lessons = Array.from(
      { length: 14 },
      (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`,
    )
      .filter((d) => d !== '2026-11-06' && d !== '2026-11-13')
      .map((date) => lesson({ date }));
    const pace = hifzPace({ ...base, lessons });
    expect(pace).toMatchObject({ pages: 24, workingDays: 12 });
    // 24 / 12 × 6 working days a week = 12 pages a week.
    expect(pace.pagesPerWeek).toBe(12);
  });

  it('weekly off days and holidays are not days without a lesson', () => {
    const lessons = [lesson({ date: '2026-11-12' }), lesson({ date: '2026-11-14' })];
    const withHoliday = hifzPace({
      ...base,
      lessons,
      holidays: new Set(['2026-11-10', '2026-11-11']),
    });
    const without = hifzPace({ ...base, lessons });
    expect(withHoliday.workingDays).toBe(10);
    expect(without.workingDays).toBe(12);
    expect(withHoliday.pagesPerWeek!).toBeGreaterThan(without.pagesPerWeek!);
  });

  it('ignores voided lessons and lessons that are not sabaq', () => {
    const lessons = [
      lesson({ date: '2026-11-12' }),
      lesson({ date: '2026-11-13', status: 'VOID' }),
      lesson({
        date: '2026-11-14',
        kind: 'SABQI',
        paraFrom: 1,
        paraTo: 1,
        pageFrom: 1,
        pageTo: 20,
      }),
    ];
    expect(hifzPace({ ...base, lessons }).pages).toBe(2);
  });

  it('starts at the first sabaq when the student began inside the window', () => {
    const pace = hifzPace({
      ...base,
      since: '2026-11-12',
      lessons: [lesson({ date: '2026-11-12' })],
    });
    // 12, 13 (Friday, off), 14 → two working days.
    expect(pace.workingDays).toBe(2);
    expect(pace.pagesPerWeek).toBe(6);
  });

  it('no sabaq yet: no pace', () => {
    expect(hifzPace({ ...base, lessons: [] }).pagesPerWeek).toBeNull();
  });
});

describe('hifzProjection', () => {
  it('projects the remaining paras at the pace (20 pages a para)', () => {
    // 10 paras left = 200 pages at 20 a week = 10 weeks = 70 days.
    expect(hifzProjection({ memorizedParas: 20, pagesPerWeek: 20, today: '2026-11-01' })).toBe(
      '2027-01-10',
    );
  });

  it('nothing without a pace, and nothing once all 30 are memorised', () => {
    expect(
      hifzProjection({ memorizedParas: 3, pagesPerWeek: null, today: '2026-11-01' }),
    ).toBeNull();
    expect(hifzProjection({ memorizedParas: 3, pagesPerWeek: 0, today: '2026-11-01' })).toBeNull();
    expect(
      hifzProjection({ memorizedParas: 30, pagesPerWeek: 10, today: '2026-11-01' }),
    ).toBeNull();
  });
});

describe('hifzLessonSchema', () => {
  const ok = {
    studentId: '0190a3f0-0000-7000-8000-000000000001',
    sectionId: '0190a3f0-0000-7000-8000-000000000002',
    date: '2026-11-14',
    kind: 'SABAQ',
    paraFrom: 7,
    pageFrom: 12,
    paraTo: 7,
    pageTo: 13,
    quality: 'GOOD',
    submissionId: '0190a3f0-0000-7000-8000-000000000003',
    baseVersion: null,
  };

  it('fills the defaults', () => {
    expect(hifzLessonSchema.parse(ok)).toMatchObject({
      mistakes: 0,
      stumbles: 0,
      lines: null,
      note: null,
      completesPara: false,
      baseVersion: null,
    });
  });

  it('refuses a bad span with its reason', () => {
    const r = hifzLessonSchema.safeParse({ ...ok, paraTo: 9, pageTo: 1 });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('SABAQ_TOO_LONG');
  });

  it('refuses counts and notes out of range', () => {
    expect(hifzLessonSchema.safeParse({ ...ok, mistakes: 100 }).success).toBe(false);
    expect(hifzLessonSchema.safeParse({ ...ok, lines: 601 }).success).toBe(false);
    expect(hifzLessonSchema.safeParse({ ...ok, note: 'x'.repeat(301) }).success).toBe(false);
    expect(hifzLessonSchema.safeParse({ ...ok, baseVersion: 0 }).success).toBe(false);
  });

  it('a void needs a reason; a para state is one of three', () => {
    expect(hifzVoidSchema.safeParse({ reason: ' ' }).success).toBe(false);
    expect(hifzVoidSchema.parse({ reason: ' wrong student ' }).reason).toBe('wrong student');
    expect(hifzParaStateSchema.safeParse({ state: 'DONE', weak: false }).success).toBe(false);
    expect(hifzParaStateSchema.parse({ state: 'MEMORIZED', weak: false })).toMatchObject({
      memorizedOn: null,
    });
  });
});

// ─────────────────────────── Review round 1 of #53 ───────────────────────────

describe('sabaqPages across a para end from past page 20 (review 1, item 9)', () => {
  it('counts the first para’s pages even when its mushaf runs past 20', () => {
    // A longer para 7 from page 21 on, into para 8: at least its first page counts.
    expect(sabaqPages({ paraFrom: 7, pageFrom: 21, paraTo: 8, pageTo: 1, lines: null })).toBe(2);
    expect(sabaqPages({ paraFrom: 7, pageFrom: 22, paraTo: 8, pageTo: 2, lines: null })).toBe(3);
  });
});

describe('hifzParaState: the further of the hand state and the live sabaq lessons (review 1, item 2)', () => {
  const none = { hand: null, completing: null, covered: false };
  const done = { lessonId: 'lesson-1', date: '2026-11-10' };

  it('without a hand state, the lessons decide: completing, covering or nothing', () => {
    expect(hifzParaState({ ...none, completing: done, covered: true })).toEqual({
      state: 'MEMORIZED',
      memorizedOn: '2026-11-10',
      completedByLessonId: 'lesson-1',
    });
    expect(hifzParaState({ ...none, covered: true })).toEqual({
      state: 'IN_PROGRESS',
      memorizedOn: null,
      completedByLessonId: null,
    });
    // A sabaq fixed to another para, or voided: nothing covers it any more.
    expect(hifzParaState(none)).toEqual({
      state: 'NOT_STARTED',
      memorizedOn: null,
      completedByLessonId: null,
    });
  });

  it('a hand IN_PROGRESS memorised by a sabaq goes back to IN_PROGRESS when it is voided', () => {
    const hand = { state: 'IN_PROGRESS' as const, memorizedOn: null };
    expect(hifzParaState({ hand, completing: done, covered: true }).state).toBe('MEMORIZED');
    expect(hifzParaState({ hand, completing: null, covered: false })).toEqual({
      state: 'IN_PROGRESS',
      memorizedOn: null,
      completedByLessonId: null,
    });
  });

  it('memorised by hand stays memorised on its own date, naming no sabaq', () => {
    const hand = { state: 'MEMORIZED' as const, memorizedOn: '2026-09-01' };
    for (const facts of [
      { hand, completing: done, covered: true },
      { hand, completing: null, covered: false },
    ]) {
      expect(hifzParaState(facts)).toEqual({
        state: 'MEMORIZED',
        memorizedOn: '2026-09-01',
        completedByLessonId: null,
      });
    }
  });

  it('a hand NOT_STARTED gives way to live lessons (fix the lesson, not the para)', () => {
    const hand = { state: 'NOT_STARTED' as const, memorizedOn: null };
    expect(hifzParaState({ hand, completing: null, covered: true }).state).toBe('IN_PROGRESS');
    expect(hifzParaState({ hand, completing: null, covered: false }).state).toBe('NOT_STARTED');
  });
});

describe('hifzParaMap keeps the hand marks apart from the computed ones (review 1, item 3)', () => {
  it('weakByHand is the stored mark only; weak adds a weak last revision', () => {
    const map = hifzParaMap(
      [
        {
          para: 1,
          state: 'MEMORIZED',
          memorizedOn: '2026-09-01',
          weak: false,
          handState: 'MEMORIZED',
        },
        { para: 2, state: 'MEMORIZED', memorizedOn: '2026-09-01', weak: true, handState: null },
      ],
      [
        lesson({
          date: '2026-11-01',
          kind: 'AMUKHTA',
          paraFrom: 1,
          paraTo: 1,
          quality: 'WEAK',
          pageFrom: null,
          pageTo: null,
        }),
      ],
    );
    expect(map[0]).toMatchObject({ weak: true, weakByHand: false, handState: 'MEMORIZED' });
    expect(map[1]).toMatchObject({ weak: true, weakByHand: true, handState: null });
    expect(map[2]).toMatchObject({ weak: false, weakByHand: false, handState: null });
  });
});
