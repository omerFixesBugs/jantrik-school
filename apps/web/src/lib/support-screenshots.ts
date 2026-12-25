import { SUPPORT_LIMITS, SUPPORT_SCREENSHOT_ACCEPT } from '@jantrik/shared';

// Support screenshots (7b, the owner's decision of 20 Dec 2026): a choice is checked before it is
// sent, with the server's own rules (at most SUPPORT_LIMITS.screenshots a ticket, 5 MB each, PNG,
// JPEG or WebP). The server still decides by the bytes; this only spares a slow upload it would
// refuse.

/** Why a choice of screenshots cannot be sent. */
export type ScreenshotProblem = 'limit' | 'tooLarge' | 'notImage';

const TYPES = new Set(SUPPORT_SCREENSHOT_ACCEPT.split(','));

/** The first problem with sending `files` to a ticket that has `attached` already, or null. */
export function checkScreenshots(
  files: readonly { size: number; type: string }[],
  attached: number,
): ScreenshotProblem | null {
  if (attached + files.length > SUPPORT_LIMITS.screenshots) return 'limit';
  if (files.some((f) => !TYPES.has(f.type))) return 'notImage';
  if (files.some((f) => f.size > SUPPORT_LIMITS.screenshotBytes)) return 'tooLarge';
  return null;
}

/** How many more a ticket with `attached` may take. */
export const screenshotsLeft = (attached: number): number =>
  Math.max(0, SUPPORT_LIMITS.screenshots - attached);

/**
 * The body of a ticket or reply with screenshots: its text fields, then the images in the field
 * the API reads (`screenshots`). Without images the page sends JSON as before.
 */
export function screenshotForm(fields: Record<string, string>, files: readonly File[]): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  for (const file of files) form.append('screenshots', file);
  return form;
}
