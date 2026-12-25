import type { TenantTx } from '@jantrik/db';

/**
 * A teacher builds an exam subject's papers when they teach its subject in an active section of the
 * exam's year (P2-2.21): the papers' own rule for a teacher, and the recycle bin's for a teacher
 * restoring a paper they deleted (the owner's decision of 20 Dec 2026, 7a).
 */
export async function teachesSubjectInYear(
  tx: TenantTx,
  userId: string,
  subjectId: string,
  academicYearId: string,
): Promise<boolean> {
  const teaches = await tx.sectionSubjectTeacher.count({
    where: { userId, subjectId, section: { isActive: true, academicYearId } },
  });
  return teaches > 0;
}
