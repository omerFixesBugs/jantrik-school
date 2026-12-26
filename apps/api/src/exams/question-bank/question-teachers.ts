import type { TenantTx } from '@jantrik/db';

/**
 * The subjects a teacher writes questions for (P2-2.1): those they teach in any active section of
 * the current year. The bank's own rule for a teacher's create and edit, and the recycle bin's for a
 * teacher restoring a question they deleted (the owner's decision of 20 Dec 2026, 7a).
 */
export async function taughtSubjectIds(tx: TenantTx, userId: string): Promise<Set<string>> {
  const rows = await tx.sectionSubjectTeacher.findMany({
    where: { userId, section: { isActive: true, academicYear: { isCurrent: true } } },
    select: { subjectId: true },
  });
  return new Set(rows.map((r) => r.subjectId));
}
