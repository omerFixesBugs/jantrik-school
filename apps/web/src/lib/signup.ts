import {
  LOCKABLE_MODULES,
  billingMonthly,
  isInstituteSlug,
  suggestSlug,
  toAsciiDigits,
  type LockableModule,
  type SignupOptions,
  type SignupSubmitResponse,
  type UiLocale,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';

// The /start pages (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built: the
// /start pages (6b)"): the steps, what 6a's routes answer and refuse, the form's values, the
// type's starting set, the link name and the estimate. No React here: the page and its form use
// these, and the unit tests (signup.test.ts) cover them.

/** Where the Terms a sign-up accepts are shown (SS-6b.10). */
export const TERMS_PATH = '/terms';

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

// ───────────────────────────── The form ─────────────────────────────

export interface StartValues {
  ownerName: string;
  nameBn: string;
  nameEn: string;
  /** The institute type picked ('' until one is). */
  kind: string;
  slug: string;
  /** The link name was typed by hand: the English name no longer changes it. */
  slugEdited: boolean;
  /** Besides CORE (always on), in the modules' order. */
  modules: LockableModule[];
  /** A module was ticked by hand: another type no longer changes the set. */
  modulesEdited: boolean;
  /** Roughly how many students, as typed (optional). */
  students: string;
  terms: boolean;
}

export const emptyStart = (): StartValues => ({
  ownerName: '',
  nameBn: '',
  nameEn: '',
  kind: '',
  slug: '',
  slugEdited: false,
  modules: [],
  modulesEdited: false,
  students: '',
  terms: false,
});

const inOrder = (modules: Iterable<LockableModule>): LockableModule[] => {
  const on = new Set(modules);
  return LOCKABLE_MODULES.filter((m) => on.has(m));
};

/** The type's starting set (SS-17, SS-6b.2); none for a type not offered. */
export function startingModulesFor(options: SignupOptions, kind: string): LockableModule[] {
  return inOrder(options.types.find((t) => t.key === kind)?.startingModules ?? []);
}

/** A type picked: its starting set ticked, unless a module was ticked by hand (SS-6b.3). */
export function typePicked(values: StartValues, options: SignupOptions, kind: string): StartValues {
  return {
    ...values,
    kind,
    modules: values.modulesEdited ? values.modules : startingModulesFor(options, kind),
  };
}

/** A module ticked or unticked by hand. */
export function tickModule(values: StartValues, module: LockableModule, on: boolean): StartValues {
  const set = new Set(values.modules);
  if (on) set.add(module);
  else set.delete(module);
  return { ...values, modules: inOrder(set), modulesEdited: true };
}

/** The form's first values: `?type=` picks an offered type only (SS-20, SS-6b.3). */
export function initialValues(options: SignupOptions, type: string | null): StartValues {
  const empty = emptyStart();
  if (!type || !options.types.some((t) => t.key === type)) return empty;
  return typePicked(empty, options, type);
}

/** The English name typed: the link name follows it until typed by hand (SS-6b.5). */
export function nameEnChanged(values: StartValues, nameEn: string): StartValues {
  return values.slugEdited
    ? { ...values, nameEn }
    : { ...values, nameEn, slug: suggestSlug(nameEn) };
}

/** The link name typed by hand (lower case); cleared, it follows the English name again. */
export function slugChanged(values: StartValues, slug: string): StartValues {
  const typed = slug.toLowerCase().trim();
  return typed
    ? { ...values, slug: typed, slugEdited: true }
    : { ...values, slug: '', slugEdited: false };
}

/** Roughly how many students: null when empty, NaN when not a whole number from 1 to 100 000. */
export function studentsOf(text: string): number | null {
  const t = toAsciiDigits(text).trim();
  if (!t) return null;
  if (!/^\d{1,6}$/.test(t)) return Number.NaN;
  const n = Number(t);
  return n >= 1 && n <= 100_000 ? n : Number.NaN;
}

const LETTER = /\p{L}/u;
const nameProblem = (v: string, min: number, max: number): FieldProblem | undefined => {
  const t = v.trim().replace(/\s+/gu, ' ');
  if (!t) return 'required';
  return t.length < min || t.length > max || !LETTER.test(t) ? 'invalid' : undefined;
};

/**
 * What the page refuses before sending (the API checks it all again, hidden characters too).
 * The modules need nothing: none besides CORE is a choice.
 */
export function localProblems(values: StartValues, options: SignupOptions): FieldProblems {
  const out: FieldProblems = {};
  const set = (field: StartField, problem: FieldProblem | undefined) => {
    if (problem) out[field] = problem;
  };
  set('ownerName', nameProblem(values.ownerName, 1, 100));
  set('nameBn', nameProblem(values.nameBn, 2, 120));
  set('nameEn', nameProblem(values.nameEn, 2, 120));
  if (!options.types.some((t) => t.key === values.kind)) set('kind', 'required');
  if (!values.slug) set('slug', 'required');
  else if (!isInstituteSlug(values.slug)) set('slug', 'invalid');
  if (Number.isNaN(studentsOf(values.students))) set('students', 'invalid');
  if (!values.terms) set('terms', 'required');
  return out;
}

/** POST /public/signup/submit's body (6a's signupSubmitSchema). */
export function submitBody(
  values: StartValues,
  checks: {
    ticket: string;
    robot: string;
    website: string;
    locale: UiLocale;
    termsVersion: string;
  },
) {
  return {
    ownerName: values.ownerName.trim(),
    instituteNameBn: values.nameBn.trim(),
    instituteNameEn: values.nameEn.trim(),
    instituteTypeKey: values.kind,
    slug: values.slug,
    modules: inOrder(values.modules),
    studentCount: studentsOf(values.students),
    termsVersion: checks.termsVersion,
    turnstileToken: checks.robot,
    formTicket: checks.ticket,
    website: checks.website,
    client: 'web' as const,
    locale: checks.locale,
  };
}

// ───────────────────────────── The estimate ─────────────────────────────

/**
 * About what a month costs after the trial (SS-6b.4), worked out by billingMonthly, the function
 * /billing's total uses, at the list's prices for the modules picked (no package: the form picks
 * modules). None while nothing is priced, with no count, when only packages are sold, or at ৳0.
 */
export function startEstimate(options: SignupOptions, values: StartValues): number | null {
  const { prices } = options;
  if (!prices.onSale || prices.models === 'PACKAGES') return null;
  const students = studentsOf(values.students);
  if (students === null || Number.isNaN(students)) return null;
  const total = billingMonthly({
    activeStudents: students,
    modulePrices: prices.modulePrices,
    minimumPaisa: prices.minimumPaisa,
    pkg: null,
    modules: values.modules,
  }).totalPaisa;
  return total > 0 ? total : null;
}
