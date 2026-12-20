/**
 * Support tickets (phase 2 item 7b, docs/plans/phase2.md → P2-7b; docs/platform.md → Support): an
 * institute's OWNER/ADMIN ask Jantrik, Jantrik answers. Views and rules; the request schemas are
 * in support-schema.ts. Every limit matches a CHECK on the support tables.
 */

import { UPLOAD_MAX_BYTES, type FileRef } from './files.js';

/** What a ticket is about. */
export const SUPPORT_CATEGORIES = [
  'QUESTION',
  'PROBLEM',
  'DATA_FIX',
  'BILLING',
  'IDEA',
  'OTHER',
] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/**
 * P2-7b.4: OPEN (new, or the institute replied: Jantrik's turn), WAITING (Jantrik replied: the
 * institute's turn), RESOLVED (Jantrik says done; an institute reply reopens it), CLOSED (by either
 * side; final: open a new ticket).
 */
export const SUPPORT_STATUSES = ['OPEN', 'WAITING', 'RESOLVED', 'CLOSED'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/** Jantrik's reply sets WAITING unless it chooses RESOLVED. */
export const SUPPORT_REPLY_STATUSES = ['WAITING', 'RESOLVED'] as const;
export type SupportReplyStatus = (typeof SUPPORT_REPLY_STATUSES)[number];

/** Who wrote a message: the institute or Jantrik ("Jantrik support" to the institute). */
export type SupportAuthor = 'INSTITUTE' | 'PLATFORM';

export const SUPPORT_LIMITS = {
  /** A subject: one line, 3–150 characters (CHECK support_tickets_subject). */
  subjectMin: 3,
  subject: 150,
  /** A message: 1–5000 characters, line breaks allowed (CHECK support_ticket_messages_body). */
  body: 5000,
  /** New tickets per institute and day (its own day), P2-7b.5: 429 TICKET_LIMIT past it. */
  perDay: 10,
  /** The institute's list: the latest activity first, at most this many (`cut` past it). */
  list: 200,
  /** A thread: the newest messages, at most this many (`messageCount` says how many there are). */
  thread: 300,
  /** A note closing a trial request (the platform), 3–500 characters. */
  noteMin: 3,
  note: 500,
  /**
   * Screenshots a ticket may carry, across all its institute messages (the owner's decision of
   * 20 Dec 2026; CHECK support_ticket_screenshots_position): 422 SCREENSHOT_LIMIT past it.
   */
  screenshots: 3,
  /** The largest screenshot sent (422 SCREENSHOT_TOO_LARGE past it); stored re-encoded, ≤ 1 MB. */
  screenshotBytes: UPLOAD_MAX_BYTES,
} as const;

/**
 * What the screenshot picker offers: images only (the server decides by the bytes, never by the
 * name or the type the browser sends; SVG, GIF, HEIC and anything else: 422 IMAGE_INVALID).
 */
export const SUPPORT_SCREENSHOT_ACCEPT = 'image/png,image/jpeg,image/webp';

// ───────────────────────────── The institute's views ─────────────────────────────

/** A ticket in the institute's list (GET /support/tickets). */
export interface SupportTicketListItem {
  id: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  createdAt: string;
  lastMessageAt: string;
  lastMessageBy: SupportAuthor;
  /** A Jantrik reply the institute has not opened yet (P2-7b.6). */
  newReply: boolean;
}

export interface SupportTicketList {
  items: SupportTicketListItem[];
  /** More tickets than the list shows (SUPPORT_LIMITS.list). */
  cut: boolean;
}

/**
 * A message as the institute sees it: its own members by name, Jantrik's as "Jantrik support"
 * (`authorName` null; never an admin's name or id, P2-7b.5).
 */
export interface SupportMessageView {
  id: string;
  author: SupportAuthor;
  authorName: string | null;
  authorNameBn: string | null;
  body: string;
  createdAt: string;
  /**
   * The screenshots sent with it (an institute message only), in order. The image comes from
   * GET /support/tickets/:id/screenshots/:fileId (OWNER/ADMIN; never a public URL).
   */
  screenshots: FileRef[];
}

/** A ticket with its thread (GET /support/tickets/:id, which marks Jantrik's replies seen). */
export interface SupportTicketDetail {
  id: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  createdAt: string;
  lastMessageAt: string;
  closedAt: string | null;
  /**
   * When anything of the ticket last changed (a message, a status), not the seen mark: a close
   * sends it back, and a ticket changed since is not closed unseen (409 STALE).
   */
  updatedAt: string;
  openedBy: { name: string | null; nameBn: string | null };
  /** The newest SUPPORT_LIMITS.thread messages, oldest first. */
  messages: SupportMessageView[];
  /** Every message of the thread (more than `messages` when it was cut). */
  messageCount: number;
  /** Screenshots on the whole ticket (at most SUPPORT_LIMITS.screenshots). */
  screenshotCount: number;
}

/** GET /support/unread: tickets with a Jantrik reply not opened yet (the dashboard notice). */
export interface SupportUnread {
  tickets: number;
}

// ───────────────────────────── The platform's views ─────────────────────────────

/** The institute a ticket or request belongs to: the columns the platform already reads. */
export interface PlatformSupportInstitute {
  id: string;
  name: string;
  slug: string;
}

/** A ticket in the platform's inbox (GET /platform/support/tickets). */
export interface PlatformSupportTicketItem {
  id: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  createdAt: string;
  lastMessageAt: string;
  lastMessageBy: SupportAuthor;
  closedAt: string | null;
  institute: PlatformSupportInstitute;
}

/** A message as Jantrik sees it: the writer's name on both sides. */
export interface PlatformSupportMessage {
  id: string;
  author: SupportAuthor;
  authorName: string | null;
  authorNameBn: string | null;
  body: string;
  createdAt: string;
  /**
   * The screenshots the institute sent with it, in order: ids only. Each opens through
   * GET /platform/support/tickets/:id/screenshots/:fileId, and each view is audited.
   */
  screenshots: { id: string }[];
}

export interface PlatformSupportTicketDetail {
  id: string;
  number: number;
  subject: string;
  category: SupportCategory;
  status: SupportStatus;
  createdAt: string;
  lastMessageAt: string;
  lastMessageBy: SupportAuthor;
  closedAt: string | null;
  /** As the institute's: a status change or a RESOLVED reply sends it back (409 STALE). */
  updatedAt: string;
  institute: PlatformSupportInstitute & { status: string };
  openedBy: { name: string | null; nameBn: string | null } | null;
  messages: PlatformSupportMessage[];
  messageCount: number;
}

/** GET /platform/support/count: OPEN tickets (Jantrik's turn), the platform nav's count. */
export interface PlatformSupportCount {
  open: number;
}

export const TRIAL_REQUEST_STATUSES = ['OPEN', 'CLOSED'] as const;
export type TrialRequestStatus = (typeof TRIAL_REQUEST_STATUSES)[number];

/** A module trial request in the platform's inbox (GET /platform/trial-requests, P2-7b.8). */
export interface PlatformTrialRequest {
  id: string;
  institute: PlatformSupportInstitute & { status: string };
  module: string;
  status: TrialRequestStatus;
  requestedBy: { name: string | null; nameBn: string | null };
  requestedAt: string;
  updatedAt: string;
  /** The module is on now. */
  moduleOn: boolean;
  /** The module was switched since the request (its off-period ended, P2-1.7). */
  switchedSince: boolean;
}

/** A Jantrik reply waits for the institute: the "new reply" mark (P2-7b.6). */
export const hasNewReply = (t: {
  lastMessageBy: SupportAuthor;
  lastMessageAt: Date;
  instituteSeenAt: Date | null;
}): boolean =>
  t.lastMessageBy === 'PLATFORM' &&
  (t.instituteSeenAt === null || t.instituteSeenAt.getTime() < t.lastMessageAt.getTime());

/**
 * The status after an institute reply (P2-7b.4): a ticket that waited for the institute, or that
 * Jantrik resolved, becomes OPEN (Jantrik's turn). A CLOSED ticket takes no reply (null).
 */
export const statusAfterInstituteReply = (status: SupportStatus): SupportStatus | null =>
  status === 'CLOSED' ? null : 'OPEN';
