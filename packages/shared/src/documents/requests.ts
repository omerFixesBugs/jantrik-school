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
  /** The fee charged at approval (DR-B); null when free or not yet approved. */
  fee: { amountPaisa: number; owedPaisa: number; cancelled: boolean } | null;
  /** The fee a decision would charge now (REQUESTED only, the office's view; null: free). */
  feeOnApproval: number | null;
  /** Why the paper was issued with the fee unpaid (DR-5; the office's view). */
  feeOverrideReason: string | null;
};

/** GET /documents/requests/fees: each kind's fee, and the heads it may be charged under. */
export interface DocumentRequestFeesView {
  fees: { kind: DocumentRequestKind; feeHeadId: string; amountPaisa: number }[];
  /** Active OTHER heads; empty without the FEES module. */
  heads: { id: string; nameBn: string; nameEn: string }[];
  feesOn: boolean;
}

export interface DocumentRequestsResponse {
  requests: DocumentRequestView[];
}
