import {
  instituteSlugSchema,
  SIGNUP_DAILY_CAP_MAX,
  SIGNUP_TERMS_VERSION,
  toAsciiDigits,
  type PlatformSignupRequest,
  type SignupMode,
} from '@jantrik/shared';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';

// The platform's sign-up pages (self-serve step 6c, docs/plans/self-serve-saas.md → SS-6c.1 to
// SS-6c.7): plain TypeScript the requests page, its dialog, the institute page and the settings'
// card share, unit-tested on its own. The platform functions check every decision again.

export type SignupDecisionAction = 'approve' | 'reject' | 'release';

/**
 * The phone as the list shows it: the database's +8801dXXXXXddd as 01d•••••ddd (ASCII digits, as
 * every phone); null when the request has none (decided or finished).
 */
export function signupPhoneLabel(masked: string | null): string | null {
  if (!masked) return null;
  const m = /^\+880(1\d)X{5}(\d{3})$/.exec(masked);
  return m ? `0${m[1]}•••••${m[2]}` : null;
}

/**
 * The name a row shows: the institute's own once it exists (a forgotten person's request shows
 * nothing of them, SS-6a.25), else the name the request gave in the page's language (the other
 * if that one is missing).
 */
export function signupRequestName(r: PlatformSignupRequest, locale: Locale): string {
  if (r.institute) return r.institute.name;
  const [first, second] =
    locale === 'bn'
      ? [r.instituteNameBn, r.instituteNameEn]
      : [r.instituteNameEn, r.instituteNameBn];
  return first ?? second ?? r.slug;
}

/**
 * What a row offers: a waiting request is approved or rejected; a completed one not released yet
 * may be granted another trial (SS-6c.7); any other, nothing.
 */
export function signupRequestActions(r: PlatformSignupRequest): SignupDecisionAction[] {
  if (r.state === 'PENDING_APPROVAL') return ['approve', 'reject'];
  if (r.state === 'COMPLETED' && !r.trialReleasedAt) return ['release'];
  return [];
}

/** The person accepted an older Terms version than the one on /terms now (still valid, SS-6c.4). */
export const olderTerms = (r: PlatformSignupRequest): boolean =>
  r.termsVersion !== SIGNUP_TERMS_VERSION;

/**
 * The approval's link name as typed: empty keeps the request's; anything else must be a link name
 * (lower-cased, as the API takes it).
 */
export function approveSlugInput(typed: string): { slug?: string } | { problem: 'slug' } {
  const value = typed.trim();
  if (!value) return {};
  const parsed = instituteSlugSchema.safeParse(value);
  return parsed.success ? { slug: parsed.data } : { problem: 'slug' };
}

/** A reason of 3 to 500 characters (a reject's or another trial's), kept for Jantrik. */
export function signupReasonInput(
  reason: string,
): { reason: string } | { problem: 'short' | 'long' } {
  const r = reason.trim();
  if (r.length < 3) return { problem: 'short' };
  if (r.length > 500) return { problem: 'long' };
  return { reason: r };
}

export type SignupDecisionError =
  'notWaiting' | 'slugTaken' | 'badSlug' | 'typeGone' | 'ownsInstitute' | 'notReleasable';

/** A decision's refusal in plain words; null: any other (the shared messages). */
export function signupDecisionError(error: unknown): SignupDecisionError | null {
  if (!(error instanceof ApiError)) return null;
  switch (error.code) {
    case 'SIGNUP_NOT_WAITING':
      return 'notWaiting';
    case 'SLUG_TAKEN':
      return 'slugTaken';
    case 'BAD_SLUG':
      return 'badSlug';
    case 'SIGNUP_TYPE_GONE':
      return 'typeGone';
    case 'SIGNUP_PHONE_OWNS_INSTITUTE':
      return 'ownsInstitute';
    case 'SIGNUP_NOT_RELEASABLE':
      return 'notReleasable';
    default:
      return null;
  }
}

/**
 * The API's refusal of the sign-up card in plain words (review round 1): the Terms not published
 * (SS-6c.2; another admin's page, or the Terms gate turned off since it loaded), or values the
 * database refuses; null: any other (the shared messages).
 */
export function signupSettingsError(error: unknown): 'termsNotPublished' | 'settings' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'TERMS_NOT_PUBLISHED') return 'termsNotPublished';
  return error.code === 'BAD_SIGNUP_SETTINGS' ? 'settings' : null;
}

/**
 * The sign-up card's values (SS-6c.1): a mode the Terms allow (only CLOSED until the approved Terms
 * are published, SS-6c.2) and a daily cap of 0 to 1 000 (Bangla digits too).
 */
export function signupSettingsInput(
  mode: SignupMode,
  cap: string,
  termsPublished: boolean,
): { signupMode: SignupMode; signupDailyCap: number } | { problem: 'cap' | 'termsNotPublished' } {
  const v = toAsciiDigits(cap.trim());
  const n = /^\d{1,4}$/.test(v) ? Number(v) : NaN;
  if (!(n >= 0 && n <= SIGNUP_DAILY_CAP_MAX)) return { problem: 'cap' };
  if (mode !== 'CLOSED' && !termsPublished) return { problem: 'termsNotPublished' };
  return { signupMode: mode, signupDailyCap: n };
}
