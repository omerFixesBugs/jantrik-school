import { describe, expect, it } from 'vitest';
import { addDays, todayIn } from './dates.js';
import type { HifzLessonKind } from './hifz.js';
import {
  hifzMonthDays,
  hifzMonthSummary,
  hifzShabinaAccess,
  hifzShabinaInMonth,
  hifzShabinaProblems,
  hifzTilawatProblems,
  hifzWeekDates,
  hifzWeekStart,
  type HifzMonthLesson,
  type HifzMonthShabina,
  type HifzMonthTilawat,
} from './hifz-register.js';
import {
  hifzSettingsSchema,
  hifzShabinaSchema,
  hifzTilawatSchema,
  hifzWeekQuerySchema,
} from './hifz-register-schema.js';
import { hifzLessonSchema } from './hifz-schema.js';

// The full Hifz register (build program item 5, docs/plans/hifz-register.md): the Saturday to
// Friday week, the tilawat and shabina rules, and the monthly figures on a hand-computed month.

describe('the shabina week runs Saturday to Friday (HR-5)', () => {
  it('every day of a week goes to its Saturday', () => {
    // 2026-11-14 is a Saturday, 2026-11-20 the Friday after it.
    const week = [
      '2026-11-14',
      '2026-11-15',
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-19',
      '2026-11-20',
    ];
    for (const d of week) expect(hifzWeekStart(d)).toBe('2026-11-14');
    expect(hifzWeekStart('2026-11-21')).toBe('2026-11-21');
    expect(hifzWeekStart('2026-11-13')).toBe('2026-11-07');
    expect(hifzWeekDates('2026-11-14')).toEqual(week);
  });

  it('across a month end and a year end', () => {
    expect(hifzWeekStart('2026-12-01')).toBe('2026-11-28');
    expect(hifzWeekStart('2027-01-01')).toBe('2026-12-26');
    expect(hifzWeekDates('2026-12-26').at(-1)).toBe('2027-01-01');
  });

  it("the week of a late evening in Dhaka is Dhaka's (a Friday night UTC is Saturday there)", () => {
    // 19:30 UTC on Friday 20 November is 01:30 on Saturday 21 November in Dhaka (UTC+6).
    const instant = new Date('2026-11-20T19:30:00Z');
    expect(todayIn('UTC', instant)).toBe('2026-11-20');
    expect(hifzWeekStart(todayIn('UTC', instant))).toBe('2026-11-14');
    const dhaka = todayIn('Asia/Dhaka', instant);
    expect(dhaka).toBe('2026-11-21');
    expect(hifzWeekStart(dhaka)).toBe('2026-11-21');
  });

  it('a week belongs to the month its Friday falls in (HR-7)', () => {
    // 28 Nov – 4 Dec 2026: its Friday is in December.
    expect(hifzShabinaInMonth('2026-11-28', '2026-11')).toBe(false);
    expect(hifzShabinaInMonth('2026-11-28', '2026-12')).toBe(true);
    expect(hifzShabinaInMonth('2026-11-21', '2026-11')).toBe(true);
  });
});

describe('who may write a week, and when (HR-6)', () => {
  const base = { weekStart: '2026-11-14', editWindowDays: 2 } as const;
  it('never a week still to come', () => {
    expect(hifzShabinaAccess({ ...base, today: '2026-11-13', isAdmin: true })).toEqual({
      allowed: false,
      blockedReason: 'FUTURE_DATE',
      lateEdit: false,
    });
  });

  it('teachers from its Saturday to the edit window after its Friday', () => {
    for (const today of ['2026-11-14', '2026-11-20', '2026-11-22']) {
      expect(hifzShabinaAccess({ ...base, today, isAdmin: false })).toEqual({
        allowed: true,
        blockedReason: null,
        lateEdit: false,
      });
    }
    expect(hifzShabinaAccess({ ...base, today: '2026-11-23', isAdmin: false })).toEqual({
      allowed: false,
      blockedReason: 'EDIT_WINDOW_CLOSED',
      lateEdit: false,
    });
  });

  it('OWNER/ADMIN any begun week, a late one audited', () => {
    expect(hifzShabinaAccess({ ...base, today: '2026-12-20', isAdmin: true })).toEqual({
      allowed: true,
      blockedReason: null,
      lateEdit: true,
    });
  });
});

describe('tilawat and shabina problems', () => {
  it('a tilawat is a span or nothing (a remark alone is fine)', () => {
    const none = { paraFrom: null, pageFrom: null, paraTo: null, pageTo: null };
    expect(hifzTilawatProblems(none)).toEqual([]);
    expect(hifzTilawatProblems({ ...none, paraFrom: 1, paraTo: 3 })).toEqual([]);
    expect(hifzTilawatProblems({ paraFrom: 12, pageFrom: 3, paraTo: 12, pageTo: 9 })).toEqual([]);
    expect(hifzTilawatProblems({ ...none, paraFrom: 2 })).toEqual(['PARTIAL']);
    expect(hifzTilawatProblems({ ...none, pageFrom: 2 })).toEqual(['PARTIAL']);
    expect(hifzTilawatProblems({ paraFrom: 5, pageFrom: null, paraTo: 3, pageTo: null })).toEqual([
      'ORDER',
    ]);
    expect(hifzTilawatProblems({ ...none, paraFrom: 0, paraTo: 31 })).toEqual(['PARA_RANGE']);
    expect(hifzTilawatProblems({ paraFrom: 1, pageFrom: 31, paraTo: 1, pageTo: null })).toEqual([
      'PAGE_RANGE',
    ]);
  });

  it('a shabina recites at most what was set; set 0 is no shabina', () => {
    const ok = { parasSet: 5, parasRecited: 5, lokma: 3, mistakes: 7 };
    expect(hifzShabinaProblems(ok)).toEqual([]);
    expect(hifzShabinaProblems({ parasSet: 0, parasRecited: 0, lokma: 0, mistakes: 0 })).toEqual(
      [],
    );
    expect(hifzShabinaProblems({ ...ok, parasRecited: 6 })).toEqual(['RECITED_RANGE']);
    expect(hifzShabinaProblems({ ...ok, parasSet: 31, parasRecited: 1 })).toEqual(['SET_RANGE']);
    expect(hifzShabinaProblems({ ...ok, lokma: 1000 })).toEqual(['COUNT_RANGE']);
  });
});

// ─────────────────────────── The monthly figures (HR-7) ───────────────────────────

const L = (
  date: string,
  kind: HifzLessonKind,
  over: Partial<HifzMonthLesson> = {},
): HifzMonthLesson => ({
  date,
  kind,
  paraFrom: 12,
  pageFrom: kind === 'SABAQ' ? 4 : null,
  paraTo: 12,
  pageTo: kind === 'SABAQ' ? 5 : null,
  lines: null,
  quality: 'GOOD',
  status: 'ACTIVE',
  mistakes: 0,
  stumbles: 0,
  lokma: null,
  ...over,
});

describe('hifzMonthSummary on a hand-computed November 2026', () => {
  const lessons: HifzMonthLesson[] = [
    // 31 October: the month before, never counted.
    L('2026-10-31', 'SABAQ', { mistakes: 9, lokma: 9 }),
    // 2 November: sabaq (2 pages), sabqi; old lessons, lokma not recorded.
    L('2026-11-02', 'SABAQ', { mistakes: 1, stumbles: 2 }),
    L('2026-11-02', 'SABQI', { mistakes: 3, stumbles: 1, quality: 'FAIR' }),
    // 3 November: a sabaq later voided (never counted) and an amukhta with lokma 2.
    L('2026-11-03', 'SABAQ', { status: 'VOID', mistakes: 50, lokma: 50 }),
    L('2026-11-03', 'AMUKHTA', { mistakes: 4, lokma: 2, quality: 'WEAK' }),
    // 10 November: sabaq of 15 lines (one page) with lokma 0, sabqi with lokma 3.
    L('2026-11-10', 'SABAQ', { lines: 15, pageFrom: 6, pageTo: 6, lokma: 0, stumbles: 1 }),
    L('2026-11-10', 'SABQI', { mistakes: 2, lokma: 3, quality: 'REPEAT' }),
    // 27 November: the month's last sabaq, para 12 pages 7–9 (3 pages), lokma 1.
    L('2026-11-27', 'SABAQ', { pageFrom: 7, pageTo: 9, mistakes: 2, lokma: 1 }),
    // 1 December: the month after.
    L('2026-12-01', 'SABAQ', { mistakes: 9 }),
  ];
  const tilawat: HifzMonthTilawat[] = [
    { date: '2026-11-02', paraFrom: 1, pageFrom: null, paraTo: 3, pageTo: null, remark: null },
    { date: '2026-11-04', paraFrom: null, pageFrom: null, paraTo: null, pageTo: null, remark: 'x' },
    { date: '2026-11-10', paraFrom: 4, pageFrom: null, paraTo: 4, pageTo: null, remark: 'ভালো' },
    {
      date: '2026-11-11',
      paraFrom: null,
      pageFrom: null,
      paraTo: null,
      pageTo: null,
      remark: null,
    },
  ];
  const shabina: HifzMonthShabina[] = [
    // Ends Friday 6 November: November.
    { weekStart: '2026-10-31', parasSet: 3, parasRecited: 3, lokma: 2, mistakes: 5, remark: null },
    // Ends Friday 13 November: no shabina that week (set 0) is no held week.
    { weekStart: '2026-11-07', parasSet: 0, parasRecited: 0, lokma: 0, mistakes: 0, remark: null },
    // Ends Friday 20 November.
    { weekStart: '2026-11-14', parasSet: 5, parasRecited: 4, lokma: 6, mistakes: 9, remark: 'ok' },
    // Ends Friday 4 December: December's.
    { weekStart: '2026-11-28', parasSet: 5, parasRecited: 5, lokma: 1, mistakes: 1, remark: null },
  ];
  const summary = hifzMonthSummary({
    month: '2026-11',
    lessons,
    tilawat,
    shabina,
    attendance: { present: 18, absent: 2, late: 3, leave: 1 },
  });

  it('days', () => {
    expect(summary.daysPresent).toBe(21); // present 18 + late 3
    expect(summary.attendance).toEqual({ present: 18, absent: 2, late: 3, leave: 1 });
    expect(summary.sabaqDays).toBe(3); // 2, 10 and 27 November (3rd's sabaq was voided)
    expect(summary.lessonDays).toBe(4); // 2, 3, 10, 27
    expect(summary.tilawatDays).toBe(2); // 2 and 10 (the 4th has a remark only)
  });

  it('mistakes, stumbles and lokma by kind and in total', () => {
    expect(summary.byKind.SABAQ).toEqual({
      lessons: 3,
      mistakes: 3, // 1 + 0 + 2
      stumbles: 3, // 2 + 1 + 0
      lokma: 1, // 0 + 1 (2 November not recorded)
      lokmaNotRecorded: 1,
    });
    expect(summary.byKind.SABQI).toEqual({
      lessons: 2,
      mistakes: 5,
      stumbles: 1,
      lokma: 3,
      lokmaNotRecorded: 1,
    });
    expect(summary.byKind.AMUKHTA).toEqual({
      lessons: 1,
      mistakes: 4,
      stumbles: 0,
      lokma: 2,
      lokmaNotRecorded: 0,
    });
    expect(summary.total).toEqual({
      lessons: 6,
      mistakes: 12,
      stumbles: 4,
      lokma: 6,
      lokmaNotRecorded: 2,
    });
  });

  it('pages, qualities and the last sabaq', () => {
    expect(summary.sabaqPages).toBe(6); // 2 + 1 (15 lines) + 3
    expect(summary.qualities).toEqual({ GOOD: 3, FAIR: 1, WEAK: 1, REPEAT: 1 });
    expect(summary.lastSabaq).toEqual({
      date: '2026-11-27',
      paraFrom: 12,
      pageFrom: 7,
      paraTo: 12,
      pageTo: 9,
    });
  });

  it('the shabina weeks whose Friday is in the month', () => {
    expect(summary.shabina).toEqual({
      weeks: 2,
      parasSet: 8,
      parasRecited: 7,
      lokma: 8,
      mistakes: 14,
    });
  });

  it('without attendance (the module off) days present is unknown', () => {
    const s = hifzMonthSummary({ month: '2026-11', lessons, tilawat, shabina, attendance: null });
    expect(s.daysPresent).toBeNull();
    expect(s.attendance).toBeNull();
  });

  it('an empty month', () => {
    const s = hifzMonthSummary({
      month: '2026-09',
      lessons: [],
      tilawat: [],
      shabina: [],
      attendance: null,
    });
    expect(s).toMatchObject({ sabaqDays: 0, lessonDays: 0, lastSabaq: null, sabaqPages: 0 });
    expect(s.total.lokmaNotRecorded).toBe(0);
  });

  it('the days table: each day of the month with a live lesson, a tilawat or a remark', () => {
    const days = hifzMonthDays({ month: '2026-11', lessons, tilawat });
    expect(days.map((d) => d.date)).toEqual([
      '2026-11-02',
      '2026-11-03',
      '2026-11-04',
      '2026-11-10',
      '2026-11-27',
    ]);
    const third = days.find((d) => d.date === '2026-11-03')!;
    expect(Object.keys(third.lessons)).toEqual(['AMUKHTA']); // the voided sabaq left out
    expect(days.find((d) => d.date === '2026-11-04')!.tilawat?.remark).toBe('x');
    expect(days[0]!.lessons.SABAQ?.mistakes).toBe(1);
  });
});

describe('schemas', () => {
  const ids = {
    studentId: '0190f0f0-0000-7000-8000-000000000001',
    sectionId: '0190f0f0-0000-7000-8000-000000000002',
    submissionId: '0190f0f0-0000-7000-8000-000000000003',
  };

  it('a lesson may carry lokma 0–99; left out it stays as it is', () => {
    const base = {
      ...ids,
      date: '2026-11-14',
      kind: 'SABAQ',
      paraFrom: 7,
      pageFrom: 12,
      paraTo: 7,
      pageTo: 13,
      quality: 'GOOD',
      baseVersion: null,
    };
    expect(hifzLessonSchema.parse(base).lokma).toBeUndefined();
    expect(hifzLessonSchema.parse({ ...base, lokma: null }).lokma).toBeUndefined();
    expect(hifzLessonSchema.parse({ ...base, lokma: 4 }).lokma).toBe(4);
    expect(hifzLessonSchema.safeParse({ ...base, lokma: 100 }).success).toBe(false);
    expect(hifzLessonSchema.safeParse({ ...base, lokma: -1 }).success).toBe(false);
  });

  it('tilawat: a span or none, a trimmed remark', () => {
    const t = hifzTilawatSchema.parse({
      ...ids,
      date: '2026-11-14',
      paraFrom: 1,
      paraTo: 3,
      remark: '  মনোযোগী ',
      baseVersion: null,
    });
    expect(t).toMatchObject({ pageFrom: null, pageTo: null, remark: 'মনোযোগী' });
    expect(
      hifzTilawatSchema.parse({ ...ids, date: '2026-11-14', remark: ' ', baseVersion: 2 }),
    ).toMatchObject({ paraFrom: null, paraTo: null, remark: null });
    expect(
      hifzTilawatSchema.safeParse({ ...ids, date: '2026-11-14', paraFrom: 2, baseVersion: null })
        .success,
    ).toBe(false);
    expect(
      hifzTilawatSchema.safeParse({
        ...ids,
        date: '2026-11-14',
        remark: 'x'.repeat(301),
        baseVersion: null,
      }).success,
    ).toBe(false);
  });

  it('shabina: a Saturday, recited at most what was set', () => {
    const base = {
      ...ids,
      weekStart: '2026-11-14',
      parasSet: 5,
      parasRecited: 4,
      baseVersion: null,
    };
    expect(hifzShabinaSchema.parse(base)).toMatchObject({ lokma: 0, mistakes: 0, remark: null });
    expect(hifzShabinaSchema.safeParse({ ...base, weekStart: '2026-11-15' }).success).toBe(false);
    expect(hifzShabinaSchema.safeParse({ ...base, parasRecited: 6 }).success).toBe(false);
    expect(hifzShabinaSchema.safeParse({ ...base, lokma: 1000 }).success).toBe(false);
  });

  it('the week query and the settings', () => {
    expect(hifzWeekQuerySchema.parse({})).toEqual({});
    expect(hifzWeekQuerySchema.safeParse({ weekOf: '2026-02-30' }).success).toBe(false);
    expect(hifzSettingsSchema.parse({ guardianView: false })).toEqual({ guardianView: false });
    expect(hifzSettingsSchema.safeParse({}).success).toBe(false);
  });

  it('a day after a week moves to the next Saturday', () => {
    expect(hifzWeekStart(addDays('2026-11-20', 1))).toBe('2026-11-21');
  });
});
