// The issued documents register (sprint 1 P9a, docs/documents.md → The register): the API's
// answers and request bodies, and the public verification answer.

import { z } from 'zod';
import type { PersonRef } from '../attendance.js';
import type { IsoDate } from '../dates.js';
import { toAsciiDigits } from '../digits.js';
import type { DocumentData, DocumentImageRef } from './data.js';
import type { DocumentPerson, PrintTemplate } from './api.js';
import { PRINT_MAX_STUDENTS } from './api.js';
import type { Layout } from './layout.js';
import { REGISTERED_KINDS } from './pages.js';
import type { RegisteredDocumentKind } from './serial.js';
import type { DocumentStateValue, PublicDocumentStatus } from './state.js';

/** Why a document was revoked (the database enum `document_revoke_reason`, decision P9-L). */
export const DOCUMENT_REVOKE_REASONS = [
  'LOST',
  'DAMAGED',
  'WRONG_DATA',
  'REPLACED',
  'CANCELLED',
  'OTHER',
] as const;
export type DocumentRevokeReason = (typeof DOCUMENT_REVOKE_REASONS)[number];
/** The reasons a person picks: REPLACED is set only by a reissue. */
export const CHOSEN_REVOKE_REASONS = [
  'LOST',
  'DAMAGED',
  'WRONG_DATA',
  'CANCELLED',
  'OTHER',
] as const satisfies readonly DocumentRevokeReason[];

/** The register's page size (50 a page). */
export const REGISTER_PAGE_SIZE = 50;
/** Documents issued in one request (one section, decision P9 global constraints). */
export const ISSUE_MAX = PRINT_MAX_STUDENTS;

/** The register's states: VALID, REVOKED, or NOT_VALID with why (computed, P9-I). */
export const REGISTER_STATES = ['VALID', 'REVOKED', 'NOT_VALID'] as const;
export type RegisterState = (typeof REGISTER_STATES)[number];

/** GET /documents/issued?kind&year&state&q&studentId&page */
export const issuedRegisterQuerySchema = z.strictObject({
  kind: z.enum(REGISTERED_KINDS).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  state: z.enum(REGISTER_STATES).optional(),
  /** A serial (`ID-2026-0412`), a student code or part of a name; Bangla digits accepted. */
  q: z
    .string()
    .transform((v) => toAsciiDigits(v).replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(100))
    .optional(),
  studentId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type IssuedRegisterQuery = z.output<typeof issuedRegisterQuerySchema>;

const note = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.string().max(500))
  .optional()
  .transform((v) => (v ? v : undefined));

/** POST /documents/issued/:id/revoke */
export const revokeDocumentSchema = z.strictObject({
  reason: z.enum(CHOSEN_REVOKE_REASONS),
  note,
});
export type RevokeDocumentInput = z.output<typeof revokeDocumentSchema>;

/** POST /documents/issued/:id/reissue: the old one is revoked with this reason. */
export const reissueDocumentSchema = revokeDocumentSchema;
export type ReissueDocumentInput = RevokeDocumentInput;

/** POST /documents/id-cards/issue */
export const idCardIssueSchema = z.strictObject({
  templateId: z.uuid(),
  studentIds: z.array(z.uuid()).min(1).max(2000),
  /** Also revoke live cards (REPLACED) and issue new ones (S31). */
  replace: z.boolean().default(false),
});
export type IdCardIssueInput = z.output<typeof idCardIssueSchema>;

/** A document in the register's list. */
export interface IssuedDocumentItem {
  id: string;
  kind: RegisteredDocumentKind;
  /** `ID-2026-0412` (ASCII always). */
  serial: string;
  student: { id: string; code: string; nameBn: string | null; nameEn: string | null };
  /** The student's names and class as issued (the public page shows these). */
  nameBn: string | null;
  nameEn: string | null;
  classAtIssue: { bn: string | null; en: string | null };
  issuedOn: IsoDate;
  issuedBy: PersonRef | null;
  state: DocumentStateValue;
  printCount: number;
  lastPrintedAt: string | null;
  revokedAt: string | null;
  revokeReason: DocumentRevokeReason | null;
}

export interface IssuedDocumentPage {
  items: IssuedDocumentItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** GET /documents/issued/:id: the row, its snapshot, the template version and the chain. */
export interface IssuedDocumentDetail extends IssuedDocumentItem {
  templateId: string;
  templateVersion: number;
  data: DocumentData;
  revokeNote: string | null;
  revokedBy: PersonRef | null;
  reissueOf: { id: string; serial: string } | null;
  reissuedAs: { id: string; serial: string } | null;
}

/** Whether each image of the snapshot is still the same file (P9-J: only those print). */
export interface SnapshotImages {
  photo: boolean;
  logo: boolean;
  signature: boolean;
  seal: boolean;
}

/** POST /documents/issued/:id/print: one more print of exactly what was issued. */
export interface IssuedDocumentPrint {
  id: string;
  kind: RegisteredDocumentKind;
  serial: string;
  /** The version the document was issued with (P8-B), never the template's current one. */
  template: PrintTemplate;
  /** The snapshot, with the serial, the code's text and the duplicate mark filled in. */
  data: DocumentData;
  /** WEB_PUBLIC_URL/v/<code>: what the QR holds (computed, never stored). */
  verifyUrl: string;
  /** Printed after the issue day (P9-J). */
  duplicate: boolean;
  unchanged: SnapshotImages;
  printCount: number;
}

/** One issued ID card in a section's print (P8's print data, extended). */
export interface IssuedCardPrint {
  documentId: string;
  serial: string;
  verifyUrl: string;
  /** The template version it was issued with (its layout is in `versions`). */
  version: number;
  data: DocumentData;
  unchanged: SnapshotImages;
}

/** POST /documents/id-cards/issue: what was issued, skipped and replaced. */
export interface IdCardIssueResult {
  issued: { studentId: string; documentId: string; serial: string }[];
  /** Students who already have a live card (without `replace`). */
  alreadyIssued: { studentId: string; serial: string }[];
  /** Students who are not active (left, inactive) or deactivated: no card. */
  skipped: { studentId: string; why: 'NOT_ACTIVE' | 'DEACTIVATED' | 'NOT_FOUND' }[];
  /** Live cards revoked as REPLACED (with `replace`). */
  replaced: { studentId: string; serial: string }[];
}

/** A student of an ID card print: the live data, and the live card when one was issued. */
export interface IdCardPrintStudent extends DocumentPerson {
  card: IssuedCardPrint | null;
}

/** Older versions of the print's template that issued cards were printed with. */
export type IdCardVersionLayouts = Record<string, { front: Layout; back: Layout | null }>;

/** A live card the print leaves out: issued with another design (reprint it from the register). */
export interface IdCardElsewhere {
  studentId: string;
  documentId: string;
  serial: string;
}

/** The images a snapshot names, for the unchanged check. */
export type SnapshotImageRefs = Record<keyof SnapshotImages, DocumentImageRef | null>;

/** GET /public/verify/:code (S32): exactly these fields, nothing else. */
export interface PublicVerification {
  institute: { name: string };
  kind: RegisteredDocumentKind;
  serial: string;
  student: { nameBn: string | null; nameEn: string | null };
  classAtIssue: { bn: string | null; en: string | null };
  issuedOn: IsoDate;
  status: PublicDocumentStatus;
}
