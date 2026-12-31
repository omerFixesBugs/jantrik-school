import { z } from 'zod';

/** A letter of any script (Bangla's included); digits and marks alone are no name. */
const LETTER = /\p{L}/u;

/**
 * The hidden characters: the controls (C0, C1), the line and paragraph separators, every format
 * character and every default-ignorable code point (direction marks, overrides and isolates, the
 * zero-width space, the byte order mark, the variation selectors, the combining grapheme joiner,
 * the Khmer inherent vowels, the tags, the astral format characters…) but ZWNJ and ZWJ (U+200C,
 * U+200D), which Bangla needs, and the Hangul and braille blanks.
 */
const HIDDEN =
  /[\p{Cc}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|(?![\u200C\u200D])[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
/** More than 4 combining marks in a row: no script's letter needs that many (a stack). */
const MARK_RUN = /\p{M}{5,}/u;

/**
 * True when a name people see holds a hidden character or a run of more than 4 combining marks
 * (review round 2 of self-serve step 6a, A2). Real Bangla never does: a conjunct has one virama
 * between letters, a vowel sign with a candrabindu (and a nukta) is 3 marks at most. The
 * database's signup_name_hidden refuses exactly the same, for every code point
 * (packages/db/test/signup-names.test.ts).
 */
export function nameHasHiddenText(value: string): boolean {
  return HIDDEN.test(value) || MARK_RUN.test(value);
}

/** Trimmed, and each run of spaces (a no-break space, a tab… where allowed) made one space. */
const collapse = (v: string): string => v.trim().replace(/\s+/gu, ' ');

/**
 * A name people see: a person's or an institute's, on the platform, on the school's pages and in
 * SMS (review round 1 of self-serve step 6a, A2). Never a hidden character or a stack of marks
 * (nameHasHiddenText: a control character such as NUL, a newline or a bell, a direction override
 * or isolate, an invisible character such as the zero-width space, the byte order mark, a
 * variation selector, the Hangul and braille blanks). Bangla's zero-width non-joiner and joiner
 * (U+200C, U+200D) are allowed. Trimmed, its runs of spaces made one, then `min` to `max`
 * characters with at least one letter.
 */
export const displayNameSchema = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !nameHasHiddenText(v), 'Remove the hidden or control characters')
    .transform(collapse)
    .pipe(z.string().min(min).max(max).regex(LETTER, 'A name needs a letter'));

/** An optional second name (a Bangla one beside it): the same characters, empty is none. */
export const optionalDisplayNameSchema = (max: number) =>
  z
    .string()
    .refine((v) => !nameHasHiddenText(v), 'Remove the hidden or control characters')
    .transform(collapse)
    .pipe(z.string().max(max))
    .nullish()
    .transform((v) => v || null);
