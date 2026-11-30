import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import type { Prisma } from '../src/generated/prisma/client.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// The Hifz tracker (madrasa pack 1b, docs/hifz.md): forced RLS on hifz_lessons and
// hifz_para_status in two institutes, the grants (no DELETE, UPDATE by column), one live lesson per
// student, day and kind, the composite keys and the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;

interface Halaqa {
  tenantId: string;
  sectionId: string;
  studentId: string;
  userId: string;
}

describe('Hifz RLS', () => {
  let app: PrismaClient;
  let a: Halaqa;
  let b: Halaqa;

  /** A Qawmi madrasa (its Hifzul Quran class tracks Hifz) with a halaqa, a student and an ustad. */
  const madrasa = async (): Promise<Halaqa> => {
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
  /** A fresh date each call, so lessons never meet the one-live-lesson index by accident. */
  const nextDate = () => new Date(Date.UTC(2026, 0, 1 + day++));

  const lessonData = (
    h: Halaqa,
    over: Partial<Prisma.HifzLessonUncheckedCreateInput> = {},
  ): Prisma.HifzLessonUncheckedCreateInput => ({
    tenantId: h.tenantId,
    studentId: h.studentId,
    sectionId: h.sectionId,
    lessonDate: nextDate(),
    kind: 'SABAQ',
    paraFrom: 7,
    pageFrom: 12,
    paraTo: 7,
    pageTo: 13,
    quality: 'GOOD',
    heardById: h.userId,
    lastSubmissionId: randomUUID(),
    ...over,
  });
  const addLesson = (h: Halaqa, over: Partial<Prisma.HifzLessonUncheckedCreateInput> = {}) =>
    withTenant(app, h.tenantId, (tx) => tx.hifzLesson.create({ data: lessonData(h, over) }));

  beforeAll(async () => {
    app = appClient();
    a = await madrasa();
    b = await madrasa();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('the Qawmi Hifzul Quran class tracks Hifz; other classes and types do not', async () => {
    const classes = await withTenant(app, a.tenantId, (tx) =>
      tx.classLevel.findMany({ select: { code: true, tracksHifz: true } }),
    );
    expect(classes.filter((c) => c.tracksHifz).map((c) => c.code)).toEqual(['HIFZ']);
    const school = await createTenant(app);
    const schoolClasses = await withTenant(app, school.id, (tx) =>
      tx.classLevel.findMany({ where: { tracksHifz: true } }),
    );
    expect(schoolClasses).toEqual([]);
  });

  it("another institute sees, changes and writes none of A's lessons or para states", async () => {
    const lesson = await addLesson(a);
    await withTenant(app, a.tenantId, (tx) =>
      tx.hifzParaStatus.create({
        data: {
          tenantId: a.tenantId,
          studentId: a.studentId,
          para: 1,
          state: 'IN_PROGRESS',
          updatedById: a.userId,
        },
      }),
    );
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.hifzLesson.findMany()).toEqual([]);
      expect(await tx.hifzParaStatus.findMany()).toEqual([]);
      expect((await tx.hifzLesson.updateMany({ data: { mistakes: 5 } })).count).toBe(0);
      expect((await tx.hifzParaStatus.updateMany({ data: { weak: true } })).count).toBe(0);
    });
    // A row for institute A written while in B: refused by the policy.
    await expect(
      withTenant(app, b.tenantId, (tx) => tx.hifzLesson.create({ data: lessonData(a) })),
    ).rejects.toThrow();
    // B's own row naming A's student or section: the composite keys find nothing in B.
    await expect(addLesson(b, { studentId: a.studentId })).rejects.toThrow();
    await expect(addLesson(b, { sectionId: a.sectionId })).rejects.toThrow();
    // A para state of B naming A's lesson as the sabaq that completed it.
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.hifzParaStatus.create({
          data: {
            tenantId: b.tenantId,
            studentId: b.studentId,
            para: 7,
            state: 'MEMORIZED',
            memorizedOn: new Date('2026-01-02'),
            completedByLessonId: lesson.id,
            updatedById: b.userId,
          },
        }),
      ),
    ).rejects.toThrow();
  });

  it('no DELETE; a lesson keeps its student, halaqa, day and kind; a para state its para', async () => {
    await addLesson(a);
    for (const sql of [
      'DELETE FROM hifz_lessons',
      'DELETE FROM hifz_para_status',
      'UPDATE hifz_lessons SET student_id = student_id',
      'UPDATE hifz_lessons SET section_id = section_id',
      'UPDATE hifz_lessons SET lesson_date = lesson_date',
      'UPDATE hifz_lessons SET kind = kind',
      'UPDATE hifz_lessons SET tenant_id = tenant_id',
      'UPDATE hifz_para_status SET para = para',
      'UPDATE hifz_para_status SET student_id = student_id',
    ]) {
      await expect(withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(sql))).rejects.toThrow(
        DENIED,
      );
    }
    // The columns a correction or a void changes are writable.
    await withTenant(
      app,
      a.tenantId,
      (tx) => tx.$executeRaw`UPDATE hifz_lessons SET mistakes = 1, version = version + 1,
        updated_at = now()`,
    );
  });

  it('one live lesson per student, day and kind; a voided one can be heard again', async () => {
    const date = nextDate();
    const first = await addLesson(a, { lessonDate: date });
    await expect(addLesson(a, { lessonDate: date })).rejects.toThrow(/Unique constraint/i);
    // Another kind on the same day is a lesson of its own.
    await addLesson(a, { lessonDate: date, kind: 'SABQI', pageFrom: 1, pageTo: 11 });
    await withTenant(app, a.tenantId, (tx) =>
      tx.hifzLesson.update({
        where: { id: first.id },
        data: {
          status: 'VOID',
          voidedAt: new Date(),
          voidedById: a.userId,
          voidReason: 'wrong student',
        },
      }),
    );
    await addLesson(a, { lessonDate: date });
    const rows = await withTenant(app, a.tenantId, (tx) =>
      tx.hifzLesson.findMany({ where: { lessonDate: date, kind: 'SABAQ' } }),
    );
    expect(rows.map((r) => r.status).sort()).toEqual(['ACTIVE', 'VOID']);
  });

  it('the lesson CHECKs', async () => {
    const bad: [string, Partial<Prisma.HifzLessonUncheckedCreateInput>][] = [
      ['para 0', { paraFrom: 0 }],
      ['para 31', { paraTo: 31 }],
      ['page 31', { pageTo: 31 }],
      ['page 0', { pageFrom: 0 }],
      ['end before start (page)', { pageFrom: 13, pageTo: 12 }],
      ['end before start (para)', { kind: 'SABQI', paraFrom: 8, paraTo: 7 }],
      ['a sabaq over three paras', { paraFrom: 7, paraTo: 9, pageTo: 1 }],
      ['a sabaq without pages', { pageFrom: null, pageTo: null }],
      ['completes a para, not a sabaq', { kind: 'SABQI', completesPara: true }],
      ['601 lines', { lines: 601 }],
      ['0 lines', { lines: 0 }],
      ['100 mistakes', { mistakes: 100 }],
      ['negative stumbles', { stumbles: -1 }],
      ['a 301-character note', { note: 'x'.repeat(301) }],
      ['an empty note', { note: '' }],
      ['version 0', { version: 0 }],
      ['void without who', { status: 'VOID', voidedAt: new Date(), voidReason: 'mistake' }],
      ['void without a reason', { status: 'VOID', voidedAt: new Date(), voidedById: a.userId }],
      [
        'void with a blank reason',
        { status: 'VOID', voidedAt: new Date(), voidedById: a.userId, voidReason: '  ' },
      ],
      ['active with a void reason', { voidReason: 'mistake' }],
    ];
    for (const [name, over] of bad) {
      await expect(addLesson(a, over), name).rejects.toThrow(/check constraint/i);
    }
    // Whole paras (amukhta) and a sabaq crossing one para end are fine.
    await addLesson(a, { kind: 'AMUKHTA', paraFrom: 1, pageFrom: null, paraTo: 5, pageTo: null });
    await addLesson(a, { paraFrom: 7, pageFrom: 20, paraTo: 8, pageTo: 1, completesPara: true });
  });

  it('the para state CHECKs and one row per student and para', async () => {
    const add = (data: Partial<Prisma.HifzParaStatusUncheckedCreateInput>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.hifzParaStatus.create({
          data: {
            tenantId: a.tenantId,
            studentId: a.studentId,
            para: 20,
            state: 'IN_PROGRESS',
            updatedById: a.userId,
            ...data,
          },
        }),
      );
    const lesson = await addLesson(a, { completesPara: true });
    for (const [name, data] of [
      ['para 0', { para: 0 }],
      ['para 31', { para: 31 }],
      ['memorised without a date', { state: 'MEMORIZED' }],
      ['in progress with a date', { memorizedOn: new Date('2026-02-01') }],
      ['not memorised, naming its sabaq', { completedByLessonId: lesson.id }],
    ] as const) {
      await expect(add(data), name).rejects.toThrow(/check constraint/i);
    }
    await add({
      para: 21,
      state: 'MEMORIZED',
      memorizedOn: new Date('2026-02-01'),
      completedByLessonId: lesson.id,
    });
    await add({ para: 22 });
    await expect(add({ para: 22 })).rejects.toThrow(/Unique constraint/i);
    await add({ para: 23, state: 'NOT_STARTED' });
  });

  it('the state set by hand: its date exactly when MEMORIZED, never beside a completing sabaq (review 1)', async () => {
    const add = (data: Record<string, unknown>) =>
      withTenant(app, a.tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO hifz_para_status (id, tenant_id, student_id, para, state, memorized_on,
             hand_state, hand_memorized_on, completed_by_lesson_id, updated_by_id)
           VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3, $4::hifz_para_state, $5::date,
             $6::hifz_para_state, $7::date, $8::uuid, $9::uuid)`,
          a.tenantId,
          a.studentId,
          data['para'],
          data['state'] ?? 'MEMORIZED',
          data['memorizedOn'] ?? '2026-02-01',
          data['handState'] ?? null,
          data['handMemorizedOn'] ?? null,
          data['lessonId'] ?? null,
          a.userId,
        ),
      );
    const lesson = await addLesson(a, { paraFrom: 10, paraTo: 10, completesPara: true });
    for (const [name, data] of [
      ['memorised by hand without its date', { para: 10, handState: 'MEMORIZED' }],
      [
        'a hand date when not memorised by hand',
        { para: 11, handState: 'IN_PROGRESS', handMemorizedOn: '2026-01-01' },
      ],
      ['a hand date with no hand state', { para: 12, handMemorizedOn: '2026-01-01' }],
      [
        'memorised by hand and by a sabaq',
        { para: 13, handState: 'MEMORIZED', handMemorizedOn: '2026-01-01', lessonId: lesson.id },
      ],
    ] as const) {
      await expect(add(data), name).rejects.toThrow(/check constraint/i);
    }
    await add({ para: 14, handState: 'MEMORIZED', handMemorizedOn: '2026-01-01' });
    await add({ para: 15, handState: 'IN_PROGRESS', lessonId: lesson.id });
  });

  it("a para state names only its own student's sabaq (review 1)", async () => {
    const other = await withTenant(app, a.tenantId, async (tx) => {
      const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
      const s = await tx.student.create({
        data: {
          tenantId: a.tenantId,
          studentCode: `H-${randomUUID().slice(0, 6)}`,
          nameEn: 'Other',
        },
      });
      const section = await tx.section.findUniqueOrThrow({ where: { id: a.sectionId } });
      await tx.enrolment.create({
        data: {
          tenantId: a.tenantId,
          studentId: s.id,
          academicYearId: year.id,
          classLevelId: section.classLevelId,
          sectionId: a.sectionId,
          roll: 2,
        },
      });
      return s.id;
    });
    const theirs = await addLesson({ ...a, studentId: other }, { completesPara: true });
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        tx.hifzParaStatus.create({
          data: {
            tenantId: a.tenantId,
            studentId: a.studentId,
            para: 7,
            state: 'MEMORIZED',
            memorizedOn: new Date('2026-01-02'),
            completedByLessonId: theirs.id,
            updatedById: a.userId,
          },
        }),
      ),
    ).rejects.toThrow(/foreign key/i);
  });
});
