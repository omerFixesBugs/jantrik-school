import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// The Hifz register (build program item 5, docs/plans/hifz-register.md): forced RLS on
// hifz_lesson_prompts, hifz_tilawat_records, hifz_shabina_weeks and hifz_settings in two
// institutes, the grants (no DELETE, UPDATE by column), one row per lesson / student and day /
// student and week / institute, the composite keys and the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const FK = /Foreign key constraint/i;
const UNIQUE = /Unique constraint/i;

interface Madrasa {
  tenantId: string;
  sectionId: string;
  studentId: string;
  userId: string;
}

describe('Hifz register RLS', () => {
  let app: PrismaClient;
  let a: Madrasa;
  let b: Madrasa;

  /** A Qawmi madrasa with HIFZ: a halaqa of the Hifz jamaat, a student and its ustad. */
  const madrasa = async (): Promise<Madrasa> => {
    const t = await createTenant(app, { instituteTypeKey: 'QAWMI', modules: ['HIFZ'] });
    return withTenant(app, t.id, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const hifz = await tx.classLevel.findFirstOrThrow({ where: { code: 'HIFZ' } });
      const section = await tx.section.create({
        data: { tenantId: t.id, academicYearId: year.id, classLevelId: hifz.id, name: 'ক' },
      });
      const student = await tx.student.create({
        data: { tenantId: t.id, studentCode: `H-${randomUUID().slice(0, 6)}`, nameEn: 'Hafiz' },
      });
      await tx.enrolment.create({
        data: {
          tenantId: t.id,
          studentId: student.id,
          academicYearId: year.id,
          classLevelId: hifz.id,
          sectionId: section.id,
          roll: 1,
        },
      });
      const [user] = await tx.$queryRaw<{ id: string }[]>`
        SELECT app_find_or_create_user(${randomPhone()}, 'Ustad', NULL)::text AS id`;
      await tx.membership.create({ data: { tenantId: t.id, userId: user!.id, role: 'TEACHER' } });
      return { tenantId: t.id, sectionId: section.id, studentId: student.id, userId: user!.id };
    });
  };

  let day = 0;
  /** A fresh date each call, so rows never meet the one-a-day keys by accident. */
  const nextDate = () => new Date(Date.UTC(2026, 0, 1 + day++));
  let week = 0;
  /** A fresh Saturday each call (3 January 2026 is a Saturday). */
  const nextSaturday = () => new Date(Date.UTC(2026, 0, 3 + 7 * week++));

  const addLesson = (m: Madrasa) =>
    withTenant(app, m.tenantId, (tx) =>
      tx.hifzLesson.create({
        data: {
          tenantId: m.tenantId,
          studentId: m.studentId,
          sectionId: m.sectionId,
          lessonDate: nextDate(),
          kind: 'SABAQ',
          paraFrom: 1,
          pageFrom: 1,
          paraTo: 1,
          pageTo: 2,
          quality: 'GOOD',
          heardById: m.userId,
          lastSubmissionId: randomUUID(),
        },
      }),
    );
  const addPrompt = (m: Madrasa, lessonId: string, lokma = 2) =>
    withTenant(app, m.tenantId, (tx) =>
      tx.hifzLessonPrompt.create({ data: { tenantId: m.tenantId, lessonId, lokma } }),
    );
  const tilawatData = (
    m: Madrasa,
    over: Partial<Prisma.HifzTilawatRecordUncheckedCreateInput> = {},
  ): Prisma.HifzTilawatRecordUncheckedCreateInput => ({
    tenantId: m.tenantId,
    studentId: m.studentId,
    sectionId: m.sectionId,
    recordDate: nextDate(),
    paraFrom: 1,
    paraTo: 3,
    remark: 'মনোযোগী',
    recordedById: m.userId,
    lastSubmissionId: randomUUID(),
    ...over,
  });
  const addTilawat = (
    m: Madrasa,
    over: Partial<Prisma.HifzTilawatRecordUncheckedCreateInput> = {},
  ) =>
    withTenant(app, m.tenantId, (tx) =>
      tx.hifzTilawatRecord.create({ data: tilawatData(m, over) }),
    );
  const shabinaData = (
    m: Madrasa,
    over: Partial<Prisma.HifzShabinaWeekUncheckedCreateInput> = {},
  ): Prisma.HifzShabinaWeekUncheckedCreateInput => ({
    tenantId: m.tenantId,
    studentId: m.studentId,
    sectionId: m.sectionId,
    weekStart: nextSaturday(),
    parasSet: 5,
    parasRecited: 4,
    lokma: 3,
    mistakes: 6,
    recordedById: m.userId,
    lastSubmissionId: randomUUID(),
    ...over,
  });
  const addShabina = (m: Madrasa, over: Partial<Prisma.HifzShabinaWeekUncheckedCreateInput> = {}) =>
    withTenant(app, m.tenantId, (tx) => tx.hifzShabinaWeek.create({ data: shabinaData(m, over) }));
  const addSettings = (m: Madrasa) =>
    withTenant(app, m.tenantId, (tx) =>
      tx.hifzSettings.create({
        data: { tenantId: m.tenantId, guardianView: false, updatedById: m.userId },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = await madrasa();
    b = await madrasa();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('no context sees nothing', async () => {
    const lesson = await addLesson(a);
    await addPrompt(a, lesson.id);
    await addTilawat(a);
    await addShabina(a);
    await addSettings(a);
    expect(await app.hifzLessonPrompt.findMany()).toEqual([]);
    expect(await app.hifzTilawatRecord.findMany()).toEqual([]);
    expect(await app.hifzShabinaWeek.findMany()).toEqual([]);
    expect(await app.hifzSettings.findMany()).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's rows", async () => {
    const lesson = await addLesson(a);
    await addPrompt(a, lesson.id);
    await addTilawat(a);
    await addShabina(a);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.hifzLessonPrompt.findMany()).toEqual([]);
      expect(await tx.hifzTilawatRecord.findMany()).toEqual([]);
      expect(await tx.hifzShabinaWeek.findMany()).toEqual([]);
      expect(await tx.hifzSettings.findMany()).toEqual([]);
      expect((await tx.hifzLessonPrompt.updateMany({ data: { lokma: 9 } })).count).toBe(0);
      expect((await tx.hifzTilawatRecord.updateMany({ data: { remark: 'x' } })).count).toBe(0);
      expect((await tx.hifzShabinaWeek.updateMany({ data: { lokma: 9 } })).count).toBe(0);
      expect((await tx.hifzSettings.updateMany({ data: { guardianView: true } })).count).toBe(0);
    });
    // Rows for institute A written while in B: refused by the policy.
    const RLS = /row-level security/i;
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.hifzTilawatRecord.create({ data: tilawatData(a) })),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.hifzShabinaWeek.create({ data: shabinaData(a) })),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.hifzLessonPrompt.create({
          data: { tenantId: a.tenantId, lessonId: lesson.id, lokma: 1 },
        }),
      ),
    ).rejects.toThrow(RLS);
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.hifzSettings.create({ data: { tenantId: a.tenantId, guardianView: false } }),
      ),
    ).rejects.toThrow(RLS);
    // B's own rows naming A's lesson, student or section: the composite keys find nothing.
    await expect(addPrompt(b, lesson.id)).rejects.toThrow(FK);
    await expect(addTilawat(b, { studentId: a.studentId })).rejects.toThrow(FK);
    await expect(addTilawat(b, { sectionId: a.sectionId })).rejects.toThrow(FK);
    await expect(addShabina(b, { studentId: a.studentId })).rejects.toThrow(FK);
    await expect(addShabina(b, { sectionId: a.sectionId })).rejects.toThrow(FK);
  });

  it('one lokma row per lesson, one tilawat per student and day, one shabina per week, one settings row', async () => {
    const lesson = await addLesson(a);
    await addPrompt(a, lesson.id);
    await expect(addPrompt(a, lesson.id, 3)).rejects.toThrow(UNIQUE);
    const date = nextDate();
    await addTilawat(a, { recordDate: date });
    // A cleared record is still the day's row.
    await expect(
      addTilawat(a, { recordDate: date, paraFrom: null, paraTo: null, remark: null }),
    ).rejects.toThrow(UNIQUE);
    const saturday = nextSaturday();
    await addShabina(a, { weekStart: saturday });
    await expect(
      addShabina(a, { weekStart: saturday, parasSet: 0, parasRecited: 0 }),
    ).rejects.toThrow(UNIQUE);
    await addSettings(b);
    await expect(addSettings(b)).rejects.toThrow(UNIQUE);
  });

  it('no DELETE; a row keeps its lesson, student, halaqa, day or week', async () => {
    const lesson = await addLesson(a);
    await addPrompt(a, lesson.id);
    await addTilawat(a);
    await addShabina(a);
    for (const sql of [
      'DELETE FROM hifz_lesson_prompts',
      'DELETE FROM hifz_tilawat_records',
      'DELETE FROM hifz_shabina_weeks',
      'DELETE FROM hifz_settings',
      'UPDATE hifz_lesson_prompts SET lesson_id = lesson_id',
      'UPDATE hifz_lesson_prompts SET tenant_id = tenant_id',
      'UPDATE hifz_tilawat_records SET student_id = student_id',
      'UPDATE hifz_tilawat_records SET section_id = section_id',
      'UPDATE hifz_tilawat_records SET record_date = record_date',
      'UPDATE hifz_tilawat_records SET tenant_id = tenant_id',
      'UPDATE hifz_shabina_weeks SET student_id = student_id',
      'UPDATE hifz_shabina_weeks SET section_id = section_id',
      'UPDATE hifz_shabina_weeks SET week_start = week_start',
      'UPDATE hifz_shabina_weeks SET tenant_id = tenant_id',
      'UPDATE hifz_settings SET tenant_id = tenant_id',
    ]) {
      await expect(
        withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
    // What a save, a clear or a switch changes is writable.
    await withTenant(app, a.tenantId, async (tx) => {
      await tx.$executeRaw`UPDATE hifz_lesson_prompts SET lokma = 0, updated_at = now()`;
      await tx.$executeRaw`UPDATE hifz_tilawat_records SET para_from = NULL, page_from = NULL,
        para_to = NULL, page_to = NULL, remark = NULL, recorded_by_id = recorded_by_id,
        version = version + 1, last_submission_id = gen_random_uuid(), updated_at = now()`;
      await tx.$executeRaw`UPDATE hifz_shabina_weeks SET paras_set = 0, paras_recited = 0,
        lokma = 0, mistakes = 0, remark = NULL, recorded_by_id = recorded_by_id,
        version = version + 1, last_submission_id = gen_random_uuid(), updated_at = now()`;
      await tx.$executeRaw`UPDATE hifz_settings SET guardian_view = true,
        updated_by_id = updated_by_id, updated_at = now()`;
    });
  });

  it('the CHECKs', async () => {
    const lesson = await addLesson(a);
    await expect(addPrompt(a, lesson.id, 100)).rejects.toThrow(/hifz_lesson_prompts_lokma/);
    await expect(addPrompt(a, lesson.id, -1)).rejects.toThrow(/hifz_lesson_prompts_lokma/);

    const span: [string, Partial<Prisma.HifzTilawatRecordUncheckedCreateInput>][] = [
      ['a para without its end', { paraFrom: 2, paraTo: null }],
      ['a page without paras', { paraFrom: null, paraTo: null, pageFrom: 3 }],
      ['para 31', { paraFrom: 1, paraTo: 31 }],
      ['page 31', { paraFrom: 1, pageFrom: 31, paraTo: 2 }],
      ['backwards', { paraFrom: 5, paraTo: 3 }],
      ['backwards in a para', { paraFrom: 5, pageFrom: 9, paraTo: 5, pageTo: 2 }],
    ];
    for (const [why, over] of span) {
      await expect(addTilawat(a, over), why).rejects.toThrow(/hifz_tilawat_records_span/);
    }
    await expect(addTilawat(a, { remark: '' })).rejects.toThrow(/hifz_tilawat_records_remark/);
    await expect(addTilawat(a, { remark: 'x'.repeat(301) })).rejects.toThrow(
      /hifz_tilawat_records_remark/,
    );
    await expect(addTilawat(a, { version: 0 })).rejects.toThrow(/hifz_tilawat_records_version/);
    // Whole paras, a part of one, and a remark alone are all fine.
    await addTilawat(a, { paraFrom: 12, pageFrom: 3, paraTo: 12, pageTo: 9 });
    await addTilawat(a, { paraFrom: null, paraTo: null, remark: 'আজ অসুস্থ' });

    await expect(addShabina(a, { weekStart: new Date(Date.UTC(2026, 0, 4)) })).rejects.toThrow(
      /hifz_shabina_weeks_saturday/,
    );
    await expect(addShabina(a, { parasSet: 3, parasRecited: 4 })).rejects.toThrow(
      /hifz_shabina_weeks_paras/,
    );
    await expect(addShabina(a, { parasSet: 31, parasRecited: 0 })).rejects.toThrow(
      /hifz_shabina_weeks_paras/,
    );
    await expect(addShabina(a, { lokma: 1000 })).rejects.toThrow(/hifz_shabina_weeks_counts/);
    await expect(addShabina(a, { mistakes: -1 })).rejects.toThrow(/hifz_shabina_weeks_counts/);
    await expect(addShabina(a, { remark: '' })).rejects.toThrow(/hifz_shabina_weeks_remark/);
    await expect(addShabina(a, { version: 0 })).rejects.toThrow(/hifz_shabina_weeks_version/);
    // No shabina that week.
    await addShabina(a, { parasSet: 0, parasRecited: 0, lokma: 0, mistakes: 0 });
  });
});
