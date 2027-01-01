import type { SignupSubmitResponse } from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';

// The /start pages (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built: the
// /start pages (6b)"): the steps and what 6a's routes answer and refuse, on the first load. The
// form's own half (its values, the type's starting set, the link name, the checks and the
// estimate) is lib/signup-form.ts, loaded with the form's step. No React here; the unit tests
// (signup.test.ts, signup-form.test.ts) cover both.

// ─────────────────────────────── The steps ───────────────────────────────

/** How a sign-up ends on this page (nothing else is asked after one). */
export type StartEnd = 'closed' | 'signInInstead' | 'createdSignIn' | 'pending';

/**
 * The step on screen. The sign-up token lives here, in memory only (SS-6b.6): never in storage,
 * the address or a log; a reload starts again at the phone.
 */
export type StartStep =
  | { step: 'phone' }
  | { step: 'code'; phone: string }
  | { step: 'form'; phone: string; token: string; ticket: string; expiresAt: number }
  | { step: 'end'; end: StartEnd };

/** A line above the step: the token ran out, or the sign-up was saved and may be sent again. */
export type StartNotice = 'expired' | 'unfinished' | null;

export interface StartState {
  step: StartStep;
  notice: StartNotice;
}

export type StartEvent =
  | { type: 'codeSent'; phone: string }
  | { type: 'verified'; signupToken: string; formTicket: string; expiresIn: number; now: number }
  | { type: 'changePhone' }
  | { type: 'expired' }
  | { type: 'unfinished' }
  | { type: 'end'; end: StartEnd };

export const START: StartState = { step: { step: 'phone' }, notice: null };

export function startReducer(state: StartState, event: StartEvent): StartState {
  switch (event.type) {
    case 'codeSent':
      return { step: { step: 'code', phone: event.phone }, notice: null };
    case 'verified': {
      const phone =
        state.step.step === 'code' || state.step.step === 'form' ? state.step.phone : '';
      return {
        step: {
          step: 'form',
          phone,
          token: event.signupToken,
          ticket: event.formTicket,
          expiresAt: event.now + event.expiresIn * 1000,
        },
        notice: null,
      };
    }
    case 'changePhone':
      return { step: { step: 'phone' }, notice: null };
    case 'expired':
      // The token is gone (30 minutes, or used): prove the phone again; the form keeps its values.
      return { step: { step: 'phone' }, notice: 'expired' };
    case 'unfinished':
      // Saved but not finished (503): the same token sends it again (SS-6a.30).
      return { ...state, notice: 'unfinished' };
    case 'end':
      return { step: { step: 'end', end: event.end }, notice: null };
  }
}

// ───────────────────────────── The answers ─────────────────────────────

export type SubmitAnswer = { kind: 'created'; next: string } | { kind: 'end'; end: StartEnd };

/**
 * The submit's answer (SS-6a.7). CREATED signs the new owner in (the page adopts the session);
 * CREATED_SIGN_IN says the institute is ready and sends them to sign in, never "you already had
 * an account" (SS-6a.35); waiting for approval says it was received, never why.
 */
export function submitAnswer(body: SignupSubmitResponse): SubmitAnswer {
  switch (body.outcome) {
    case 'CREATED':
      return { kind: 'created', next: body.next };
    case 'CREATED_SIGN_IN':
      return { kind: 'end', end: 'createdSignIn' };
    case 'PENDING_APPROVAL':
      return { kind: 'end', end: 'pending' };
  }
}

/** The form's fields, as the page names them. */
export type StartField =
  'ownerName' | 'nameBn' | 'nameEn' | 'kind' | 'slug' | 'modules' | 'students' | 'terms';

/** Why a field is refused: each has its own words. */
export type FieldProblem = 'required' | 'invalid' | 'taken' | 'unknown' | 'changed';
export type FieldProblems = Partial<Record<StartField, FieldProblem>>;

export type SignupProblem =
  | { kind: 'end'; end: StartEnd }
  | { kind: 'fields'; fields: FieldProblems }
  | { kind: 'expired' }
  | { kind: 'unfinished' }
  | { kind: 'robotFailed' }
  | { kind: 'robotDown' }
  | { kind: 'rejected' }
  | { kind: 'wrongCode' }
  | { kind: 'phoneInvalid' }
  | { kind: 'rateLimited'; retryAfter: number }
  | { kind: 'network' }
  | { kind: 'generic' };

/** The body's path (6a's schema) → the page's field. */
const FIELD_OF_PATH: Record<string, StartField> = {
  ownerName: 'ownerName',
  instituteNameBn: 'nameBn',
  instituteNameEn: 'nameEn',
  instituteTypeKey: 'kind',
  slug: 'slug',
  modules: 'modules',
  studentCount: 'students',
  termsVersion: 'terms',
};

/** A refusal of any of 6a's routes, as the page shows it. */
export function signupProblem(error: unknown): SignupProblem {
  if (error instanceof NetworkError) return { kind: 'network' };
  if (!(error instanceof ApiError)) return { kind: 'generic' };
  if (error.status === 429) return { kind: 'rateLimited', retryAfter: error.retryAfter ?? 60 };
  switch (error.code) {
    case 'SIGNUP_CLOSED':
      return { kind: 'end', end: 'closed' };
    case 'SIGNUP_SIGN_IN_INSTEAD':
      return { kind: 'end', end: 'signInInstead' };
    case 'SLUG_TAKEN':
      return { kind: 'fields', fields: { slug: 'taken' } };
    case 'UNKNOWN_INSTITUTE_TYPE':
      return { kind: 'fields', fields: { kind: 'unknown' } };
    case 'SIGNUP_INVALID': {
      const fields: FieldProblems = {};
      const errors = (error.body as { errors?: { path?: unknown }[] } | undefined)?.errors ?? [];
      for (const e of errors) {
        const head = typeof e.path === 'string' ? e.path.split('.')[0]! : '';
        const field = FIELD_OF_PATH[head];
        if (field) fields[field] = field === 'terms' ? 'changed' : 'invalid';
      }
      return Object.keys(fields).length > 0 ? { kind: 'fields', fields } : { kind: 'generic' };
    }
    case 'SIGNUP_TOKEN_INVALID':
      return { kind: 'expired' };
    case 'SIGNUP_UNFINISHED':
      return { kind: 'unfinished' };
    case 'TURNSTILE_FAILED':
      return { kind: 'robotFailed' };
    case 'TURNSTILE_UNAVAILABLE':
      return { kind: 'robotDown' };
    case 'SIGNUP_REJECTED':
      return { kind: 'rejected' };
    case 'SIGNUP_CODE_INVALID':
      return { kind: 'wrongCode' };
    case 'PHONE_INVALID':
      return { kind: 'phoneInvalid' };
    default:
      return { kind: 'generic' };
  }
}
