import { z } from 'zod';
import type { ModuleKey } from './api.js';
import type { UiLocale } from './format.js';
import { instituteSlugSchema } from './platform.js';
import { SIGNUP_DAILY_CAP_MAX, SIGNUP_MODES, type SignupQueueReason } from './signup.js';

// The platform's sign-up pages (self-serve step 6c, docs/plans/self-serve-saas.md → "Part 2 as
// built: the platform side (6c)"): the settings' card, the requests page and its decisions.

/** PUT /platform/settings/signup (SS-6c.1): the mode and the daily cap, saved together. */
export const platformSignupSettingsSchema = z.strictObject({
  signupMode: z.enum(SIGNUP_MODES),
  signupDailyCap: z.number().int().min(0).max(SIGNUP_DAILY_CAP_MAX),
});
export type PlatformSignupSettingsInput = z.input<typeof platformSignupSettingsSchema>;

/** A sign-up request's state (`signup_state`, SS-6a.6). */
export const SIGNUP_REQUEST_STATES = [
  'RECEIVED',
  'USER_READY',
  'INSTITUTE_READY',
  'COMPLETED',
  'PENDING_APPROVAL',
  'REJECTED',
  'ABANDONED',
] as const;
export type SignupRequestState = (typeof SIGNUP_REQUEST_STATES)[number];

/**
 * The requests page's filter (SS-6c.3), in the page's order: waiting for an admin (the default),
 * rejected, abandoned, unfinished (RECEIVED, USER_READY, INSTITUTE_READY) and completed.
 */
export const SIGNUP_REQUEST_FILTERS = [
  'WAITING',
  'REJECTED',
  'ABANDONED',
  'UNFINISHED',
  'COMPLETED',
] as const;
export type SignupRequestFilter = (typeof SIGNUP_REQUEST_FILTERS)[number];

/** GET /platform/signup-requests (SS-6c.3): one state, newest first; `institute`: its requests. */
export const platformSignupRequestQuerySchema = z.object({
  state: z.enum(SIGNUP_REQUEST_FILTERS).default('WAITING'),
  institute: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PlatformSignupRequestQuery = z.input<typeof platformSignupRequestQuerySchema>;

/**
 * POST /platform/signup-requests/:id/approve (SS-6c.4): nothing, or another link name for the
 * institute (when the request's was taken meanwhile). The modules, the students and the type are
 * the request's: an admin never passes them.
 */
export const platformApproveSignupSchema = z.strictObject({
  slug: instituteSlugSchema.optional(),
});
export type PlatformApproveSignupInput = z.input<typeof platformApproveSignupSchema>;

/**
 * POST /platform/signup-requests/:id/reject (SS-6c.6) and …/release (another trial, SS-6c.7): the
 * admin's reason, kept on the request and in the audit (never sent to the person).
 */
export const platformSignupReasonSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});
export type PlatformSignupReasonInput = z.input<typeof platformSignupReasonSchema>;

/** One row of the requests page (SS-6c.3). */
export interface PlatformSignupRequest {
  id: string;
  state: SignupRequestState;
  /** Why it waits (or waited): the mode, or a cap. */
  queuedReason: SignupQueueReason | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  /** An admin's approval or rejection: when and by whom. */
  decidedAt: string | null;
  decidedBy: string | null;
  rejectReason: string | null;
  /** Another trial granted (SS-6c.7): when, by whom and why. */
  trialReleasedAt: string | null;
  trialReleasedBy: string | null;
  trialReleaseReason: string | null;
  /** The institute, once made: its own name and link name. */
  institute: { id: string; name: string; slug: string } | null;
  /** The names the request gave; null once the person is forgotten (SS-6a.25). */
  instituteNameBn: string | null;
  instituteNameEn: string | null;
  type: { key: string; nameBn: string | null; nameEn: string | null };
  slug: string;
  modules: ModuleKey[];
  studentCount: number | null;
  /** The Terms version the person accepted (an older one is still valid, SS-6c.4). */
  termsVersion: string;
  /** +8801dXXXXXddd while the request has a phone (the database masks it); else null. */
  phoneMasked: string | null;
  locale: UiLocale;
  attempts: number;
  lastError: string | null;
  forgotten: boolean;
  /** A waiting request only: whether its link name is free now (else null). */
  slugFree: boolean | null;
}

export interface PlatformSignupRequestPage {
  items: PlatformSignupRequest[];
  total: number;
  page: number;
  pageSize: number;
}

/** What a decision answers: the page reads the list again. */
export interface PlatformSignupDecision {
  id: string;
  decision: 'APPROVED' | 'REJECTED' | 'TRIAL_RELEASED';
}
