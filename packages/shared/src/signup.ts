import type { AuthResponse } from './auth.js';
import type { BillingPackageOffer } from './billing.js';
import type { UiLocale } from './format.js';
import type { BillingModels, ModulePrices } from './platform.js';
import type { LockableModule } from './self-serve.js';

// Self-serve sign-up (self-serve step 6a, docs/plans/self-serve-saas.md → "Part 2 as built:
// sign-up, the server side (6a)"): its values and texts, no zod (the request schemas:
// signup-schema.ts).

/**
 * The Terms a sign-up accepts (SS-6a.5): the submit must name this version, and the request keeps
 * it. A new version of the Terms changes this constant (and the legal page with it). 2027-01-01:
 * the drafts for public sign-up (self-serve step 6b, SS-6b.12; docs/legal, the owner to approve).
 */
export const SIGNUP_TERMS_VERSION = '2027-01-01';

/**
 * Whether the Terms of SIGNUP_TERMS_VERSION, approved by the owner, are on /terms (self-serve step
 * 6c, SS-6c.2): false while /terms shows the drafts. While false, a platform admin may not move
 * sign-up away from CLOSED (409 TERMS_NOT_PUBLISHED); the owner sets it true in the PR that
 * publishes the approved Terms. Tests only: the API's JANTRIK_TEST_TERMS_PUBLISHED (NODE_ENV=test).
 */
export const SIGNUP_TERMS_PUBLISHED = false as boolean;

/** The most sign-ups a day may go ahead without an admin (SS-6a.12; platform_settings' CHECK). */
export const SIGNUP_DAILY_CAP_MAX = 1000;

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

/** An institute type a sign-up may pick (GET /public/signup/options, self-serve step 6b). */
export interface SignupTypeOption {
  key: string;
  nameBn: string;
  nameEn: string;
  /** The modules ticked when the type is picked (SS-17, SS-6b.2); CORE aside, it is always on. */
  startingModules: LockableModule[];
}

/**
 * GET /public/signup/options (self-serve step 6b, SS-6b.1): what the form offers before anyone is
 * known. Nothing private: no institute, no phone, no cap, not even which mode is on.
 */
export interface SignupOptions {
  /** Sign-up takes requests (OPEN, or APPROVAL: the page never says which); false when CLOSED. */
  open: boolean;
  /** The active institute types, in the list's order. */
  types: SignupTypeOption[];
  /** The platform's list, as /billing's offer has it (without its version). */
  prices: {
    models: BillingModels;
    minimumPaisa: number;
    /** Paisa per active student per month, every module (0: free). */
    modulePrices: ModulePrices;
    /** On sale, in the list's order (none when the models are MODULES). */
    packages: BillingPackageOffer[];
    /** Something is priced or a package is on sale; false while every price is ৳0 (SS-6b.4). */
    onSale: boolean;
  };
  /** The Terms a submit must accept (SIGNUP_TERMS_VERSION, from the API that checks it). */
  termsVersion: string;
}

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

/**
 * The SMS to a person whose waiting sign-up a platform admin approved (self-serve step 6c, SS-6c.5),
 * sent once the trial is registered: in the request's language, no price, and never "you already
 * had an account" (SS-6a.35). `link` is the sign-in page (WEB_PUBLIC_URL + SIGNUP_SIGN_IN_PATH);
 * null without a public address.
 */
export function signupApprovedSmsText(input: { locale: UiLocale; link: string | null }): string {
  const { link } = input;
  return input.locale === 'en'
    ? `Jantrik: Your institute is ready. Sign in${link ? ` at ${link}` : ''} with a login code.`
    : `জান্ত্রিক: আপনার প্রতিষ্ঠান তৈরি হয়েছে। লগইন কোড দিয়ে লগইন করুন${link ? `: ${link}` : '।'}`;
}

/**
 * Jantrik's contact for a person whose sign-up was not approved (self-serve step 6c, SS-6c.13): a
 * mobile number (01XXXXXXXXX), empty until the owner sets it in the PR that publishes the Terms.
 * While empty, the rejection's SMS says "contact Jantrik" with no number.
 */
export const SIGNUP_HELP_CONTACT = '' as string;

/**
 * The SMS to a person whose waiting sign-up a platform admin rejected (SS-6c.6): never the
 * admin's reason; Jantrik's contact once set (SIGNUP_HELP_CONTACT). With a number, en is one
 * segment and bn two (UCS-2).
 */
export function signupRejectedSmsText(
  locale: UiLocale,
  contact: string = SIGNUP_HELP_CONTACT,
): string {
  return locale === 'en'
    ? `Jantrik: Your sign-up request was not approved. For help, contact Jantrik${contact ? `: ${contact}` : ''}.`
    : `জান্ত্রিক: আপনার সাইন আপের আবেদন অনুমোদিত হয়নি। সাহায্যের জন্য জান্ত্রিকের সাথে যোগাযোগ করুন${contact ? `: ${contact}` : '।'}`;
}
