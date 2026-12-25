import type { TenantTx } from '@jantrik/db';

/**
 * The seats a section's capacity counts: its enrolments of students still here (ACTIVE and not
 * deactivated; a leaver or a deactivated student frees theirs, review round 2 of the admission).
 * One rule for an admission or a transfer (`StudentAdminService.checkEnrolment`, which leaves out
 * the enrolment it moves) and a student's restore from the recycle bin (StudentBinAdapter); the
 * caller holds the section's row lock (`FOR UPDATE`), so two of them take the last seat one at a
 * time.
 */
export function seatsTaken(
  tx: TenantTx,
  sectionId: string,
  exceptEnrolmentId: string | null = null,
): Promise<number> {
  return tx.enrolment.count({
    where: {
      sectionId,
      student: { deletedAt: null, status: 'ACTIVE' },
      ...(exceptEnrolmentId ? { id: { not: exceptEnrolmentId } } : {}),
    },
  });
}
