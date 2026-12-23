/**
 * The cards API's request schemas (phase 2 item 9b-1, docs/plans/phase2.md → P2-9.2 to P2-9.5);
 * its views and rules: person-cards.ts. Every limit matches a CHECK on person_cards. A card number
 * travels as typed: the API normalises it with the institute's format (normalizeCardNo).
 */
import { z } from 'zod';
import { DEVICE_PERSON_KINDS } from './devices-api.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { CARD_END_REASONS, CARD_LIST_STATUSES, CARD_NOTE_MAX } from './person-cards.js';

const id = z.uuid().transform((v) => v.toLowerCase());

/** Exactly one of a student and a staff member (by their user id). */
const onePerson = <T extends { studentId?: string; staffUserId?: string }>(v: T) =>
  (v.studentId === undefined) !== (v.staffUserId === undefined);
const onePersonMessage = {
  message: 'Exactly one of studentId and staffUserId',
  path: ['studentId'],
};

/** GET /attendance/cards */
export const personCardsQuerySchema = z.object({
  /** A card number (its digits), a name or a student code. */
  q: z
    .string()
    .max(100)
    .optional()
    .transform((v) => {
      const t = toAsciiDigits(v ?? '').trim();
      return t === '' ? undefined : t;
    }),
  status: z.enum(CARD_LIST_STATUSES).default('ACTIVE'),
  kind: z.enum(DEVICE_PERSON_KINDS).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
export type PersonCardsQuery = z.input<typeof personCardsQuerySchema>;

/** GET /attendance/cards/person?studentId= or ?staffUserId= */
export const cardPersonQuerySchema = z
  .object({ studentId: id.optional(), staffUserId: id.optional() })
  .refine(onePerson, onePersonMessage);

/** An optional one-line note: empty or missing is null. */
const note = z
  .union([
    z.literal(''),
    z.null(),
    z
      .string()
      .refine((v) => isPlainText(v, false), { message: 'invalid_characters' })
      .transform((v) => v.trim())
      .refine((v) => [...v].length <= CARD_NOTE_MAX, {
        message: `At most ${CARD_NOTE_MAX} characters`,
      }),
  ])
  .optional()
  .transform((v) => v || null);

/** POST /attendance/cards: the number as typed or as the reader typed it. */
export const addPersonCardSchema = z
  .object({
    studentId: id.optional(),
    staffUserId: id.optional(),
    cardNo: z.string().max(100),
    note,
  })
  .strict()
  .refine(onePerson, onePersonMessage);
export type AddPersonCardInput = z.input<typeof addPersonCardSchema>;

/** POST /attendance/cards/:id/end: the row's `updatedAt` as last read (an older copy: 409 STALE). */
export const endPersonCardSchema = z
  .object({
    reason: z.enum(CARD_END_REASONS),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export type EndPersonCardInput = z.input<typeof endPersonCardSchema>;

/**
 * GET /attendance/cards/assign-list: `sectionId` (its students in roll order) or `staff=true`;
 * neither lists only the sections.
 */
export const cardAssignListQuerySchema = z
  .object({
    sectionId: id.optional(),
    staff: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
  })
  .refine((v) => !(v.sectionId !== undefined && v.staff), {
    message: 'Either sectionId or staff, not both',
    path: ['staff'],
  });
export type CardAssignListQuery = z.input<typeof cardAssignListQuerySchema>;

/** GET /attendance/cards.csv: names, classes and roles in this language. */
export const personCardsCsvQuerySchema = z.object({ locale: z.enum(['bn', 'en']).default('bn') });
