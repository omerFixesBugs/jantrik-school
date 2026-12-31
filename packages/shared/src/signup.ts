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

/** POST /public/signup/otp/verify's answer: the token, and the form's ticket (SS-6a.3). */
export interface SignupVerifyResponse {
  signupToken: string;
  expiresIn: number;
  formTicket: string;
}

/**
 * POST /public/signup/submit's answer (SS-6a.7): the institute made and its owner signed in (the
 * normal sign-in answer, the refresh cookie on the web), or the request waiting for approval.
 */
export type SignupSubmitResponse =
  | ({ outcome: 'CREATED'; next: typeof SIGNUP_NEXT_PATH } & AuthResponse)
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
