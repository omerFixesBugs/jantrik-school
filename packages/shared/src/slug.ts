import { toAsciiDigits } from './digits.js';

// An institute's link name (its "slug"): the rules without zod, so the browser can use them (the
// sign-up page, self-serve step 6b, SS-6b.5). `instituteSlugSchema` (platform.ts) is built from
// these, and the database refuses the same reserved names (SS-6a.27).

/** Slugs that would clash with app routes or future subdomains. */
export const RESERVED_SLUGS: readonly string[] = [
  'admin',
  'api',
  'app',
  'assets',
  'docs',
  'help',
  'jantrik',
  'login',
  'mail',
  'platform',
  'setup',
  'static',
  'status',
  'support',
  'www',
];

export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 40;
/** Lowercase letters, digits and single hyphens, neither first nor last. */
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A link name as it will be sent: the format, the length and not a reserved name. */
export function isInstituteSlug(slug: string): boolean {
  return (
    slug.length >= SLUG_MIN_LENGTH &&
    slug.length <= SLUG_MAX_LENGTH &&
    SLUG_PATTERN.test(slug) &&
    !RESERVED_SLUGS.includes(slug)
  );
}

/**
 * A link name from an institute's English name (SS-6b.5): its Latin letters and digits (accents
 * dropped, Bangla digits made ASCII), lower-cased, the words joined by single hyphens, cut at a
 * word within 40 characters. Empty when that is not a valid link name (too short, reserved, or no
 * Latin letter or digit at all): the person types one.
 */
export function suggestSlug(nameEn: string): string {
  const words = toAsciiDigits(nameEn)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = '';
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > SLUG_MAX_LENGTH) {
      // One word longer than the whole: cut it; otherwise stop at the last whole word.
      if (!slug) slug = word.slice(0, SLUG_MAX_LENGTH);
      break;
    }
    slug = next;
  }
  return isInstituteSlug(slug) ? slug : '';
}
