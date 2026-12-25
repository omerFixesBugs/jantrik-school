import { describe, expect, it } from 'vitest';
import {
  createSupportTicketSchema,
  platformCloseTrialRequestSchema,
  platformSupportListQuerySchema,
  platformSupportReplySchema,
  platformSupportStatusSchema,
  supportCloseSchema,
  supportReplySchema,
} from './support-schema.js';
import {
  SUPPORT_LIMITS,
  SUPPORT_SCREENSHOT_ACCEPT,
  hasNewReply,
  statusAfterInstituteReply,
} from './support.js';

// Phase 2 item 7b (docs/plans/phase2.md → P2-7b): the "new reply" mark, the status an institute
// reply leads to, and the bounds the CHECKs take.

describe('support tickets', () => {
  const at = (iso: string) => new Date(iso);

  it('screenshots (the owner, 20 Dec 2026): at most 3 a ticket, 5 MB each, PNG, JPEG or WebP', () => {
    expect(SUPPORT_LIMITS.screenshots).toBe(3);
    expect(SUPPORT_LIMITS.screenshotBytes).toBe(5 * 1024 * 1024);
    expect(SUPPORT_SCREENSHOT_ACCEPT).toBe('image/png,image/jpeg,image/webp');
  });

  it('a Jantrik reply after the last time the institute looked is new', () => {
    const last = { lastMessageBy: 'PLATFORM' as const, lastMessageAt: at('2027-01-02T10:00:00Z') };
    expect(hasNewReply({ ...last, instituteSeenAt: null })).toBe(true);
    expect(hasNewReply({ ...last, instituteSeenAt: at('2027-01-02T09:00:00Z') })).toBe(true);
    expect(hasNewReply({ ...last, instituteSeenAt: at('2027-01-02T10:00:00Z') })).toBe(false);
    expect(hasNewReply({ ...last, lastMessageBy: 'INSTITUTE', instituteSeenAt: null })).toBe(false);
  });

  it('an institute reply makes it Jantrik’s turn; a closed ticket takes none', () => {
    expect(statusAfterInstituteReply('OPEN')).toBe('OPEN');
    expect(statusAfterInstituteReply('WAITING')).toBe('OPEN');
    expect(statusAfterInstituteReply('RESOLVED')).toBe('OPEN');
    expect(statusAfterInstituteReply('CLOSED')).toBeNull();
  });

  it('a subject is one line of 3–150 characters, trimmed', () => {
    const parse = (subject: string) =>
      createSupportTicketSchema.safeParse({ subject, category: 'QUESTION', body: 'Hello' });
    expect(parse('  Fees report  ').data?.subject).toBe('Fees report');
    expect(parse('ab').success).toBe(false);
    expect(parse('x'.repeat(SUPPORT_LIMITS.subject)).success).toBe(true);
    expect(parse('x'.repeat(SUPPORT_LIMITS.subject + 1)).success).toBe(false);
    expect(parse('two\nlines').success).toBe(false);
    expect(parse('\u202Eevil').success).toBe(false);
    expect(
      createSupportTicketSchema.safeParse({ subject: 'Fine', category: 'NOPE', body: 'x' }).success,
    ).toBe(false);
  });

  it('a message is 1–5000 characters with line breaks, trimmed; never blank', () => {
    expect(supportReplySchema.safeParse({ body: ' a\r\nb ' }).data?.body).toBe('a\nb');
    expect(supportReplySchema.safeParse({ body: '   ' }).success).toBe(false);
    expect(supportReplySchema.safeParse({ body: 'x'.repeat(5000) }).success).toBe(true);
    expect(supportReplySchema.safeParse({ body: 'x'.repeat(5001) }).success).toBe(false);
    expect(supportReplySchema.safeParse({ body: 'bell\u0007' }).success).toBe(false);
    expect(supportReplySchema.safeParse({ body: 'x', extra: 1 }).success).toBe(false);
  });

  it('Jantrik replies WAITING unless RESOLVED, from the page it read; a note closes a trial request', () => {
    const updatedAt = '2026-12-20T10:00:00.123Z';
    expect(platformSupportReplySchema.parse({ body: 'Done', updatedAt }).status).toBe('WAITING');
    expect(platformSupportReplySchema.safeParse({ body: 'Done' }).success).toBe(false);
    expect(
      platformSupportReplySchema.safeParse({ body: 'x', status: 'CLOSED', updatedAt }).success,
    ).toBe(false);
    // A time as the API gives it: UTC, between 2000 and 2100 (the database refuses a year 0000
    // or a +23:59 offset outright).
    for (const bad of [
      '0000-01-01T00:00:00Z',
      '1800-01-01T00:00:00Z',
      '2100-01-01T00:00:00Z',
      '2026-12-20T10:00:00+23:59',
      '2026-12-20T10:00:00+06:00',
      'yesterday',
    ]) {
      expect([
        bad,
        platformSupportStatusSchema.safeParse({ status: 'OPEN', updatedAt: bad }).success,
      ]).toEqual([bad, false]);
      expect([bad, supportCloseSchema.safeParse({ updatedAt: bad }).success]).toEqual([bad, false]);
      expect([bad, platformSupportListQuerySchema.safeParse({ after: bad }).success]).toEqual([
        bad,
        false,
      ]);
    }
    expect(platformSupportStatusSchema.safeParse({ status: 'OPEN', updatedAt }).success).toBe(true);
    expect(platformCloseTrialRequestSchema.safeParse({ note: 'no' }).success).toBe(false);
    expect(platformCloseTrialRequestSchema.safeParse({ note: 'Called them' }).success).toBe(true);
  });
});
