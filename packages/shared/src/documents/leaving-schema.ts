// Request bodies of transfer certificates and testimonials (sprint 1 P9b). The API's DTOs; the
// web imports only the zod-free tc.ts and testimonial.ts.

import { z } from 'zod';
import { toAsciiDigits } from '../digits.js';
import { leaveSchema } from '../promotion-schema.js';
import { isPlainText } from './layout.js';
import { DOCUMENT_REQUEST_KINDS } from './requests.js';
import { CHOSEN_REVOKE_REASONS } from './register-api.js';
import { TC_DUES_REASON_MAX, foldText } from './tc.js';
import {
  BOARD_REGISTRATION_MAX,
  BOARD_ROLL_MAX,
  TESTIMONIAL_BATCH_MAX,
  examKey,
  parseGpa,
} from './testimonial.js';

/**
 * A typed string with nothing hidden in it, P8's text rule (review round 1 of #57): no C0 or C1
 * control but line breaks and tabs, no lone surrogate, no bidi control. PostgreSQL refuses a NUL
 * (a 500 before); the others only hide or reorder what the paper shows.
 */
const plain = () =>
  z.string().refine((v) => isPlainText(v, true), { message: 'invalid_characters' });

/** Text a person typed: trimmed, spaces folded, 1 to `max` characters. */
const text = (max: number) =>
  plain()
    .transform((v) => v.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1).max(max));

/** Optional text: empty is none. */
const optionalText = (max: number) =>
  plain()
    .transform(foldText)
    .pipe(z.string().max(max))
    .nullish()
    .transform((v) => (v ? v : null));

/** An identifier typed with ASCII or Bangla digits: stored ASCII, upper case, no spaces. */
const identifier = (max: number) =>
  z
    .string()
    .transform((v) => toAsciiDigits(v).replace(/\s+/g, '').toUpperCase())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .regex(/^[0-9A-Z][0-9A-Z/-]*$/),
    );

/** `2024`, `2024-25` or `2024-2025`: one year, or two consecutive ones (review round 1 of #57). */
function consecutiveSession(session: string): boolean {
  const [first, second] = session.split('-');
  if (second === undefined) return true;
  const start = Number(first);
  return second.length === 2 ? Number(second) === (start + 1) % 100 : Number(second) === start + 1;
}

const revocation = {
  reason: z.enum(CHOSEN_REVOKE_REASONS),
  note: plain()
    .transform((v) => v.trim())
    .pipe(z.string().max(500))
    .nullish()
    .transform((v) => (v ? v : null)),
};

const tcFields = {
  templateId: z.uuid(),
  /** For a student still ACTIVE: they leave in the TC's own transaction (P9-N). */
  leaving: leaveSchema
    .refine((l) => l.reason === null || isPlainText(l.reason, true), {
      message: 'invalid_characters',
      path: ['reason'],
    })
    .optional(),
  conduct: text(120),
  lastClass: text(120),
  lastExam: optionalText(120),
  remarks: optionalText(500),
  /** The balance the person saw (null: the institute has no FEES); a different one is DUES_CHANGED. */
  expectedBalancePaisa: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  /** Why the TC is issued with dues unpaid (S25): needed above a zero balance, 10–500 characters. */
  duesReason: optionalText(TC_DUES_REASON_MAX),
};

/** POST /documents/tc */
export const tcIssueSchema = z.strictObject({ studentId: z.uuid(), ...tcFields });
export type TcIssueInput = z.output<typeof tcIssueSchema>;

/** POST /documents/tc/:id/reissue: the live TC is revoked with this reason, a corrected one issued. */
export const tcReissueSchema = z.strictObject({ ...revocation, ...tcFields });
export type TcReissueInput = z.output<typeof tcReissueSchema>;

/** The board details as typed: digits in either script, the GPA as typed ("৫.০০"). */
export const boardDetailsSchema = z
  .strictObject({
    exam: text(120),
    board: text(120),
    roll: identifier(BOARD_ROLL_MAX),
    registrationNo: identifier(BOARD_REGISTRATION_MAX),
    session: z
      .string()
      .transform((v) => toAsciiDigits(v).replace(/\s+/g, '').replace(/[–—]/g, '-'))
      .pipe(z.string().regex(/^\d{4}(-\d{2}|-\d{4})?$/))
      .refine(consecutiveSession, { message: 'Consecutive years' }),
    year: z
      .union([z.number(), z.string()])
      .transform((v) => Number(toAsciiDigits(String(v)).trim()))
      // From 1950: alumni ask for testimonials too (review round 1 of #57).
      .pipe(z.number().int().min(1950).max(2100)),
    gpa: z
      .string()
      .nullish()
      .transform((v, ctx) => {
        if (v === null || v === undefined || v.trim() === '') return null;
        const h = parseGpa(v);
        if (h === null) {
          ctx.addIssue({ code: 'custom', message: 'A GPA from 0.00 to 5.00' });
          return z.NEVER;
        }
        return h;
      }),
    resultText: optionalText(120),
  })
  .transform(({ gpa, ...rest }) => ({ ...rest, gpaH: gpa }))
  .refine((b) => b.gpaH !== null || b.resultText !== null, {
    message: 'A GPA or the result in words',
    path: ['gpa'],
  });

const testimonialFields = {
  templateId: z.uuid(),
  board: boardDetailsSchema,
  conduct: text(120),
  remarks: optionalText(500),
};

/**
 * Why a testimonial is issued while the family's request fee is unpaid (DR-5, 10–500 characters,
 * counted as the database counts them); null otherwise. A TC's own dues reason covers its fee.
 */
const requestFeeReason = optionalText(TC_DUES_REASON_MAX).refine(
  (v) => v === null || [...v].length >= 10,
  { message: 'At least 10 characters' },
);

/** POST /documents/testimonials */
export const testimonialIssueSchema = z.strictObject({
  studentId: z.uuid(),
  ...testimonialFields,
  /** The guardian's request it answers (DR-A), if issued from the requests list. */
  requestId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  requestFeeReason,
});
export type TestimonialIssueInput = z.output<typeof testimonialIssueSchema>;

/** POST /documents/testimonials/:id/reissue */
export const testimonialReissueSchema = z.strictObject({
  ...revocation,
  ...testimonialFields,
  requestFeeReason,
});
export type TestimonialReissueInput = z.output<typeof testimonialReissueSchema>;

/** GET /documents/tc/check?studentId */
export const tcCheckQuerySchema = z.strictObject({ studentId: z.uuid() });

/**
 * POST /documents/testimonials/batch (workload item 3): one testimonial each for many students
 * (all the SSC passers), the conduct and remarks shared, each row's own board details (roll,
 * registration number, GPA; the exam, board, session and year are usually alike). A student
 * appears once.
 */
export const testimonialBatchSchema = z
  .strictObject({
    templateId: z.uuid(),
    conduct: text(120),
    remarks: optionalText(500),
    rows: z
      .array(z.strictObject({ studentId: z.uuid(), board: boardDetailsSchema }))
      .min(1)
      .max(TESTIMONIAL_BATCH_MAX),
  })
  .refine((b) => new Set(b.rows.map((r) => r.studentId)).size === b.rows.length, {
    message: 'Each student once',
    path: ['rows'],
  })
  // A spreadsheet filled down by mistake: two students never share a registration number, or a
  // roll in the same exam, of one year (review round 1 of #106).
  .refine((b) => distinct(b.rows.map((r) => `${r.board.year}:${r.board.registrationNo}`)), {
    message: 'A registration number twice',
    path: ['rows'],
  })
  .refine(
    (b) => distinct(b.rows.map((r) => `${r.board.year}:${examKey(r.board.exam)}:${r.board.roll}`)),
    { message: 'A roll twice in one exam', path: ['rows'] },
  );

function distinct(keys: string[]): boolean {
  return new Set(keys).size === keys.length;
}
export type TestimonialBatchInput = z.output<typeof testimonialBatchSchema>;

// ── Requests (workload item 2, DR-A; docs/documents.md → Requests) ──

/** An identifier the guardian may leave blank: blank is none. */
const optionalIdentifier = (max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    identifier(max)
      .nullish()
      .transform((v) => v ?? null),
  );

/** A TC request: why the child leaves, and where to (optional). */
export const tcRequestDetailsSchema = z.strictObject({
  reason: text(300),
  newInstitute: optionalText(200),
});
export type TcRequestDetails = z.output<typeof tcRequestDetailsSchema>;

/** A testimonial request: the board exam it speaks of; these prefill the office's form. */
export const testimonialRequestDetailsSchema = z.strictObject({
  exam: text(120),
  year: z
    .union([z.number(), z.string()])
    .transform((v) => Number(toAsciiDigits(String(v)).trim()))
    .pipe(z.number().int().min(1950).max(2100)),
  roll: optionalIdentifier(BOARD_ROLL_MAX),
  registrationNo: optionalIdentifier(BOARD_REGISTRATION_MAX),
});
export type TestimonialRequestDetails = z.output<typeof testimonialRequestDetailsSchema>;

/** POST /me/children/:id/document-requests (a guardian; DR-1): the details checked by kind. */
export const createDocumentRequestSchema = z
  .strictObject({
    kind: z.enum(DOCUMENT_REQUEST_KINDS),
    details: z.record(z.string(), z.unknown()),
  })
  .transform((v, ctx) => {
    const schema = v.kind === 'TC' ? tcRequestDetailsSchema : testimonialRequestDetailsSchema;
    const parsed = schema.safeParse(v.details);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ code: 'custom', message: issue.message, path: ['details', ...issue.path] });
      }
      return z.NEVER;
    }
    const details: TcRequestDetails | TestimonialRequestDetails = parsed.data;
    return { kind: v.kind, details };
  });
export type CreateDocumentRequestInput = z.output<typeof createDocumentRequestSchema>;

/** POST /documents/requests/:id/reject */
export const rejectDocumentRequestSchema = z.strictObject({ reason: text(300) });

/** PUT /documents/requests/fees (DR-B): each kind once; a kind left out is free (DR-4). */
export const documentRequestFeesSchema = z
  .strictObject({
    fees: z
      .array(
        z.strictObject({
          kind: z.enum(DOCUMENT_REQUEST_KINDS),
          feeHeadId: z.uuid(),
          amountPaisa: z.number().int().min(1).max(10_000_000),
        }),
      )
      .max(DOCUMENT_REQUEST_KINDS.length),
  })
  .refine((v) => new Set(v.fees.map((f) => f.kind)).size === v.fees.length, {
    message: 'Each kind once',
    path: ['fees'],
  });
export type DocumentRequestFeesInput = z.output<typeof documentRequestFeesSchema>;

/** GET /documents/requests?status=open|closed (open: REQUESTED and APPROVED). */
export const documentRequestsQuerySchema = z.strictObject({
  status: z.enum(['open', 'closed']).default('open'),
});
