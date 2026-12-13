import type { TcRequestDetails, TestimonialRequestDetails } from './leaving-schema.js';

/** Workload item 2 (DR-A; docs/documents.md → Requests): a guardian asks for a TC or a testimonial. */
export const DOCUMENT_REQUEST_KINDS = ['TC', 'TESTIMONIAL'] as const;
export type DocumentRequestKind = (typeof DOCUMENT_REQUEST_KINDS)[number];

/** REQUESTED → APPROVED → ISSUED; REJECTED (with a reason) or CANCELLED (by the guardian). */
export const DOCUMENT_REQUEST_STATUSES = [
  'REQUESTED',
  'APPROVED',
  'ISSUED',
  'REJECTED',
  'CANCELLED',
] as const;
export type DocumentRequestStatus = (typeof DOCUMENT_REQUEST_STATUSES)[number];

/** The statuses of an open request: at most one per student and kind. */
export const OPEN_DOCUMENT_REQUEST_STATUSES = ['REQUESTED', 'APPROVED'] as const;

export type DocumentRequestDetails =
  | { kind: 'TC'; details: TcRequestDetails }
  | { kind: 'TESTIMONIAL'; details: TestimonialRequestDetails };

/** One request, as the guardian and the office see it. */
export type DocumentRequestView = DocumentRequestDetails & {
  id: string;
  status: DocumentRequestStatus;
  student: {
    id: string;
    code: string;
    nameBn: string | null;
    nameEn: string | null;
    /** The class and section now (null: not enrolled this year). */
    classBn: string | null;
    classEn: string | null;
    sectionName: string | null;
    roll: number | null;
  };
  rejectReason: string | null;
  /** Who asked (null once the account is gone); the phone for the office only. */
  requestedBy: { name: string; nameBn: string | null; phone: string | null } | null;
  requestedAt: string;
  /** Who decided: for the office only (null for a guardian). */
  decidedBy: { name: string; nameBn: string | null } | null;
  decidedAt: string | null;
  /** The paper that closed it: its serial, as the register shows it. */
  issued: { id: string; serial: string } | null;
};

export interface DocumentRequestsResponse {
  requests: DocumentRequestView[];
}
