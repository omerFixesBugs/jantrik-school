// The issued documents register (sprint 1 P9a, docs/documents.md → The register): the API's
// answers and the public verification answer. No zod here: the web imports these; the request
// schemas are in register-schema.ts.

import type { PersonRef } from '../attendance.js';
import type { IsoDate } from '../dates.js';
import type { DocumentData, DocumentImageRef } from './data.js';
import type { DocumentPerson, PrintTemplate } from './api.js';
import { PRINT_MAX_STUDENTS } from './api.js';
import type { Layout } from './layout.js';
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

/**
 * Characters taken out of the public fields at issue (review of #56, 7; the rule of layout.ts's
 * isPlainText, and more): C0 and C1 controls, the bidi embeddings, overrides, isolates and marks
 * (U+061C, U+200E, U+200F, U+202A–202E, U+2066–2069), the invisible word joiner and operators
 * (U+2060–2064) and the BOM. ZWNJ and ZWJ (U+200C, U+200D) stay: Bangla uses them to shape
 * conjuncts.
 */
const HIDDEN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** A surrogate without its pair (not valid Unicode; jsonb refuses it). */
const LONE_SURROGATES = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
/** Line breaks and tabs fold into a space (before the controls go, so words stay apart). */
const BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

/**
 * A name or class as the public verification page may show it: the hidden characters above out,
 * white space folded into one space, trimmed, at most `max` characters; nothing left is null.
 */
export function publicDocumentText(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined) return null;
  const text = value
    .replace(LONE_SURROGATES, '')
    .replace(BREAKS, ' ')
    .replace(HIDDEN, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? [...text].slice(0, max).join('') : null;
}

/** The register's page size (50 a page). */
export const REGISTER_PAGE_SIZE = 50;
/** Documents issued in one request (one section, decision P9 global constraints). */
export const ISSUE_MAX = PRINT_MAX_STUDENTS;

/** The register's states: VALID, REVOKED, or NOT_VALID with why (computed, P9-I). */
export const REGISTER_STATES = ['VALID', 'REVOKED', 'NOT_VALID'] as const;
export type RegisterState = (typeof REGISTER_STATES)[number];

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
  /**
   * A marksheet whose class was republished (or unpublished) since its issue (computed, P9-O): its
   * marks may differ from the results now. It stays valid; a reprint shows the issued marks.
   * Always false for the other kinds.
   */
  changedSinceIssue: boolean;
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

/**
 * GET /public/verify/:code for a paper of an institute that uses Jantrik, read-only ones included
 * (S32): exactly these fields, nothing else.
 */
export interface PublicDocumentVerification {
  institute: { name: string };
  kind: RegisteredDocumentKind;
  serial: string;
  student: { nameBn: string | null; nameEn: string | null };
  classAtIssue: { bn: string | null; en: string | null };
  issuedOn: IsoDate;
  status: PublicDocumentStatus;
}

/**
 * GET /public/verify/:code for a paper of an institute that has left Jantrik (deleted): never
 * "revoked" (the owner's request of 6 Dec 2026); only that it left and its registered name
 * (proposed, decisions-pending VX-b). Jantrik can no longer check the paper, so nothing of it is
 * answered.
 */
export interface PublicInstituteLeftVerification {
  status: 'INSTITUTE_LEFT';
  institute: { name: string };
}

/** GET /public/verify/:code (200): a paper's answer, or that its institute left (by `status`). */
export type PublicVerification = PublicDocumentVerification | PublicInstituteLeftVerification;

/** The answer to a batch of testimonials (workload item 3): the papers to print at once. */
export interface TestimonialBatchResult {
  /** Each issued testimonial as its first print, in the order asked. */
  issued: IssuedDocumentPrint[];
  /** Already holding a live testimonial for that exam and year: not issued again. */
  alreadyIssued: { studentId: string; serial: string; documentId: string }[];
  /** Not issued: deactivated, or not this institute's student. */
  skipped: { studentId: string; why: 'DEACTIVATED' | 'NOT_FOUND' | 'REQUEST_FEE_UNPAID' }[];
}
