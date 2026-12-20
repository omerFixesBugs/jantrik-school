import type { StudentProfile } from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';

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

/** What the "Add to <year>" form lacks before it is sent: the class, its one required choice. */
export function enrolProblems(input: { classLevelId: string }): { classLevelId?: 'required' } {
  return input.classLevelId ? {} : { classLevelId: 'required' };
}

/**
 * The save was refused because the student already has a class in that year (added meanwhile in
 * another tab or by another admin). Not a form problem (its `field` is the year, which has no
 * input): the dialog says so in words and refreshes the profile, which now shows that class.
 */
export function alreadyEnrolled(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === 'ALREADY_ENROLLED';
}
