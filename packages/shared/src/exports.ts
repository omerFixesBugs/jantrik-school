import { z } from 'zod';

// An institute's full data export (institute exit X1, docs/exit.md): the owner starts one from
// Setup → Data export (password again, once a day), the worker writes it, the owner downloads it
// for 7 days through one-time links. A platform admin may start one on the owner's written
// request; the file still goes to the owner only.

export const INSTITUTE_EXPORT_STATUSES = [
  'QUEUED',
  'RUNNING',
  'READY',
  'FAILED',
  'EXPIRED',
] as const;
export type InstituteExportStatus = (typeof INSTITUTE_EXPORT_STATUSES)[number];

/** Days an export can be downloaded after it is ready (decision X-E). */
export const EXPORT_DAYS = 7;
/** Seconds a download link works, once (it is made when the owner presses download). */
export const EXPORT_LINK_SECONDS = 120;

/** POST /institute/exports: the owner's password again (decision X-C). */
export const startInstituteExportSchema = z.object({ password: z.string().min(1).max(512) });
export type StartInstituteExportInput = z.infer<typeof startInstituteExportSchema>;

/** POST /platform/institutes/:id/exports: the owner's written request (its reference). */
export const platformExportRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export type InstituteExportRequester =
  { kind: 'OWNER'; userId: string; name: string | null } | { kind: 'PLATFORM'; reason: string };

export interface InstituteExportSummary {
  id: string;
  status: InstituteExportStatus;
  requestedAt: string;
  requestedBy: InstituteExportRequester;
  startedAt: string | null;
  finishedAt: string | null;
  /** Until when it can be downloaded (READY only). */
  expiresAt: string | null;
  /** The ZIP's size in bytes and its SHA-256 (hex), to check the downloaded file. */
  sizeBytes: number | null;
  sha256: string | null;
  fileCount: number | null;
  rowCount: number | null;
  /** A fixed code (FAILED only). */
  failure: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  /** READY and not past `expiresAt`. */
  downloadable: boolean;
}

/** Why a new export cannot start now. */
export type InstituteExportBlock = 'IN_PROGRESS' | 'DAILY_LIMIT' | 'PASSWORD_NOT_SET' | null;

/** GET /institute/exports. */
export interface InstituteExportList {
  exports: InstituteExportSummary[];
  /** null when the owner may start one now. */
  blockedBy: InstituteExportBlock;
}

/** POST /institute/exports/:id/link: a one-time path on the API, valid EXPORT_LINK_SECONDS. */
export interface InstituteExportLink {
  path: string;
  expiresAt: string;
}

/** GET /platform/institutes/:id/exports: metadata only. */
export interface PlatformInstituteExport {
  id: string;
  status: InstituteExportStatus;
  requestedAt: string;
  requestedOn: string;
  byPlatform: boolean;
  requestReason: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
  sizeBytes: number | null;
  failure: string | null;
  downloadCount: number;
}
