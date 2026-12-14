import { describe, expect, it } from 'vitest';
import {
  diaryDigestShortName,
  diaryDigestText,
  diaryCheckOpen,
  diaryDateAccess,
  diaryDueProblem,
  diaryDueRange,
  diaryLength,
  diaryVisibleTo,
  diaryWritableRange,
  nextWorkingDay,
  type DiaryVisibilityChild,
  type DiaryVisibilityEntry,
} from './diary.js';
import { smsLength } from './sms.js';
import { diaryChecksSchema, diaryEntrySchema, diaryWithdrawSchema } from './diary-schema.js';

// The class diary's shared rules (build program item 10b, docs/diary.md).

const year = { start: '2026-01-01', end: '2026-12-31' };
const today = '2026-12-08';

describe('diaryDateAccess (HW-5)', () => {
  const teacher = { today, year, editWindowDays: 2, isAdmin: false };
  const admin = { ...teacher, isAdmin: true };

  it('never a future day, never outside the year', () => {
    expect(diaryDateAccess('2026-12-09', admin)).toEqual({ allowed: false, reason: 'FUTURE_DATE' });
    expect(diaryDateAccess('2025-12-31', admin)).toEqual({
      allowed: false,
      reason: 'OUTSIDE_YEAR',
    });
  });

  it('teachers today and the edit window before; admins any earlier day, as a late edit', () => {
    expect(diaryDateAccess(today, teacher)).toEqual({ allowed: true, lateEdit: false });
    expect(diaryDateAccess('2026-12-06', teacher)).toEqual({ allowed: true, lateEdit: false });
    expect(diaryDateAccess('2026-12-05', teacher)).toEqual({
      allowed: false,
      reason: 'EDIT_WINDOW_CLOSED',
    });
    expect(diaryDateAccess('2026-12-05', admin)).toEqual({ allowed: true, lateEdit: true });
    expect(diaryDateAccess('2026-01-01', admin)).toEqual({ allowed: true, lateEdit: true });
    // A window of 0: today only.
    expect(diaryDateAccess('2026-12-07', { ...teacher, editWindowDays: 0 })).toEqual({
      allowed: false,
      reason: 'EDIT_WINDOW_CLOSED',
    });
  });

  it('the writable range for the day screen', () => {
    expect(diaryWritableRange(teacher)).toEqual({ from: '2026-12-06', to: today });
    expect(diaryWritableRange(admin)).toEqual({ from: '2026-01-01', to: today });
    // A year that ended: up to its last day, the window inside it.
    expect(
      diaryWritableRange({ ...admin, year: { start: '2025-01-01', end: '2025-12-31' } }),
    ).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(
      diaryWritableRange({ ...teacher, year: { start: '2025-01-01', end: '2025-12-31' } }),
    ).toBeNull();
  });
});

describe('due days (HW-24)', () => {
  it('homework only, the day after to 30 days after', () => {
    expect(diaryDueRange('2026-12-08')).toEqual({ from: '2026-12-09', to: '2027-01-07' });
    expect(diaryDueProblem('HOMEWORK', '2026-12-08', null)).toBeNull();
    expect(diaryDueProblem('HOMEWORK', '2026-12-08', '2026-12-09')).toBeNull();
    expect(diaryDueProblem('HOMEWORK', '2026-12-08', '2027-01-07')).toBeNull();
    expect(diaryDueProblem('HOMEWORK', '2026-12-08', '2026-12-08')).toBe('DUE_OUT_OF_RANGE');
    expect(diaryDueProblem('HOMEWORK', '2026-12-08', '2027-01-08')).toBe('DUE_OUT_OF_RANGE');
    expect(diaryDueProblem('CLASSWORK', '2026-12-08', '2026-12-09')).toBe('DUE_NOT_ALLOWED');
  });

  it('nextWorkingDay skips weekly off days and holidays', () => {
    // 2026-12-10 is a Thursday; Friday (5) is off: the next working day is Saturday.
    expect(nextWorkingDay('2026-12-10', [5], new Set())).toBe('2026-12-12');
    // Friday and Saturday off, Sunday a holiday: Monday.
    expect(nextWorkingDay('2026-12-10', [5, 6], new Set(['2026-12-13']))).toBe('2026-12-14');
    // An ordinary day: the next day.
    expect(nextWorkingDay('2026-12-08', [5], new Set())).toBe('2026-12-09');
    // Everything off (a long vacation): the day after.
    expect(nextWorkingDay('2026-12-08', [1, 2, 3, 4, 5, 6, 7], new Set())).toBe('2026-12-09');
  });
});

describe('diaryVisibleTo (HW-11)', () => {
  const live = (subject: DiaryVisibilityEntry['subject'] = null): DiaryVisibilityEntry => ({
    status: 'LIVE',
    sectionId: 'sec-a',
    subject,
  });
  const child = (over: Partial<NonNullable<DiaryVisibilityChild['enrolment']>> = {}) => ({
    active: true,
    enrolment: {
      sectionId: 'sec-a',
      studyGroupId: null,
      chosenSubjectIds: new Set<string>(),
      ...over,
    },
  });
  const compulsory = { id: 'math', studyGroupId: null, isOptional: false };

  it('a live general note or compulsory subject of the child’s current section', () => {
    expect(diaryVisibleTo(live(), child())).toBe(true);
    expect(diaryVisibleTo(live(compulsory), child())).toBe(true);
  });

  it('never another section, a withdrawn entry, an inactive child or one not enrolled this year', () => {
    expect(diaryVisibleTo(live(), child({ sectionId: 'sec-b' }))).toBe(false);
    expect(diaryVisibleTo({ ...live(), status: 'WITHDRAWN' }, child())).toBe(false);
    expect(diaryVisibleTo(live(), { ...child(), active: false })).toBe(false);
    expect(diaryVisibleTo(live(), { active: true, enrolment: null })).toBe(false);
    // A child who moved to section B sees B's diary, never A's (HW-23).
    expect(diaryVisibleTo(live(compulsory), child({ sectionId: 'sec-b' }))).toBe(false);
  });

  it('an optional subject only when chosen; a study group’s subject only for that group', () => {
    const optional = { id: 'agri', studyGroupId: null, isOptional: true };
    expect(diaryVisibleTo(live(optional), child())).toBe(false);
    expect(diaryVisibleTo(live(optional), child({ chosenSubjectIds: new Set(['agri']) }))).toBe(
      true,
    );
    const physics = { id: 'phy', studyGroupId: 'science', isOptional: false };
    expect(diaryVisibleTo(live(physics), child({ studyGroupId: 'science' }))).toBe(true);
    expect(diaryVisibleTo(live(physics), child({ studyGroupId: 'commerce' }))).toBe(false);
    expect(diaryVisibleTo(live(physics), child())).toBe(false);
  });
});

describe('the request schemas', () => {
  const entry = {
    sectionId: '01928a3b-0000-7000-8000-000000000001',
    subjectId: null,
    date: '2026-12-08',
    kind: 'HOMEWORK',
    body: '  পৃষ্ঠা 12, <b>প্রশ্ন</b> ১–৫ https://example.com  ',
    dueOn: null,
    submissionId: '01928a3b-0000-7000-8000-000000000002',
    baseVersion: null,
  };

  it('keeps the text as typed (markup, links and any digits), trimmed at the ends', () => {
    expect(diaryEntrySchema.parse(entry).body).toBe(
      'পৃষ্ঠা 12, <b>প্রশ্ন</b> ১–৫ https://example.com',
    );
  });

  it('refuses empty, space-only, too long or NUL text', () => {
    for (const body of ['', '   \n ', 'ক'.repeat(2001), 'a\u0000b']) {
      expect(diaryEntrySchema.safeParse({ ...entry, body }).success, JSON.stringify(body)).toBe(
        false,
      );
    }
    expect(diaryEntrySchema.safeParse({ ...entry, body: 'ক'.repeat(2000) }).success).toBe(true);
  });

  it('a withdrawal needs a reason of 3–300 characters', () => {
    expect(diaryWithdrawSchema.safeParse({ reason: ' ক ' }).success).toBe(false);
    expect(diaryWithdrawSchema.safeParse({ reason: 'ভুল শাখা' }).success).toBe(true);
    expect(diaryWithdrawSchema.safeParse({ reason: 'ক'.repeat(301) }).success).toBe(false);
    // Code points, as Postgres's char_length counts: an emoji is one, a conjunct its parts.
    expect(diaryWithdrawSchema.safeParse({ reason: '😀😀' }).success).toBe(false);
    expect(diaryWithdrawSchema.safeParse({ reason: '😀😀😀' }).success).toBe(true);
    expect(diaryWithdrawSchema.safeParse({ reason: '😀'.repeat(300) }).success).toBe(true);
    expect(diaryLength('😀😀')).toBe(2);
    expect(diaryLength('ক্ষ')).toBe(3);
  });
});

describe('checking homework (DI-2)', () => {
  const rule = (over: Partial<Parameters<typeof diaryCheckOpen>[1]> = {}) => ({
    today,
    editWindowDays: 2,
    isAdmin: false,
    ...over,
  });

  it('teachers from the homework day to its due day plus the edit window; an admin any time', () => {
    const entry = {
      date: '2026-12-05',
      dueOn: '2026-12-06',
      nextWorkingDay: '2026-12-06',
    } as const;
    expect(diaryCheckOpen(entry, rule())).toBe(true); // 6 Dec + 2 = 8 Dec
    expect(diaryCheckOpen(entry, rule({ today: '2026-12-09' }))).toBe(false);
    expect(diaryCheckOpen(entry, rule({ today: '2026-12-09', isAdmin: true }))).toBe(true);
    // Without a due day the window runs from the homework day's next working day.
    const noDue = (date: string, next: string) => ({ date, dueOn: null, nextWorkingDay: next });
    expect(diaryCheckOpen(noDue('2026-12-04', '2026-12-05'), rule())).toBe(false); // to 7 Dec
    expect(diaryCheckOpen(noDue('2026-12-05', '2026-12-06'), rule())).toBe(true); // to 8 Dec
    // Given yesterday, checked today: open even with no edit window (the default).
    expect(diaryCheckOpen(noDue('2026-12-07', '2026-12-08'), rule({ editWindowDays: 0 }))).toBe(
      true,
    );
    expect(diaryCheckOpen(noDue('2026-12-06', '2026-12-07'), rule({ editWindowDays: 0 }))).toBe(
      false,
    );
    expect(diaryCheckOpen(noDue('2026-12-07', '2026-12-08'), rule({ editWindowDays: -1 }))).toBe(
      true,
    );
    // Never before the homework day.
    expect(diaryCheckOpen(noDue('2026-12-09', '2026-12-10'), rule())).toBe(false);
  });

  it('a save: each student once, a known status, a plain note of at most 200 trimmed (empty: none)', () => {
    const id = (n: number) => `0190b2f0-0000-7000-8000-00000000000${n}`;
    const parse = (rows: unknown[]) =>
      diaryChecksSchema.safeParse({
        submissionId: id(9),
        baseVersion: null,
        rows,
      });
    const ok = parse([
      { studentId: id(1), status: 'DONE', note: '  ভালো  ' },
      { studentId: id(2), status: 'EXCUSED', note: '' },
      { studentId: id(3), status: 'NOT_DONE' },
    ]);
    expect(ok.success && ok.data.rows.map((r) => r.note)).toEqual(['ভালো', null, null]);
    expect(parse([]).success).toBe(true);
    expect(parse([{ studentId: id(1), status: 'LATE', note: null }]).success).toBe(false);
    expect(
      parse([
        { studentId: id(1), status: 'DONE', note: null },
        { studentId: id(1), status: 'PARTLY', note: null },
      ]).success,
    ).toBe(false);
    expect(parse([{ studentId: id(1), status: 'DONE', note: 'x'.repeat(201) }]).success).toBe(
      false,
    );
    expect(parse([{ studentId: id(1), status: 'DONE', note: 'বাম‮ডান' }]).success).toBe(false);
    expect(parse([{ studentId: id(1), status: 'DONE', note: 'ক্‍ষ' }]).success).toBe(true);
  });
});

describe('the evening SMS text (DI-3b, HW3)', () => {
  const institute = 'শাপলা উচ্চ বিদ্যালয়';
  const parts = (text: string) => smsLength(text).segments;

  it('one line per child, the institute last', () => {
    expect(
      diaryDigestText(
        [
          { name: 'তাসনিম', subjects: ['বাংলা', 'গণিত'] },
          { name: 'রাফি', subjects: ['ইংরেজি'] },
        ],
        institute,
      ),
    ).toBe(
      'আজকের বাড়ির কাজ — তাসনিম: বাংলা, গণিত। রাফি: ইংরেজি। বিস্তারিত অ্যাপে। শাপলা উচ্চ বিদ্যালয়',
    );
  });

  it('names keep whole words up to 20 code points, the first word always', () => {
    expect(diaryDigestShortName('মোহাম্মদ রাফি হাসান চৌধুরী')).toBe('মোহাম্মদ রাফি হাসান');
    expect(diaryDigestShortName('মোহাম্মদ তাসনিম রহমান')).toBe('মোহাম্মদ তাসনিম');
    expect(diaryDigestShortName('  তাসনিম  ')).toBe('তাসনিম');
    expect(diaryDigestShortName('আব্দুর্রহমানউদ্দিনচৌধুরী খান')).toBe('আব্দুর্রহমানউদ্দিনচৌধুরী');
  });

  it('when long: the institute goes first, then the names shorten, then "+Nটি বিষয়"', () => {
    const long = 'আদর্শ বহুমুখী উচ্চ বিদ্যালয় ও কলেজ, শাখা দুই';
    const two = [
      { name: 'মোহাম্মদ তাসনিম রহমান চৌধুরী', subjects: ['বাংলা', 'গণিত', 'ইংরেজি'] },
      { name: 'মোহাম্মদ রাফি হাসান চৌধুরী', subjects: ['বিজ্ঞান', 'ধর্ম'] },
    ];
    const noInstitute = diaryDigestText(two, long);
    expect(noInstitute).not.toContain(long);
    expect(noInstitute).toContain('মোহাম্মদ তাসনিম রহমান চৌধুরী');
    expect(parts(noInstitute)).toBeLessThanOrEqual(2);

    const subjects = ['বাংলা', 'ইংরেজি', 'গণিত', 'বিজ্ঞান', 'ধর্ম', 'ইতিহাস'];
    const fewer = diaryDigestText(
      [
        { name: 'মোহাম্মদ তাসনিম রহমান চৌধুরী', subjects },
        { name: 'মোহাম্মদ রাফি হাসান চৌধুরী', subjects },
        { name: 'ফাতেমা তুজ জোহরা', subjects: ['বিজ্ঞান'] },
      ],
      institute,
    );
    // Everyone came down to one subject; then the later children's went first.
    expect(fewer).toBe(
      'আজকের বাড়ির কাজ — মোহাম্মদ তাসনিম: বাংলা, +৫টি বিষয়। মোহাম্মদ রাফি হাসান: ৬টি বিষয়। ফাতেমা তুজ জোহরা: ১টি বিষয়। বিস্তারিত অ্যাপে।',
    );
    expect(smsLength(fewer)).toMatchObject({ encoding: 'UCS2', segments: 2 });
  });

  it('never more than 2 parts: at the last, only the counts', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      name: `শিক্ষার্থীনাম্বারএকটাদীর্ঘ${i} চৌধুরী`,
      subjects: ['বাংলা', 'ইংরেজি', 'গণিত', 'বিজ্ঞান', 'ধর্ম', 'ইতিহাস'],
    }));
    expect(diaryDigestText(many, institute)).toBe(
      'আজকের বাড়ির কাজ — ৬ জনের ৩৬টি বিষয়। বিস্তারিত অ্যাপে।',
    );
    for (let kids = 1; kids <= 6; kids++) {
      for (let subjects = 1; subjects <= 12; subjects++) {
        const children = Array.from({ length: kids }, (_, i) => ({
          name: `মোহাম্মদ শিক্ষার্থী ${i} চৌধুরী`,
          subjects: Array.from({ length: subjects }, (_, j) => `বিষয় নম্বর ${j}`),
        }));
        expect(parts(diaryDigestText(children, institute))).toBeLessThanOrEqual(2);
      }
    }
  });
});
