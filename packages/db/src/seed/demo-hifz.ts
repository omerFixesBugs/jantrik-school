import { randomUUID } from 'node:crypto';
import {
  addDays,
  dateToDb,
  hifzWeekStart,
  isoWeekday,
  todayIn,
  type IsoDate,
} from '@jantrik/shared';
import type { HifzQuality, Prisma } from '../generated/prisma/client.js';
import type { TenantTx } from '../tenancy/context.js';
import { staffUser, type DemoContext } from './demo-common.js';
import { unit } from './past-attendance.js';

/** Working days of Hifz lessons before the seed date (today is left for the ustad to hear). */
export const HIFZ_DEMO_DAYS = 15;

/**
 * The last working days whose lessons carry a lokma count (build program item 5, HR-2); the
 * lessons before them are "not recorded", as every lesson heard before the register was.
 */
export const HIFZ_DEMO_LOKMA_DAYS = 5;

/** The ustad's tilawat remarks (HR-4), one on some days. */
const TILAWAT_REMARKS = [
  'মাশাআল্লাহ, সুন্দর পড়েছে',
  'মাখরাজ আরও স্পষ্ট করতে হবে',
  'আওয়াজ একটু নিচু ছিল',
  'তাজবিদে আরও মনোযোগ দরকার',
];

/**
 * Where each demo Hifz student stands (by roll): the paras memorised before the lessons below,
 * the para of the sabaq and its first page. One at 12 paras, one at 29 (the plan's 1b seed).
 */
const PLAN: { memorized: number[]; para: number; page: number; weak?: number[] }[] = [
  { memorized: [...range(1, 11), 30], para: 12, page: 4 },
  { memorized: range(1, 29), para: 30, page: 5 },
  { memorized: range(1, 3), para: 4, page: 1 },
  { memorized: [], para: 1, page: 2 },
  { memorized: range(1, 7), para: 8, page: 3, weak: [5] },
];

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

const quality = (key: string): HifzQuality => {
  const r = unit(key);
  return r < 0.08 ? 'REPEAT' : r < 0.18 ? 'WEAK' : r < 0.45 ? 'FAIR' : 'GOOD';
};

/**
 * The demo madrasa's Hifz halaqa (madrasa pack 1b, docs/hifz.md): para states for its five
 * students (memorised paras set by hand: they joined with them; the sabaq's para in progress, as
 * the lessons give it) and three weeks of sabaq, sabqi and
 * amukhta heard by its ustad, one page of sabaq a working day (off days and holidays skipped, a
 * few days missed), deterministic so every seed is the same. Today is left empty.
 *
 * The register (build program item 5): lokma on the last few days' lessons (the older ones "not
 * recorded"), a tilawat with the odd remark on most days, and a shabina in each of the two whole
 * weeks before this one.
 */
export async function seedMadrasaHifz(
  tx: TenantTx,
  ctx: DemoContext,
): Promise<{ lessons: number; paras: number; lokma: number; tilawat: number; shabina: number }> {
  const ustad = staffUser(ctx, '01331000002');
  const tenant = await tx.tenant.findFirstOrThrow({
    select: { timezone: true, attendanceSettings: { select: { weeklyOffDays: true } } },
  });
  const offDays = tenant.attendanceSettings?.weeklyOffDays ?? [5];
  const holidays = await tx.holiday.findMany({ select: { startDate: true, endDate: true } });
  const isHoliday = (d: IsoDate) =>
    holidays.some((h) => dateToDb(d) >= h.startDate && dateToDb(d) <= h.endDate);
  const today = todayIn(tenant.timezone);
  const dates: IsoDate[] = [];
  for (let d = addDays(today, -1); dates.length < HIFZ_DEMO_DAYS; d = addDays(d, -1)) {
    if (d < `${today.slice(0, 4)}-01-01`) break; // stay inside this academic year
    if (!offDays.includes(isoWeekday(d)) && !isHoliday(d)) dates.unshift(d);
  }

  const halaqa = await tx.section.findFirstOrThrow({
    where: { classLevel: { tracksHifz: true }, academicYear: { isCurrent: true } },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      enrolments: {
        orderBy: { roll: 'asc' },
        select: { roll: true, student: { select: { id: true, studentCode: true } } },
      },
    },
  });

  const paras: Prisma.HifzParaStatusCreateManyInput[] = [];
  const lessons: Prisma.HifzLessonCreateManyInput[] = [];
  const prompts: Prisma.HifzLessonPromptCreateManyInput[] = [];
  const tilawat: Prisma.HifzTilawatRecordCreateManyInput[] = [];
  const shabina: Prisma.HifzShabinaWeekCreateManyInput[] = [];
  // Lokma on the last few days' lessons only (an explicit id ties the count to its lesson).
  const lokmaFrom = dates[Math.max(0, dates.length - HIFZ_DEMO_LOKMA_DAYS)] ?? today;
  const withLokma = (
    lesson: Prisma.HifzLessonCreateManyInput & { kind: string },
    key: string,
    date: IsoDate,
  ): Prisma.HifzLessonCreateManyInput => {
    if (date < lokmaFrom) return lesson;
    const id = randomUUID();
    prompts.push({
      tenantId: ctx.tenantId,
      lessonId: id,
      lokma: Math.floor(unit(`${date}:${key}:${lesson.kind}:lokma`) * 3),
    });
    return { ...lesson, id };
  };
  for (const [i, e] of halaqa.enrolments.entries()) {
    const plan = PLAN[i];
    if (!plan) break;
    const studentId = e.student.id;
    const code = e.student.studentCode;
    for (const [n, para] of plan.memorized.entries()) {
      // Memorised one after another, a few weeks apart, before the lessons below; set by hand
      // (the students joined the halaqa with them).
      const on = dateToDb(addDays(dates[0] ?? today, -7 * (plan.memorized.length - n)));
      paras.push({
        tenantId: ctx.tenantId,
        studentId,
        para,
        state: 'MEMORIZED',
        memorizedOn: on,
        handState: 'MEMORIZED',
        handMemorizedOn: on,
        weak: plan.weak?.includes(para) ?? false,
        updatedById: ustad,
      });
    }
    paras.push({
      tenantId: ctx.tenantId,
      studentId,
      para: plan.para,
      state: 'IN_PROGRESS',
      updatedById: ustad,
    });

    let page = plan.page;
    for (const [d, date] of dates.entries()) {
      if (unit(`hifz-missed:${code}:${date}`) < 0.08) continue; // a day without lessons
      const base = {
        tenantId: ctx.tenantId,
        studentId,
        sectionId: halaqa.id,
        lessonDate: dateToDb(date),
        heardById: ustad,
        lastSubmissionId: randomUUID(),
      };
      lessons.push(
        withLokma(
          {
            ...base,
            kind: 'SABAQ',
            paraFrom: plan.para,
            pageFrom: page,
            paraTo: plan.para,
            pageTo: page,
            lines: 15,
            quality: quality(`sabaq:${code}:${date}`),
            mistakes: Math.floor(unit(`sabaq-m:${code}:${date}`) * 4),
            stumbles: Math.floor(unit(`sabaq-s:${code}:${date}`) * 3),
          },
          code,
          date,
        ),
      );
      if (page > 1) {
        lessons.push(
          withLokma(
            {
              ...base,
              kind: 'SABQI',
              paraFrom: plan.para,
              pageFrom: 1,
              paraTo: plan.para,
              pageTo: page - 1,
              quality: quality(`sabqi:${code}:${date}`),
              mistakes: Math.floor(unit(`sabqi-m:${code}:${date}`) * 5),
              stumbles: Math.floor(unit(`sabqi-s:${code}:${date}`) * 4),
            },
            code,
            date,
          ),
        );
      }
      if (plan.memorized.length > 0) {
        // One memorised para a day, in turn.
        const para = plan.memorized[d % plan.memorized.length]!;
        lessons.push(
          withLokma(
            {
              ...base,
              kind: 'AMUKHTA',
              paraFrom: para,
              pageFrom: null,
              paraTo: para,
              pageTo: null,
              quality: quality(`amukhta:${code}:${date}`),
              mistakes: Math.floor(unit(`amukhta-m:${code}:${date}`) * 6),
              stumbles: Math.floor(unit(`amukhta-s:${code}:${date}`) * 4),
            },
            code,
            date,
          ),
        );
      }
      // The day's tilawat (HR-4) on most days: a memorised para read whole (else the sabaq's para
      // up to the day's page), with a remark now and then.
      if (unit(`${date}:${code}:tilawat`) < 0.75) {
        const para =
          plan.memorized.length > 0 ? plan.memorized[(d + 3) % plan.memorized.length]! : null;
        const r = unit(`${date}:${code}:tilawat-remark`);
        tilawat.push({
          tenantId: ctx.tenantId,
          studentId,
          sectionId: halaqa.id,
          recordDate: dateToDb(date),
          paraFrom: para ?? plan.para,
          pageFrom: para === null ? 1 : null,
          paraTo: para ?? plan.para,
          pageTo: para === null ? page : null,
          remark: r < 0.35 ? TILAWAT_REMARKS[Math.floor(r * 10) % TILAWAT_REMARKS.length]! : null,
          recordedById: ustad,
          lastSubmissionId: randomUUID(),
        });
      }
      page = Math.min(page + 1, 20);
    }

    // The two whole weeks before this one (Saturday to Friday, HR-5): a shabina of a few
    // memorised paras, inside the academic year; none for a student with nothing memorised yet.
    if (plan.memorized.length > 0) {
      for (const back of [14, 7]) {
        const weekStart = addDays(hifzWeekStart(today), -back);
        if (weekStart < `${today.slice(0, 4)}-01-01`) continue;
        const parasSet = Math.min(plan.memorized.length, plan.memorized.length >= 10 ? 5 : 2);
        const short = unit(`${weekStart}:${code}:shabina-short`) < 0.3 ? 1 : 0;
        shabina.push({
          tenantId: ctx.tenantId,
          studentId,
          sectionId: halaqa.id,
          weekStart: dateToDb(weekStart),
          parasSet,
          parasRecited: parasSet - short,
          lokma: Math.floor(unit(`${weekStart}:${code}:shabina-lokma`) * 6),
          mistakes: Math.floor(unit(`${weekStart}:${code}:shabina-mistakes`) * 8),
          remark: short ? 'শেষ পারা পরের সপ্তাহে শোনাবে' : null,
          recordedById: ustad,
          lastSubmissionId: randomUUID(),
        });
      }
    }
  }
  await tx.hifzParaStatus.createMany({ data: paras });
  await tx.hifzLesson.createMany({ data: lessons });
  await tx.hifzLessonPrompt.createMany({ data: prompts });
  await tx.hifzTilawatRecord.createMany({ data: tilawat });
  await tx.hifzShabinaWeek.createMany({ data: shabina });
  return {
    lessons: lessons.length,
    paras: paras.length,
    lokma: prompts.length,
    tilawat: tilawat.length,
    shabina: shabina.length,
  };
}
