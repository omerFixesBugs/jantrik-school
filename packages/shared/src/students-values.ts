import { toAsciiDigits } from './digits.js';

// What the browser uses from students (the choices, the field rules, the student code), apart
// from students.ts (its request schemas) so it never loads zod (see dates-schema.ts).

export const GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;
export const RELIGIONS = ['ISLAM', 'HINDUISM', 'CHRISTIANITY', 'BUDDHISM', 'OTHER'] as const;
export const BLOOD_GROUPS = [
  'A_POSITIVE',
  'A_NEGATIVE',
  'B_POSITIVE',
  'B_NEGATIVE',
  'AB_POSITIVE',
  'AB_NEGATIVE',
  'O_POSITIVE',
  'O_NEGATIVE',
] as const;
export const GUARDIAN_RELATIONS = [
  'FATHER',
  'MOTHER',
  'BROTHER',
  'SISTER',
  'GRANDFATHER',
  'GRANDMOTHER',
  'UNCLE',
  'AUNT',
  'OTHER',
] as const;
export type Gender = (typeof GENDERS)[number];
export type Religion = (typeof RELIGIONS)[number];
export type BloodGroup = (typeof BLOOD_GROUPS)[number];
export type GuardianRelation = (typeof GUARDIAN_RELATIONS)[number];

/** "A+" style labels (same in both languages). */
export const BLOOD_GROUP_LABEL: Record<BloodGroup, string> = {
  A_POSITIVE: 'A+',
  A_NEGATIVE: 'A−',
  B_POSITIVE: 'B+',
  B_NEGATIVE: 'B−',
  AB_POSITIVE: 'AB+',
  AB_NEGATIVE: 'AB−',
  O_POSITIVE: 'O+',
  O_NEGATIVE: 'O−',
};

/** Bangladesh birth registration number: exactly 17 digits (Bangla digits, spaces, dashes ok). */
export function normalizeBirthRegistration(input: string): string | null {
  const digits = toAsciiDigits(input).replace(/[\s-]/g, '');
  return /^\d{17}$/.test(digits) ? digits : null;
}

// ─────────────────────────── Student code ───────────────────────────

export const DEFAULT_CODE_PATTERN = '{PREFIX}-{YEAR}-{NNNN}';

/** Default prefix: initials of the slug's words ("shapla-school" → "SS"), else "STU". */
export function defaultCodePrefix(slug: string): string {
  const initials = slug
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .join('')
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 10);
  return initials.length >= 2 ? initials : 'STU';
}

/** Problems with a pattern (empty = fine). */
export function validateCodePattern(pattern: string): string[] {
  const problems: string[] = [];
  const runs = pattern.match(/\{N+\}/g) ?? [];
  if (runs.length !== 1) problems.push('Use exactly one {NNNN} (the number)');
  else if (runs[0]!.length - 2 > 8) problems.push('At most 8 N');
  const rest = pattern.replace(/\{(PREFIX|YEAR|YY|CLASS|N+)\}/g, '');
  if (/[{}]/.test(rest)) problems.push('Unknown {…}: use {PREFIX}, {YEAR}, {YY}, {CLASS}, {NNNN}');
  if (!/^[A-Z0-9/_-]*$/.test(rest)) problems.push('Only letters A–Z, digits, - / _');
  if (pattern.length > 40) problems.push('Too long');
  // {CLASS} is letters and digits of any length up to 8: once, and followed by - / _ or the end,
  // so a code reads back without guessing where the class ends (review of #122).
  const classes = pattern.split('{CLASS}').length - 1;
  if (classes > 1) problems.push('Use {CLASS} once');
  else if (classes === 1 && !/\{CLASS\}([-/_]|$)/.test(pattern)) {
    problems.push('Put - / or _ after {CLASS}');
  }
  return problems;
}

/** The pattern numbers students per class (a counter per year and class, SID-1). */
export function codePatternHasClass(pattern: string): boolean {
  return pattern.includes('{CLASS}');
}

/**
 * {CLASS}: the class level's code, its words before the last cut to their initial, letters and
 * digits only, at most 8: CLASS_6 → C6, ALIM_2 → A2, HIFZ → HIFZ.
 */
export function classCodeToken(code: string): string {
  const words = code
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const token = words.map((w, i) => (i < words.length - 1 && /^[A-Z]/.test(w) ? w[0] : w)).join('');
  return token.slice(0, 8) || 'X';
}

/**
 * {PREFIX}-{YEAR}-{NNNN} with prefix SS, year 2026, 7 → SS-2026-0007. `classCode`: the class
 * level's code, for {CLASS} (SS-26-C6-014).
 */
export function renderStudentCode(
  pattern: string,
  values: { prefix: string; year: number; seq: number; classCode?: string },
): string {
  return pattern
    .replace('{PREFIX}', values.prefix)
    .replace('{YEAR}', String(values.year))
    .replace('{YY}', String(values.year % 100).padStart(2, '0'))
    .replace('{CLASS}', classCodeToken(values.classCode ?? ''))
    .replace(/\{(N+)\}/, (_, n: string) => String(values.seq).padStart(n.length, '0'));
}

/**
 * A code that fits the pattern (an imported or typed one): its year (from {YEAR} or {YY}), class
 * token and number, so the counter moves past it. Null: it does not fit.
 */
export function parseStudentCode(
  pattern: string,
  prefix: string,
  code: string,
): { year: number | null; classToken: string | null; seq: number } | null {
  const groups: ('year' | 'yy' | 'class' | 'seq')[] = [];
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  let source = '';
  for (const part of pattern.split(/(\{(?:PREFIX|YEAR|YY|CLASS|N+)\})/)) {
    if (part === '{PREFIX}') {
      source += escape(prefix);
    } else if (part === '{YEAR}') {
      groups.push('year');
      source += '(\\d{4})';
    } else if (part === '{YY}') {
      groups.push('yy');
      source += '(\\d{2})';
    } else if (part === '{CLASS}') {
      groups.push('class');
      source += '([A-Z0-9]{1,8})';
    } else if (/^\{N+\}$/.test(part)) {
      groups.push('seq');
      source += `(\\d{${part.length - 2},})`;
    } else {
      source += escape(part);
    }
  }
  const m = new RegExp(`^${source}$`).exec(code);
  if (!m) return null;
  const at = (g: (typeof groups)[number]) => {
    const i = groups.indexOf(g);
    return i < 0 ? null : m[i + 1]!;
  };
  const yyyy = at('year');
  const yy = at('yy');
  return {
    year: yyyy ? Number(yyyy) : yy ? 2000 + Number(yy) : null,
    classToken: at('class'),
    seq: Number(at('seq')),
  };
}
