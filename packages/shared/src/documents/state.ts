// Whether an issued document is valid (sprint 1 P9a, decision P9-I): computed, never copied. The
// database's document_validity() holds the same rule for the public verification function
// (packages/db/test/document-verify.test.ts checks that they agree).

import type { RegisteredDocumentKind } from './serial.js';

/** The student statuses (the database enum `student_status`). */
export const DOCUMENT_STUDENT_STATUSES = [
  'ACTIVE',
  'INACTIVE',
  'GRADUATED',
  'TRANSFERRED',
  'DROPPED_OUT',
] as const;
export type DocumentStudentStatus = (typeof DOCUMENT_STUDENT_STATUSES)[number];

/** Why a live document does not count: the student left (an ID card), came back (a TC) or was deactivated. */
export type NotValidReason = 'LEFT' | 'RETURNED' | 'DEACTIVATED';

export type DocumentStateValue =
  | { state: 'VALID'; why: null }
  | { state: 'REVOKED'; why: null }
  | { state: 'NOT_VALID'; why: NotValidReason };

/** What the public page shows (S32): VALID or REVOKED, never why. */
export type PublicDocumentStatus = 'VALID' | 'REVOKED';

export function documentState(
  kind: RegisteredDocumentKind,
  row: { revoked: boolean; status: DocumentStudentStatus; deactivated: boolean },
): DocumentStateValue {
  if (row.revoked) return { state: 'REVOKED', why: null };
  if (row.deactivated) return { state: 'NOT_VALID', why: 'DEACTIVATED' };
  if (kind === 'ID_CARD' && row.status !== 'ACTIVE') return { state: 'NOT_VALID', why: 'LEFT' };
  if (kind === 'TC' && row.status === 'ACTIVE') return { state: 'NOT_VALID', why: 'RETURNED' };
  return { state: 'VALID', why: null };
}

export function publicDocumentStatus(state: DocumentStateValue): PublicDocumentStatus {
  return state.state === 'VALID' ? 'VALID' : 'REVOKED';
}
