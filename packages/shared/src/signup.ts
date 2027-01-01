import type { AuthResponse } from './auth.js';
import type { UiLocale } from './format.js';

// Self-serve sign-up (self-serve step 6a, docs/plans/self-serve-saas.md → "Part 2 as built:
// sign-up, the server side (6a)"): its values and texts, no zod (the request schemas:
// signup-schema.ts).

/**
 * The Terms a sign-up accepts (SS-6a.5): the submit must name this version, and the request keeps
 * it. A new version of the Terms changes this constant (and the legal page with it).
 */
export const SIGNUP_TERMS_VERSION = '2026-12-31';

/** platform_settings.signup_mode (SS-6a.4): CLOSED until a platform admin opens sign-up. */
export const SIGNUP_MODES = ['OPEN', 'APPROVAL', 'CLOSED'] as const;
export type SignupMode = (typeof SIGNUP_MODES)[number];

/** Why a proven request waits for a platform admin (SS-6a.4, SS-6a.12). */
export const SIGNUP_QUEUE_REASONS = ['APPROVAL_MODE', 'ADDRESS_CAP', 'DAILY_CAP'] as const;
export type SignupQueueReason = (typeof SIGNUP_QUEUE_REASONS)[number];

/** How long a proven phone may submit the form (SS-6a.2): 30 minutes. */
export const SIGNUP_TOKEN_TTL_SEC = 30 * 60;

/** The header that carries the sign-up token (SS-6a.2). */
export const SIGNUP_TOKEN_HEADER = 'x-signup-token';

/** Where a new owner goes after the sign-up (SS-6a.7 step 5): the setup wizard. */
export const SIGNUP_NEXT_PATH = '/setup/welcome';

/**
 * Where a person who had an account goes after their sign-up made the institute (review round 1,
 * A3): the sign-in page, to sign in as they always do (a login code, or their password).
 */
export const SIGNUP_SIGN_IN_PATH = '/login';

/** POST /public/signup/otp/verify's answer: the token, and the form's ticket (SS-6a.3). */
export interface SignupVerifyResponse {
  signupToken: string;
  expiresIn: number;
  formTicket: string;
}

/**
 * POST /public/signup/submit's answer (SS-6a.7):
 *  - 201 CREATED: the institute made and its owner, whom this sign-up made, signed in (the normal
 *    sign-in answer, the refresh cookie on the web);
 *  - 201 CREATED_SIGN_IN (review round 1, A3): the institute made for a person who had an account
 *    before (a teacher elsewhere, a guardian…). Nobody is signed in (no session, no cookie, no
 *    token): their account may have a password of its own, which a sign-up code must not pass
 *    over. The page (6b) says the institute is made and sends them to `next`, the sign-in page,
 *    to sign in with a login code (or their password); the new institute is theirs there. Its
 *    words must not say "you already had an account": a person made by an earlier try that
 *    stopped before it was recorded gets this answer too (the safe side). For both, e.g. "Your
 *    institute is ready. Sign in with a login code." (review round 2, SS-6a.35);
 *  - 202 PENDING_APPROVAL: the request waits for a platform admin.
 */
export type SignupSubmitResponse =
  | ({ outcome: 'CREATED'; next: typeof SIGNUP_NEXT_PATH } & AuthResponse)
  | { outcome: 'CREATED_SIGN_IN'; next: typeof SIGNUP_SIGN_IN_PATH; tenant: { slug: string } }
  | { outcome: 'PENDING_APPROVAL' };

/**
 * The sign-up code's SMS (SS-6a.1), in the page's language: its own words, so it is never taken
 * for a login code. The code in ASCII digits, as the login code's.
 */
export function signupCodeSmsText(code: string, locale: UiLocale): string {
  return locale === 'en'
    ? `Your Jantrik sign-up code is ${code}. It expires in 5 minutes. Do not share it.`
    : `আপনার জান্ত্রিক সাইন আপ কোড: ${code}। ৫ মিনিটের মধ্যে ব্যবহার করুন। কাউকে জানাবেন না।`;
}
