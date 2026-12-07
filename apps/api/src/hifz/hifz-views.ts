import type { HifzLesson, HifzShabinaWeek, HifzTilawatRecord, TenantTx } from '@jantrik/db';
import {
  dateFromDb,
  type HifzLessonView,
  type HifzPrintHeader,
  type HifzShabinaView,
  type HifzTilawatView,
} from '@jantrik/shared';
import { staffNames, staffRef } from '../staff/staff.module.js';

// How the Hifz routes answer their rows (docs/hifz.md), shared by the tracker and the register.

/** Lessons as the API returns them, each with its lokma (null: not recorded, HR-1). */
export async function lessonViews(tx: TenantTx, rows: HifzLesson[]): Promise<HifzLessonView[]> {
  if (rows.length === 0) return [];
  const names = await staffNames(tx, [...new Set(rows.map((r) => r.heardById))]);
  const prompts = await tx.hifzLessonPrompt.findMany({
    where: { lessonId: { in: rows.map((r) => r.id) } },
    select: { lessonId: true, lokma: true },
  });
  const lokma = new Map(prompts.map((p) => [p.lessonId, p.lokma]));
  return rows.map((r) => ({
    id: r.id,
    studentId: r.studentId,
    sectionId: r.sectionId,
    date: dateFromDb(r.lessonDate),
    kind: r.kind,
    paraFrom: r.paraFrom,
    pageFrom: r.pageFrom,
    paraTo: r.paraTo,
    pageTo: r.pageTo,
    lines: r.lines,
    quality: r.quality,
    mistakes: r.mistakes,
    stumbles: r.stumbles,
    lokma: lokma.get(r.id) ?? null,
    note: r.note,
    completesPara: r.completesPara,
    status: r.status,
    version: r.version,
    submissionId: r.lastSubmissionId,
    heardBy: staffRef(names, r.heardById),
    updatedAt: r.updatedAt.toISOString(),
    voidReason: r.voidReason,
  }));
}

export async function tilawatViews(
  tx: TenantTx,
  rows: HifzTilawatRecord[],
): Promise<HifzTilawatView[]> {
  if (rows.length === 0) return [];
  const names = await staffNames(tx, [...new Set(rows.map((r) => r.recordedById))]);
  return rows.map((r) => ({
    id: r.id,
    studentId: r.studentId,
    sectionId: r.sectionId,
    date: dateFromDb(r.recordDate),
    paraFrom: r.paraFrom,
    pageFrom: r.pageFrom,
    paraTo: r.paraTo,
    pageTo: r.pageTo,
    remark: r.remark,
    version: r.version,
    submissionId: r.lastSubmissionId,
    recordedBy: staffRef(names, r.recordedById),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function shabinaViews(
  tx: TenantTx,
  rows: HifzShabinaWeek[],
): Promise<HifzShabinaView[]> {
  if (rows.length === 0) return [];
  const names = await staffNames(tx, [...new Set(rows.map((r) => r.recordedById))]);
  return rows.map((r) => ({
    id: r.id,
    studentId: r.studentId,
    sectionId: r.sectionId,
    weekStart: dateFromDb(r.weekStart),
    parasSet: r.parasSet,
    parasRecited: r.parasRecited,
    lokma: r.lokma,
    mistakes: r.mistakes,
    remark: r.remark,
    version: r.version,
    submissionId: r.lastSubmissionId,
    recordedBy: staffRef(names, r.recordedById),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/**
 * A printed page's header (HR-8, HR-9): the institute as documents print it (the profile, else
 * the registered name) and the halaqa's ustad (its class teacher, else its first teacher).
 */
export async function printHeader(
  tx: TenantTx,
  sectionId: string | null,
): Promise<HifzPrintHeader> {
  const tenant = await tx.tenant.findFirstOrThrow({ select: { name: true } });
  const profile = await tx.instituteProfile.findFirst({
    select: {
      nameBn: true,
      nameEn: true,
      addressBn: true,
      addressEn: true,
      phone: true,
      headTitleBn: true,
      headTitleEn: true,
      logoFileId: true,
    },
  });
  const teacher = sectionId
    ? await tx.sectionTeacher.findFirst({
        where: { sectionId },
        orderBy: [{ isClassTeacher: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { userId: true },
      })
    : null;
  const names = await staffNames(tx, teacher ? [teacher.userId] : []);
  const ustad = teacher ? names.get(teacher.userId) : undefined;
  return {
    institute: {
      name: tenant.name,
      nameBn: profile?.nameBn ?? null,
      nameEn: profile?.nameEn ?? null,
      addressBn: profile?.addressBn ?? null,
      addressEn: profile?.addressEn ?? null,
      phone: profile?.phone ?? null,
      headTitleBn: profile?.headTitleBn ?? null,
      headTitleEn: profile?.headTitleEn ?? null,
      logoFileId: profile?.logoFileId ?? null,
    },
    ustad: ustad ? { name: ustad.name, nameBn: ustad.nameBn } : null,
  };
}
