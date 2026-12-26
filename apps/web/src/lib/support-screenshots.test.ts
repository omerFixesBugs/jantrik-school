import { describe, expect, it } from 'vitest';
import { checkScreenshots, screenshotsLeft } from './support-screenshots';

// Support screenshots (7b, the owner's decision of 20 Dec 2026): the page checks a choice before
// sending it, with the server's own rules (at most 3 a ticket, 5 MB each, PNG, JPEG or WebP). The
// server still decides by the bytes; this only spares a slow upload that would be refused.

const MB = 1024 * 1024;
const file = (size: number, type = 'image/png') => ({ size, type });

describe('checkScreenshots', () => {
  it('lets up to 3 a ticket through, counting those already attached', () => {
    expect(checkScreenshots([file(10), file(10), file(10)], 0)).toBeNull();
    expect(checkScreenshots([file(10)], 2)).toBeNull();
    expect(checkScreenshots([], 3)).toBeNull();
    expect(checkScreenshots([file(10), file(10)], 2)).toBe('limit');
    expect(checkScreenshots([file(10), file(10), file(10), file(10)], 0)).toBe('limit');
  });

  it('each at most 5 MB', () => {
    expect(checkScreenshots([file(5 * MB)], 0)).toBeNull();
    expect(checkScreenshots([file(10), file(5 * MB + 1)], 0)).toBe('tooLarge');
  });

  it('PNG, JPEG or WebP only (the browser’s type is a hint; the server reads the bytes)', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
      expect(checkScreenshots([file(10, type)], 0)).toBeNull();
    }
    for (const type of ['image/svg+xml', 'image/gif', 'image/heic', 'text/html', '']) {
      expect(checkScreenshots([file(10, type)], 0)).toBe('notImage');
    }
  });

  it('says what is left to attach', () => {
    expect(screenshotsLeft(0)).toBe(3);
    expect(screenshotsLeft(2)).toBe(1);
    expect(screenshotsLeft(3)).toBe(0);
    expect(screenshotsLeft(5)).toBe(0);
  });
});
