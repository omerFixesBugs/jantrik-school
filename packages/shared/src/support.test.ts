import { describe, expect, it } from 'vitest';
import {
  createSupportTicketSchema,
  platformCloseTrialRequestSchema,
  platformSupportReplySchema,
  supportReplySchema,
} from './support-schema.js';
import { SUPPORT_LIMITS, hasNewReply, statusAfterInstituteReply } from './support.js';

// Phase 2 item 7b (docs/plans/phase2.md → P2-7b): the "new reply" mark, the status an institute
// reply leads to, and the bounds the CHECKs take.

describe('support tickets', () => {
  const at = (iso: string) => new Date(iso);

  it('a Jantrik reply after the last time the institute looked is new', () => {
    const last = { lastMessageBy: 'PLATFORM' as const, lastMessageAt: at('2027-01-02T10:00:00Z') };
    expect(hasNewReply({ ...last, instituteSeenAt: null })).toBe(true);
    expect(hasNewReply({ ...last, instituteSeenAt: at('2027-01-02T09:00:00Z') })).toBe(true);
    expect(hasNewReply({ ...last, instituteSeenAt: at('2027-01-02T10:00:00Z') })).toBe(false);
    expect(
      hasNewReply({ ...last, lastMessageBy: 'INSTITUTE', instituteSeenAt: null }),
    ).toBe(false);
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
      createSupportTicketSchema.safeParse({ subject: 'Fine', category: 'NOPE', body: 'x' })
        .success,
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

  it('Jantrik replies WAITING unless RESOLVED; a note closes a trial request', () => {
    expect(platformSupportReplySchema.parse({ body: 'Done' }).status).toBe('WAITING');
    expect(platformSupportReplySchema.safeParse({ body: 'x', status: 'CLOSED' }).success).toBe(
      false,
    );
    expect(platformCloseTrialRequestSchema.safeParse({ note: 'no' }).success).toBe(false);
    expect(platformCloseTrialRequestSchema.safeParse({ note: 'Called them' }).success).toBe(true);
  });
});
