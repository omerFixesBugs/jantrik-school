import {
  LOCKABLE_MODULES,
  billingMonthly,
  isInstituteSlug,
  suggestSlug,
  toAsciiDigits,
  type LockableModule,
  type SignupOptions,
  type UiLocale,
} from '@jantrik/shared';
import type { FieldProblem, FieldProblems, StartField } from '@/lib/signup';

// The /start form's half (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built:
// the /start pages (6b)"), loaded with the form's step, not on the first paint (review round 1,
// B17): the form's values, the type's starting set, the link name, the checks before sending, the
// body and the estimate (billingMonthly, the rules of a link name). No React here; the unit tests
// (signup-form.test.ts) cover it.

/** Where the Terms a sign-up accepts are shown (SS-6b.10). */
export const TERMS_PATH = '/terms';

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
  /** Ticked by hand: on whatever the type (review round 1, B15). */
  ticked: LockableModule[];
  /** Unticked by hand: off whatever the type. */
  unticked: LockableModule[];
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
  ticked: [],
  unticked: [],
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

/**
 * A type picked: its starting set, plus the modules ticked by hand, less those unticked by hand
 * (SS-6b.3, review round 1, B15); another type never undoes what the person chose.
 */
export function typePicked(values: StartValues, options: SignupOptions, kind: string): StartValues {
  const off = new Set(values.unticked);
  const on = [...startingModulesFor(options, kind), ...values.ticked].filter((m) => !off.has(m));
  return { ...values, kind, modules: inOrder(on) };
}

/** A module ticked or unticked by hand: kept so, whatever the type. */
export function tickModule(values: StartValues, module: LockableModule, on: boolean): StartValues {
  const set = new Set(values.modules);
  const ticked = new Set(values.ticked);
  const unticked = new Set(values.unticked);
  if (on) {
    set.add(module);
    ticked.add(module);
    unticked.delete(module);
  } else {
    set.delete(module);
    unticked.add(module);
    ticked.delete(module);
  }
  return { ...values, modules: inOrder(set), ticked: inOrder(ticked), unticked: inOrder(unticked) };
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
