import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  computeClassResults,
  subjectResult,
  type ClassSubjectInput,
  type GradeBand,
  type MarkEntry,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantClient, type PrismaClient } from '../src/index.js';
import { INSTITUTE_TYPES } from '../src/reference-data/templates.js';
import { appClient, createTenant } from './helpers.js';

// Aliya madrasa support (docs/plans/aliya-madrasa.md, docs/aliya.md): the ALIYA type is template
// data only. Ibtedayi 1–5, Dakhil 6–10 and Alim 1st and 2nd year, the Islamic subjects with Arabic
// names, Arabic 1st and 2nd paper graded together, Science and Humanities groups, the 4th subject,
// and NCTB's GPA scheme. Every board rule is a default to verify against a real Dakhil/Alim
// marksheet.

const type = (key: string) => {
  const t = INSTITUTE_TYPES.find((x) => x.key === key);
  if (!t) throw new Error(`no ${key} template`);
  return t;
};
const ALL_CLASSES = [
  'CLASS_1',
  'CLASS_2',
  'CLASS_3',
  'CLASS_4',
  'CLASS_5',
  'CLASS_6',
  'CLASS_7',
  'CLASS_8',
  'CLASS_9',
  'CLASS_10',
  'ALIM_1',
  'ALIM_2',
];
const DAKHIL = ['CLASS_6', 'CLASS_7', 'CLASS_8', 'CLASS_9', 'CLASS_10'];
/** Subjects with Arabic names: the Islamic subjects and Arabic itself. */
const ARABIC_NAMED = [
  'QURAN_TAJWEED',
  'HADITH',
  'AQAID_FIQH',
  'FIQH',
  'ARB',
  'ISLAMIC_HISTORY',
  'BALAGHA_MANTIQ',
];
const ARABIC_LETTER = /[ء-ي]/;

describe('Aliya madrasa: the ALIYA template (data only)', () => {
  it('is a madrasa with the school labels, the Hijri date and NCTB GPA', () => {
    const t = type('ALIYA');
    expect(t).toMatchObject({
      defaultLocale: 'bn',
      attendanceMode: 'DAILY',
      defaultTheme: 'MADRASA',
      showHijri: true,
      gradingScheme: 'BD_GPA_5',
    });
    expect(t.labels).toEqual(type('NCTB_SCHOOL_BN').labels);
    expect(t.studyGroups.map((g) => [g.code, g.bn, g.en])).toEqual([
      ['SCIENCE', 'বিজ্ঞান', 'Science'],
      ['HUMANITIES', 'মানবিক', 'Humanities'],
    ]);
  });

  it('has Ibtedayi 1–5, Dakhil 6–10 and Alim 1st and 2nd year, each with an Arabic name', () => {
    const classes = type('ALIYA').classLevels;
    expect(classes.map((c) => c.code)).toEqual(ALL_CLASSES);
    for (const c of classes) expect(c.ar, c.code).toMatch(ARABIC_LETTER);
    expect(classes.find((c) => c.code === 'ALIM_1')).toMatchObject({
      bn: 'আলিম ১ম বর্ষ',
      en: 'Alim 1st year',
    });
    expect(classes.find((c) => c.code === 'CLASS_10')).toMatchObject({
      bn: 'দশম শ্রেণি',
      ar: 'الصف العاشر',
    });
  });

  it('lists each stage’s subjects; the Islamic subjects and Arabic carry Arabic names', () => {
    const codes = (code: string) =>
      type('ALIYA')
        .classLevels.find((c) => c.code === code)!
        .subjects.map((s) => s.code);
    expect(codes('CLASS_1')).toEqual(['QURAN_TAJWEED', 'ARB', 'BAN', 'ENG', 'MATH']);
    expect(codes('CLASS_2')).toEqual(codes('CLASS_1'));
    expect(codes('CLASS_3')).toEqual([
      'QURAN_TAJWEED',
      'AQAID_FIQH',
      'ARB',
      'BAN',
      'ENG',
      'MATH',
      'BGS',
      'SCI',
    ]);
    expect(codes('CLASS_6')).toEqual([
      'QURAN_TAJWEED',
      'HADITH',
      'AQAID_FIQH',
      'ARB',
      'BAN',
      'ENG',
      'MATH',
      'SCI',
      'BGS',
      'ICT',
    ]);
    expect(codes('CLASS_10')).toEqual([
      'QURAN_TAJWEED',
      'HADITH',
      'ARB',
      'AQAID_FIQH',
      'BAN',
      'ENG',
      'MATH',
      'ICT',
      'PHY',
      'CHEM',
      'BIO',
      'HMATH',
      'ISLAMIC_HISTORY',
      'BGS_HUM',
      'SCI_HUM',
    ]);
    expect(codes('ALIM_1')).toEqual([
      'QURAN_TAJWEED',
      'HADITH',
      'FIQH',
      'ARB',
      'BAN',
      'ENG',
      'ICT',
      'PHY',
      'CHEM',
      'BIO',
      'HMATH',
      'ISLAMIC_HISTORY',
      'BALAGHA_MANTIQ',
      'ECON',
    ]);
    expect(codes('ALIM_2')).toEqual(codes('ALIM_1'));
    for (const c of type('ALIYA').classLevels) {
      for (const s of c.subjects) {
        if (ARABIC_NAMED.includes(s.code))
          expect(s.ar, `${c.code}/${s.code}`).toMatch(ARABIC_LETTER);
        else expect(s.ar, `${c.code}/${s.code}`).toBeUndefined();
      }
    }
    const arb = type('ALIYA').classLevels[9]!.subjects.find((s) => s.code === 'ARB')!;
    expect([arb.bn, arb.en, arb.ar]).toEqual(['আরবি', 'Arabic', 'اللغة العربية']);
  });

  it('groups Dakhil 9–10 and Alim; Biology and Higher Maths are the Science 4th-subject pool', () => {
    for (const code of ['CLASS_9', 'CLASS_10', 'ALIM_1', 'ALIM_2']) {
      const subjects = type('ALIYA').classLevels.find((c) => c.code === code)!.subjects;
      const group = (g: string | undefined) =>
        subjects.filter((s) => s.group === g).map((s) => s.code);
      expect(group('SCIENCE'), code).toEqual(['PHY', 'CHEM', 'BIO', 'HMATH']);
      expect(group('HUMANITIES'), code).toEqual(
        code.startsWith('ALIM')
          ? ['ISLAMIC_HISTORY', 'BALAGHA_MANTIQ', 'ECON']
          : ['ISLAMIC_HISTORY', 'BGS_HUM', 'SCI_HUM'],
      );
      expect(
        subjects.filter((s) => s.optional).map((s) => s.code),
        code,
      ).toEqual(['BIO', 'HMATH']);
    }
    for (const code of ['CLASS_1', 'CLASS_5', 'CLASS_6', 'CLASS_8']) {
      const subjects = type('ALIYA').classLevels.find((c) => c.code === code)!.subjects;
      expect(
        subjects.some((s) => s.group || s.optional),
        code,
      ).toBe(false);
    }
  });

  it('Arabic 1st and 2nd paper: one subject, written 100 each, passed together at 66 of 200', () => {
    for (const code of DAKHIL) {
      const arb = type('ALIYA')
        .classLevels.find((c) => c.code === code)!
        .subjects.find((s) => s.code === 'ARB')!;
      expect(arb.passRule, code).toBe('COMBINED');
      expect(arb.components?.map((c) => [c.key, c.kind, c.full, c.pass])).toEqual([
        ['P1', 'WRITTEN', 100, null],
        ['P2', 'WRITTEN', 100, null],
      ]);
      expect(arb.components?.map((c) => [c.bn, c.en])).toEqual([
        ['১ম পত্র', '1st paper'],
        ['২য় পত্র', '2nd paper'],
      ]);
      expect(arb.passGroups).toEqual([{ kind: 'WRITTEN', pass: 66 }]);
    }
  });

  it('Dakhil subjects have NCTB’s parts for the same class; Ibtedayi and Alim have none', () => {
    const nctb = type('NCTB_SCHOOL_BN').classLevels;
    for (const c of type('ALIYA').classLevels) {
      const dakhil = DAKHIL.includes(c.code);
      for (const s of c.subjects) {
        const where = `${c.code}/${s.code}`;
        if (!dakhil) {
          expect(s.components, where).toBeUndefined();
          continue;
        }
        expect(s.components?.length, where).toBeGreaterThan(0);
        const same = nctb.find((n) => n.code === c.code)!.subjects.find((n) => n.code === s.code);
        if (same) {
          // A general subject: exactly the NCTB school's parts, pass rule and combined marks.
          expect([s.components, s.passRule, s.passGroups], where).toEqual([
            same.components,
            same.passRule,
            same.passGroups,
          ]);
        } else if (s.code !== 'ARB') {
          // An Islamic subject (and the Humanities group's own): NCTB's default CQ 70 + MCQ 30.
          expect(
            s.components?.map((p) => [p.key, p.full, p.pass]),
            where,
          ).toEqual([
            ['CQ', 70, 23],
            ['MCQ', 30, 10],
          ]);
        }
      }
    }
  });

  it('every board rule is marked "verify against a real Dakhil/Alim marksheet" (the owner)', () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, '../src/reference-data/templates.ts'),
      'utf8',
    )
      .toLowerCase()
      // Comments wrap: join their lines.
      .replace(/\s*(\/\/|\*)\s*/g, ' ')
      .replace(/\s+/g, ' ');
    const marker = 'verify against a real dakhil/alim marksheet';
    expect(source.split(marker).length - 1).toBeGreaterThanOrEqual(6);
    // Each board topic has the marker in the same sentence of its comment.
    for (const topic of [
      'subject lists',
      'full and pass marks',
      'which papers combine',
      'groups',
      '4th subject',
      'grade bands',
    ]) {
      expect(source, topic).toMatch(new RegExp(`${topic}[^.;]*${marker.replace('/', '\\/')}`));
    }
  });
});

describe('Aliya madrasa: provisioning and GPA results', () => {
  let app: PrismaClient;
  let db: ReturnType<typeof tenantClient>;

  beforeAll(async () => {
    app = appClient();
    const tenant = await createTenant(app, { instituteTypeKey: 'ALIYA', modules: ['EXAMS'] });
    db = tenantClient(app, tenant.id);
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('copies the labels, the GPA scheme, the groups and the classes with Arabic names', async () => {
    const labels = Object.fromEntries(
      (await db.tenantLabel.findMany()).map((l) => [l.key, [l.valueBn, l.valueEn]]),
    );
    expect(labels['class_level']).toEqual(['শ্রেণি', 'Class']);
    expect(labels['subject']).toEqual(['বিষয়', 'Subject']);
    expect(labels['study_group']).toEqual(['বিভাগ', 'Group']);

    const aliya = await app.instituteType.findUniqueOrThrow({ where: { key: 'ALIYA' } });
    expect(aliya).toMatchObject({ defaultTheme: 'MADRASA', showHijri: true, defaultLocale: 'bn' });

    const scheme = await db.gradingScheme.findFirstOrThrow({
      where: { isDefault: true },
      include: { bands: { orderBy: { minPercent: 'desc' } } },
    });
    expect(scheme.defaultResultMode).toBeNull();
    expect(scheme.optionalBonusAbove?.toNumber()).toBe(2);
    expect(scheme.gpaMax.toNumber()).toBe(5);
    expect(
      scheme.bands.map((b) => [b.letter, b.minPercent.toNumber(), b.gradePoint.toNumber()]),
    ).toEqual([
      ['A+', 80, 5],
      ['A', 70, 4],
      ['A-', 60, 3.5],
      ['B', 50, 3],
      ['C', 40, 2],
      ['D', 33, 1],
      ['F', 0, 0],
    ]);

    expect(
      (await db.studyGroup.findMany({ orderBy: { sortOrder: 'asc' } })).map((g) => g.code),
    ).toEqual(['SCIENCE', 'HUMANITIES']);
    const classes = await db.classLevel.findMany({ orderBy: { sortOrder: 'asc' } });
    expect(classes.map((c) => c.code)).toEqual(ALL_CLASSES);
    expect(classes.every((c) => c.nameAr && ARABIC_LETTER.test(c.nameAr))).toBe(true);
  });

  it('copies Dakhil 10’s subjects: groups, the pool, Arabic’s two papers and combined mark', async () => {
    const subjects = await db.subject.findMany({
      where: { classLevel: { code: 'CLASS_10' } },
      orderBy: { sortOrder: 'asc' },
      include: {
        components: { orderBy: { sortOrder: 'asc' } },
        passGroups: true,
        studyGroup: true,
      },
    });
    const byCode = new Map(subjects.map((s) => [s.code, s]));
    const arb = byCode.get('ARB')!;
    expect(arb).toMatchObject({ nameBn: 'আরবি', nameAr: 'اللغة العربية', passRule: 'COMBINED' });
    expect(arb.components.map((c) => [c.key, c.kind, c.fullMarks, c.passMarks])).toEqual([
      ['P1', 'WRITTEN', 100, null],
      ['P2', 'WRITTEN', 100, null],
    ]);
    expect(arb.passGroups.map((g) => [g.kind, g.passMarks])).toEqual([['WRITTEN', 66]]);
    expect(byCode.get('HADITH')).toMatchObject({ nameBn: 'হাদিস শরিফ', nameAr: 'الحديث الشريف' });
    expect(byCode.get('BIO')).toMatchObject({ isOptional: true, studyGroup: { code: 'SCIENCE' } });
    expect(byCode.get('HMATH')).toMatchObject({
      isOptional: true,
      studyGroup: { code: 'SCIENCE' },
    });
    expect(byCode.get('ISLAMIC_HISTORY')).toMatchObject({
      nameAr: 'التاريخ الإسلامي',
      isOptional: false,
      studyGroup: { code: 'HUMANITIES' },
    });
    expect(byCode.get('QURAN_TAJWEED')).toMatchObject({ studyGroupId: null, isOptional: false });
    // Alim has its subjects but no default parts.
    const alim = await db.subject.findMany({
      where: { classLevel: { code: 'ALIM_1' } },
      include: { components: true },
    });
    expect(alim.length).toBe(14);
    expect(alim.every((s) => s.components.length === 0)).toBe(true);
  });

  it('gives GPA results for a Dakhil 10 class, the 4th subject and Arabic’s papers together', async () => {
    const scheme = await db.gradingScheme.findFirstOrThrow({
      where: { isDefault: true },
      include: { bands: true },
    });
    const bands: GradeBand[] = scheme.bands.map((b) => ({
      minPercent: b.minPercent.toNumber(),
      letter: b.letter,
      gradePoint: b.gradePoint.toNumber(),
    }));
    const groups = new Map((await db.studyGroup.findMany()).map((g) => [g.code, g.id]));
    const subjects = await db.subject.findMany({
      where: { classLevel: { code: 'CLASS_10' } },
      orderBy: { sortOrder: 'asc' },
      include: { components: { orderBy: { sortOrder: 'asc' } }, passGroups: true },
    });
    const idOf = new Map(subjects.map((s) => [s.code, s.id]));
    const codeOf = new Map(subjects.map((s) => [s.id, s.code]));
    const classSubjects: ClassSubjectInput[] = subjects.map((s) => ({
      examSubjectId: s.id,
      subjectId: s.id,
      studyGroupId: s.studyGroupId,
      isElective: s.isOptional,
      passRule: s.passRule,
      components: s.components.map((c) => ({
        key: c.key,
        kind: c.kind,
        fullMarks: c.fullMarks,
        passMarks: c.passMarks,
      })),
      passGroups: s.passGroups.map((g) => ({ kind: g.kind, passMarks: g.passMarks })),
    }));

    // Six students of দশম শ্রেণি ক (rolls 1–6), the demo seed's marks.
    const science = groups.get('SCIENCE')!;
    const humanities = groups.get('HUMANITIES')!;
    const pool = (compulsory: string, fourth: string) => [
      { subjectId: idOf.get(compulsory)!, kind: 'COMPULSORY' as const },
      { subjectId: idOf.get(fourth)!, kind: 'OPTIONAL' as const },
    ];
    const candidates = [
      { roll: 1, group: science, choices: pool('BIO', 'HMATH') },
      { roll: 2, group: science, choices: pool('HMATH', 'BIO') },
      { roll: 3, group: science, choices: pool('BIO', 'HMATH') },
      { roll: 4, group: humanities, choices: [] },
      { roll: 5, group: humanities, choices: [] },
      { roll: 6, group: science, choices: pool('BIO', 'HMATH') },
    ].map((c) => ({
      studentId: `student-${c.roll}`,
      sectionId: 'section-10',
      roll: c.roll,
      studyGroupId: c.group,
      choices: c.choices,
    }));
    const share = (roll: number, subject: string, part: string): number => {
      if (roll === 1) return 0.9;
      if (roll === 2) return 0.75;
      // Arabic 1st paper 25 of 100 (under 33), 2nd paper 45: 70 of 200 passes together.
      if (roll === 3) return subject === 'ARB' ? (part === 'P1' ? 0.25 : 0.45) : 0.65;
      if (roll === 4) return 0.6;
      if (roll === 5) return subject === 'HADITH' && part === 'CQ' ? 15 / 70 : 0.7;
      return subject === 'HMATH' ? 0.2 : 0.72;
    };
    const marks = new Map<string, Record<string, MarkEntry>>();
    for (const c of candidates) {
      for (const s of classSubjects) {
        marks.set(
          `${s.examSubjectId}:${c.studentId}`,
          Object.fromEntries(
            s.components.map((p) => [
              p.key,
              {
                scoreH:
                  Math.round(p.fullMarks * share(c.roll, codeOf.get(s.subjectId)!, p.key)) * 100,
                absent: false,
              },
            ]),
          ),
        );
      }
    }

    const results = computeClassResults({
      mode: 'GPA',
      bands,
      roundingMode: scheme.roundingMode,
      rules: {
        gpaMax: scheme.gpaMax.toNumber(),
        optionalBonusAbove: scheme.optionalBonusAbove?.toNumber() ?? null,
        gpaDecimals: scheme.gpaDecimals,
        gpaRounding: scheme.gpaRounding,
        compulsoryFailZero: scheme.compulsoryFailZero,
      },
      meritOrder: ['GPA', 'TOTAL_MARKS', 'ROLL'],
      failedRanking: 'AFTER_PASSED',
      subjects: classSubjects,
      candidates,
      marks,
    });
    expect(results.incomplete).toEqual([]);
    const byRoll = (roll: number) => results.students.find((s) => s.roll === roll)!;
    const subjectOf = (roll: number, code: string) =>
      byRoll(roll).subjects.find((s) => s.subjectId === idOf.get(code));
    const summary = (roll: number) => {
      const r = byRoll(roll).result;
      return [r.gpaH, r.gpaWithoutOptionalH, r.letter, r.passed, byRoll(roll).classPosition];
    };

    // A+ everywhere: 5.00, capped even with the 4th subject's bonus.
    expect(summary(1)).toEqual([500, 500, 'A+', true, 1]);
    expect(subjectOf(1, 'HMATH')?.optional).toBe(true);
    // A everywhere, the 4th subject (Biology, A) adds 4 − 2 = 2 over 11 subjects: 46 ÷ 11 = 4.18.
    expect(summary(2)).toEqual([418, 400, 'A', true, 2]);
    expect(byRoll(2).subjects.filter((s) => !s.optional)).toHaveLength(11);
    // Arabic passes only because both papers are added (70 of 200: D); A- elsewhere, 4th A-:
    // (10 × 3.5 + 1 + 1.5) ÷ 11 = 3.40 (B).
    expect(subjectOf(3, 'ARB')?.result).toMatchObject({ passed: true, letter: 'D', gradePoint: 1 });
    expect(summary(3)).toEqual([340, 327, 'B', true, 5]);
    // Graded paper by paper, the 1st paper (25 of 100) would fail it.
    const arb = classSubjects.find((s) => s.subjectId === idOf.get('ARB'))!;
    const perPaper = subjectResult({
      passRule: 'PER_COMPONENT',
      components: arb.components.map((c) => ({ ...c, passMarks: 33 })),
      passGroups: [],
      marks: marks.get(`${arb.examSubjectId}:student-3`)!,
      bands,
      roundingMode: scheme.roundingMode,
    });
    expect(perPaper.passed).toBe(false);
    // Humanities: never takes the Science group or its pool; A- everywhere, 3.50.
    expect(summary(4)).toEqual([350, 350, 'A-', true, 4]);
    expect(byRoll(4).subjects.map((s) => codeOf.get(s.subjectId))).toEqual([
      'QURAN_TAJWEED',
      'HADITH',
      'ARB',
      'AQAID_FIQH',
      'BAN',
      'ENG',
      'MATH',
      'ICT',
      'ISLAMIC_HISTORY',
      'BGS_HUM',
      'SCI_HUM',
    ]);
    // A failed compulsory subject (Hadith CQ 15 of 70, pass 23): GPA 0, F, ranked last.
    expect(summary(5)).toEqual([0, 0, 'F', false, 6]);
    expect(byRoll(5).result.failedSubjects).toBe(1);
    // A failed 4th subject adds nothing and fails nobody: 4.00 with or without it.
    expect(subjectOf(6, 'HMATH')?.result.passed).toBe(false);
    expect(summary(6)).toEqual([400, 400, 'A', true, 3]);
  });
});
