import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantClient, withTenant, type PrismaClient } from '../src/index.js';
import { INSTITUTE_TYPES } from '../src/reference-data/templates.js';
import { appClient, createTenant, ownerClient } from './helpers.js';

// Madrasa pack 1a (docs/plans/sprint-2-madrasa-phase-1.md): the QAWMI type is template data, its
// results are a DIVISION scheme with named bands, and Arabic names are display-only columns whose
// CHECKs refuse what is not Arabic or only hides text.

describe('madrasa pack 1a: the QAWMI template, Arabic names and division grading', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  describe('a Qawmi madrasa is provisioned from its template', () => {
    it('gets the Jamaat and Kitab labels, the madrasa theme and the division scheme', async () => {
      const tenant = await createTenant(app, { instituteTypeKey: 'QAWMI', modules: ['EXAMS'] });
      const db = tenantClient(app, tenant.id);
      const labels = Object.fromEntries(
        (await db.tenantLabel.findMany()).map((l) => [l.key, [l.valueBn, l.valueEn]]),
      );
      expect(labels['class_level']).toEqual(['জামাত', 'Jamaat']);
      expect(labels['subject']).toEqual(['কিতাব', 'Kitab']);
      expect(labels['student']).toEqual(['শিক্ষার্থী', 'Student']);

      const type = await app.instituteType.findUniqueOrThrow({ where: { key: 'QAWMI' } });
      expect(type.defaultTheme).toBe('MADRASA');
      expect(type.defaultLocale).toBe('bn');

      const scheme = await db.gradingScheme.findFirstOrThrow({
        where: { isDefault: true },
        include: { bands: { orderBy: { minPercent: 'desc' } } },
      });
      expect(scheme.defaultResultMode).toBe('DIVISION');
      expect(scheme.optionalBonusAbove).toBeNull();
      expect(
        scheme.bands.map((b) => [
          b.letter,
          b.nameBn,
          b.nameAr,
          b.minPercent.toNumber(),
          b.maxPercent.toNumber(),
          b.gradePoint.toNumber(),
        ]),
      ).toEqual([
        ['Mumtaz', 'মুমতায', 'ممتاز', 80, 100, 4],
        ['Jayyid Jiddan', 'জায়্যিদ জিদ্দান', 'جيد جدا', 65, 79, 3],
        ['Jayyid', 'জায়্যিদ', 'جيد', 50, 64, 2],
        ['Maqbul', 'মাকবুল', 'مقبول', 33, 49, 1],
        ['Rasib', 'রাসিব', 'راسب', 0, 32, 0],
      ]);
    });

    it('gets the jamaats and their kitabs with Arabic names and WRITTEN 100 / 33 parts', async () => {
      const tenant = await createTenant(app, { instituteTypeKey: 'QAWMI', modules: ['EXAMS'] });
      const db = tenantClient(app, tenant.id);
      const mizan = await db.classLevel.findFirstOrThrow({
        where: { code: 'MIZAN' },
        include: { subjects: { include: { components: true }, orderBy: { sortOrder: 'asc' } } },
      });
      expect(mizan).toMatchObject({ nameBn: 'মীযান', nameEn: 'Mizan', nameAr: 'الميزان' });
      const sarf = mizan.subjects.find((s) => s.code === 'MIZANUS_SARF')!;
      expect(sarf).toMatchObject({ nameBn: 'মীযানুস সরফ', nameAr: 'ميزان الصرف' });
      expect(sarf.components.map((c) => [c.key, c.kind, c.fullMarks, c.passMarks])).toEqual([
        ['WRITTEN', 'WRITTEN', 100, 33],
      ]);
      const codes = (await db.classLevel.findMany({ orderBy: { sortOrder: 'asc' } })).map(
        (c) => c.code,
      );
      // The departments' jamaats in order (build program item 1): Nurani/Maktab, Nazera, Hifz, Kitab.
      expect(codes).toEqual([
        'NURANI_SHISHU',
        'NURANI_1',
        'NURANI_2',
        'NAZERA',
        'HIFZ',
        'CLASS_1',
        'CLASS_2',
        'CLASS_3',
        'CLASS_4',
        'CLASS_5',
        'MIZAN',
        'NAHBEMIR',
        'HIDAYATUN_NAHU',
        'KAFIYA',
        'SHARHE_BEKAYA',
        'JALALAIN',
        'MISHKAT',
        'DAWRAH',
      ]);
      // The Hifz jamaat's Hifz is heard aloud.
      const hifz = await db.subject.findFirstOrThrow({
        where: { code: 'HIFZ', classLevel: { code: 'HIFZ' } },
        include: { components: true },
      });
      expect(hifz.components.map((c) => c.kind)).toEqual(['ORAL']);
      // Every Darse Nizami jamaat and kitab carries an Arabic name.
      const nizami = await db.classLevel.findMany({
        where: { code: { notIn: ['CLASS_1', 'CLASS_2', 'CLASS_3', 'CLASS_4', 'CLASS_5'] } },
        include: { subjects: true },
      });
      for (const c of nizami) {
        expect(c.nameAr, c.code).toMatch(/[؀-ۿ]/);
        for (const s of c.subjects) {
          if (!['BAN', 'ENG', 'MATH'].includes(s.code)) {
            expect(s.nameAr, `${c.code}/${s.code}`).toMatch(/[؀-ۿ]/);
          }
        }
      }
    });

    it('a school keeps its template, with the new subject label added', async () => {
      const tenant = await createTenant(app);
      const db = tenantClient(app, tenant.id);
      const subject = await db.tenantLabel.findFirstOrThrow({ where: { key: 'subject' } });
      expect([subject.valueBn, subject.valueEn]).toEqual(['বিষয়', 'Subject']);
      const scheme = await db.gradingScheme.findFirstOrThrow({
        where: { isDefault: true },
        include: { bands: true },
      });
      expect(scheme.defaultResultMode).toBeNull();
      expect(scheme.bands.every((b) => b.nameBn === null && b.nameAr === null)).toBe(true);
      expect(await db.classLevel.count({ where: { nameAr: { not: null } } })).toBe(0);
    });

    it('the Qawmi defaults are marked "verify against a real Befaq marksheet" (the owner)', () => {
      const source = readFileSync(
        path.resolve(import.meta.dirname, '../src/reference-data/templates.ts'),
        'utf8',
      )
        .toLowerCase()
        // Comments wrap: join their lines.
        .replace(/\s*(\/\/|\*)\s*/g, ' ')
        .replace(/\s+/g, ' ');
      // The division scheme's comment, the Qawmi classes' comment and the two part helpers.
      expect(
        source.split('verify against a real befaq marksheet').length - 1,
      ).toBeGreaterThanOrEqual(4);
    });

    it('every type has a subject label and unique subject codes per class', () => {
      for (const type of INSTITUTE_TYPES) {
        expect(type.labels['subject'], type.key).toBeDefined();
        for (const c of type.classLevels) {
          const codes = c.subjects.map((s) => s.code);
          expect(new Set(codes).size, `${type.key}/${c.code}`).toBe(codes.length);
        }
      }
    });
  });

  describe('the CHECKs (as the app role in an institute)', () => {
    let tenantId: string;
    let classLevelId: string;
    let subjectId: string;
    let schemeId: string;

    beforeAll(async () => {
      const tenant = await createTenant(app);
      tenantId = tenant.id;
      const db = tenantClient(app, tenantId);
      const c = await db.classLevel.findFirstOrThrow({ include: { subjects: true } });
      classLevelId = c.id;
      subjectId = c.subjects[0]!.id;
      schemeId = (await db.gradingScheme.findFirstOrThrow({ where: { isDefault: true } })).id;
    });

    const setClassAr = (nameAr: string | null) =>
      withTenant(app, tenantId, (tx) =>
        tx.classLevel.update({ where: { id: classLevelId }, data: { nameAr } }),
      );
    const setSubjectAr = (nameAr: string | null) =>
      withTenant(app, tenantId, (tx) =>
        tx.subject.update({ where: { id: subjectId }, data: { nameAr } }),
      );

    it('an Arabic name is stored, and cleared again', async () => {
      await expect(setClassAr('الصف السادس')).resolves.toMatchObject({ nameAr: 'الصف السادس' });
      await expect(setSubjectAr('ميزان الصرف')).resolves.toMatchObject({ nameAr: 'ميزان الصرف' });
      await expect(setClassAr(null)).resolves.toMatchObject({ nameAr: null });
    });

    it('refuses a name with no Arabic letter, a bidi override, a control, or 121 characters', async () => {
      for (const bad of ['Mizan', 'মীযান', 'ميزان‮', 'ميزان\u0007', '', 'م'.repeat(121)]) {
        await expect(setClassAr(bad), JSON.stringify(bad)).rejects.toThrow();
        await expect(setSubjectAr(bad), JSON.stringify(bad)).rejects.toThrow();
      }
      await expect(setClassAr('م'.repeat(120))).resolves.toBeTruthy();
    });

    it('refuses a name without a letter, and format or separator characters (review of #47)', async () => {
      const bad = [
        '؜', // the Arabic letter mark alone
        '١٢٣', // Arabic digits only
        '؟،', // punctuation only
        'ـــ', // tatweel only
        '﻿', // a byte order mark alone
        'ميزان‏',
        'ميزان‎',
        'ميزان؜',
        'ميزان​',
        'مي‍زان',
        '﻿ميزان',
        'ميزان ',
        'ميزان ',
        'ميزان­',
      ];
      for (const value of bad) {
        const label = JSON.stringify(value);
        await expect(setClassAr(value), label).rejects.toThrow();
        await expect(setSubjectAr(value), label).rejects.toThrow();
      }
      await expect(setSubjectAr('پنج گنج')).resolves.toMatchObject({ nameAr: 'پنج گنج' });
      await expect(setClassAr('الصف ٥')).resolves.toMatchObject({ nameAr: 'الصف ٥' });
    });

    it("a scheme's default mode is GPA or DIVISION, never MARKS", async () => {
      const setMode = (mode: 'GPA' | 'MARKS' | 'DIVISION' | null) =>
        withTenant(app, tenantId, (tx) =>
          tx.gradingScheme.update({ where: { id: schemeId }, data: { defaultResultMode: mode } }),
        );
      await expect(setMode('DIVISION')).resolves.toMatchObject({ defaultResultMode: 'DIVISION' });
      await expect(setMode('MARKS')).rejects.toThrow();
      await expect(setMode(null)).resolves.toMatchObject({ defaultResultMode: null });
    });

    it('band names: at most 40 characters, no bidi formatting, an Arabic name in Arabic', async () => {
      const band = await withTenant(app, tenantId, (tx) =>
        tx.gradeBand.findFirstOrThrow({ where: { gradingSchemeId: schemeId } }),
      );
      const setNames = (data: { nameBn?: string; nameEn?: string; nameAr?: string }) =>
        withTenant(app, tenantId, (tx) => tx.gradeBand.update({ where: { id: band.id }, data }));
      await expect(setNames({ nameBn: 'মুমতায', nameAr: 'ممتاز' })).resolves.toBeTruthy();
      await expect(setNames({ nameAr: 'Mumtaz' })).rejects.toThrow();
      await expect(setNames({ nameEn: 'x'.repeat(41) })).rejects.toThrow();
      await expect(setNames({ nameBn: 'মুম⁦তায' })).rejects.toThrow();
      // Review of #47: an Arabic band name needs a letter; no format or separator characters.
      for (const nameAr of ['؜', '١', 'ممتاز‏', 'ممتاز​', 'ممتاز ', '﻿']) {
        await expect(setNames({ nameAr }), JSON.stringify(nameAr)).rejects.toThrow();
      }
      for (const nameBn of ['মুমতায‎', 'মুমতায ', '﻿মুমতায']) {
        await expect(setNames({ nameBn }), JSON.stringify(nameBn)).rejects.toThrow();
      }
      // Bangla keeps its joiners (র‍্যাব).
      await expect(setNames({ nameBn: 'র‍্যাব' })).resolves.toBeTruthy();
    });

    it('an exam may be in DIVISION mode', async () => {
      const exam = await withTenant(app, tenantId, async (tx) => {
        const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
        return tx.exam.create({
          data: {
            tenantId,
            academicYearId: year.id,
            kind: 'ANNUAL',
            nameBn: 'বার্ষিক',
            nameEn: 'Annual',
            startsOn: year.startDate,
            endsOn: year.startDate,
            resultMode: 'DIVISION',
            meritOrder: ['TOTAL_MARKS', 'ROLL'],
            failedRanking: 'AFTER_PASSED',
          },
        });
      });
      expect(exam.resultMode).toBe('DIVISION');
    });

    it('the template tables refuse a non-Arabic name too (as the owner)', async () => {
      await expect(
        owner.$executeRaw`UPDATE template_class_levels SET name_ar = 'Mizan' WHERE code = 'MIZAN'`,
      ).rejects.toThrow();
      await expect(
        owner.$executeRaw`UPDATE template_subjects SET name_ar = 'x' WHERE code = 'MIZANUS_SARF'`,
      ).rejects.toThrow();
    });
  });
});
