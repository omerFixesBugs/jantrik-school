import { NotFoundException } from '@nestjs/common';
import type {
  BoardExamYear,
  BoardRegistrationList,
  ExamBoard,
  ExamBoardMarhala,
  TenantTx,
} from '@jantrik/db';
import {
  type BoardInstituteHeader,
  type BoardListState,
  type BoardMarhalaRef,
  type BoardPlacement,
  type ExamBoardRef,
} from '@jantrik/shared';
import { staffNames } from '../staff/staff.module.js';

// How the board registration routes answer their rows (docs/plans/board-registration.md).

export const boardRef = (b: ExamBoard): ExamBoardRef => ({
  id: b.id,
  nameBn: b.nameBn,
  nameEn: b.nameEn,
  nameAr: b.nameAr,
  shortName: b.shortName,
  addressBn: b.addressBn,
  addressEn: b.addressEn,
  addressAr: b.addressAr,
  ilhaqNo: b.ilhaqNo,
  logoFileId: b.logoFileId,
});

export const marhalaRef = (m: ExamBoardMarhala): BoardMarhalaRef => ({
  id: m.id,
  nameBn: m.nameBn,
  nameEn: m.nameEn,
  nameAr: m.nameAr,
  classLevelId: m.classLevelId,
  isActive: m.isActive,
});

export const yearRef = (y: BoardExamYear) => ({
  id: y.id,
  hijriYear: y.hijriYear,
  gregorianYear: y.gregorianYear,
});

/** A list's state; a marhala with no list yet reads as an empty draft with no fees. */
export async function listStates(
  tx: TenantTx,
  lists: readonly (BoardRegistrationList | null)[],
): Promise<BoardListState[]> {
  const finalizers = lists.flatMap((l) => (l?.finalizedById ? [l.finalizedById] : []));
  const names = await staffNames(tx, [...new Set(finalizers)]);
  return lists.map((l) => {
    const by = l?.finalizedById ? names.get(l.finalizedById) : undefined;
    return {
      id: l?.id ?? null,
      markazNameBn: l?.markazNameBn ?? null,
      markazNameAr: l?.markazNameAr ?? null,
      markazCode: l?.markazCode ?? null,
      registrationFeePaisa: l?.registrationFeePaisa ?? 0,
      examFeePaisa: l?.examFeePaisa ?? 0,
      finalizedAt: l?.finalizedAt?.toISOString() ?? null,
      finalizedBy: by ? { name: by.name, nameBn: by.nameBn } : null,
    };
  });
}

/** An exam year with its board (404 for none, or another institute's). */
export async function findYear(tx: TenantTx, id: string) {
  const year = await tx.boardExamYear.findUnique({ where: { id }, include: { board: true } });
  if (!year) throw new NotFoundException('Exam year not found');
  return year;
}

/** A marhala of the year's board (404 for another board's or another institute's). */
export async function findMarhala(tx: TenantTx, boardId: string, id: string) {
  const marhala = await tx.examBoardMarhala.findUnique({ where: { id } });
  if (!marhala || marhala.boardId !== boardId) throw new NotFoundException('Marhala not found');
  return marhala;
}

/** The students' class, section and roll this academic year (none: not enrolled now). */
export async function placements(
  tx: TenantTx,
  studentIds: readonly string[],
): Promise<Map<string, BoardPlacement>> {
  const out = new Map<string, BoardPlacement>();
  if (studentIds.length === 0) return out;
  const rows = await tx.enrolment.findMany({
    where: { studentId: { in: [...studentIds] }, academicYear: { isCurrent: true } },
    select: {
      studentId: true,
      roll: true,
      classLevel: { select: { id: true, nameBn: true, nameEn: true, sortOrder: true } },
      section: { select: { id: true, name: true } },
    },
  });
  for (const r of rows) {
    out.set(r.studentId, {
      classLevelId: r.classLevel.id,
      classNameBn: r.classLevel.nameBn,
      classNameEn: r.classLevel.nameEn,
      classSortOrder: r.classLevel.sortOrder,
      sectionId: r.section?.id ?? null,
      sectionName: r.section?.name ?? null,
      rollNo: r.roll === null ? null : String(r.roll),
    });
  }
  return out;
}

/** The institute as the printed forms and list carry it (as documents print it). */
export async function instituteHeader(tx: TenantTx): Promise<BoardInstituteHeader> {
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
      headNameBn: true,
      headNameEn: true,
      logoFileId: true,
    },
  });
  return {
    name: tenant.name,
    nameBn: profile?.nameBn ?? null,
    nameEn: profile?.nameEn ?? null,
    addressBn: profile?.addressBn ?? null,
    addressEn: profile?.addressEn ?? null,
    phone: profile?.phone ?? null,
    headTitleBn: profile?.headTitleBn ?? null,
    headTitleEn: profile?.headTitleEn ?? null,
    headNameBn: profile?.headNameBn ?? null,
    headNameEn: profile?.headNameEn ?? null,
    logoFileId: profile?.logoFileId ?? null,
  };
}
