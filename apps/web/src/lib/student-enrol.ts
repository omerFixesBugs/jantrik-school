import type { StudentProfile } from '@jantrik/shared';

/**
 * The year a student is added to from the profile ("Add to <year>"): the current one, when they
 * are ACTIVE, not deactivated and have no enrolment in it (restored from the recycle bin after
 * the year began, the promotion having skipped them while deactivated; or not carried over).
 * Without it they are in no register, roster or due list of the year (docs/promotion.md).
 */
export function yearToEnrol<Y extends { id: string; name: string }>(
  profile: Pick<StudentProfile, 'status' | 'deletedAt' | 'enrolments'>,
  current: Y | null,
): Y | null {
  if (!current || profile.status !== 'ACTIVE' || profile.deletedAt) return null;
  return profile.enrolments.some((e) => e.academicYear.id === current.id) ? null : current;
}
