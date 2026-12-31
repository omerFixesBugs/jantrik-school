import { z } from 'zod';
import { hasUnsafeText } from './donations.js';

/** A letter of any script (Bangla's included); digits and marks alone are no name. */
const LETTER = /\p{L}/u;

/** Trimmed, and each run of spaces (a no-break space, a tab… where allowed) made one space. */
const collapse = (v: string): string => v.trim().replace(/\s+/gu, ' ');

/**
 * A name people see: a person's or an institute's, on the platform, on the school's pages and in
 * SMS (review round 1 of self-serve step 6a, A2). Never a control character (NUL, a newline, a
 * bell…), a direction override or isolate, or an invisible character (the zero-width space, the
 * byte order mark, the Hangul and braille blanks…): hasUnsafeText, as the donations' names.
 * Bangla's zero-width non-joiner and joiner (U+200C, U+200D) are allowed. Trimmed, its runs of
 * spaces made one, then `min` to `max` characters with at least one letter.
 */
export const displayNameSchema = (min: number, max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), 'Remove the hidden or control characters')
    .transform(collapse)
    .pipe(z.string().min(min).max(max).regex(LETTER, 'A name needs a letter'));

/** An optional second name (a Bangla one beside it): the same characters, empty is none. */
export const optionalDisplayNameSchema = (max: number) =>
  z
    .string()
    .refine((v) => !hasUnsafeText(v), 'Remove the hidden or control characters')
    .transform(collapse)
    .pipe(z.string().max(max))
    .nullish()
    .transform((v) => v || null);
