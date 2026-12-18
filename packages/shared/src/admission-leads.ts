import type { PersonRef } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';

// The admission CRM (phase 2 item 3, docs/plans/phase2.md → P2-3, docs/admission.md → Leads):
// enquiries before an application, their sources, stages, follow-ups and timeline. No zod here
// (the browser imports it); the request schemas are in admission-leads-schema.ts.

// ───────────────────────────── Stages and kinds ─────────────────────────────

/** Where a lead stands (P2-3.3). APPLIED is set only by converting it into an application. */
export const ADMISSION_LEAD_STAGES = ['NEW', 'CONTACTED', 'VISITED', 'APPLIED', 'LOST'] as const;
export type AdmissionLeadStage = (typeof ADMISSION_LEAD_STAGES)[number];

/** The stages a person sets by hand or with a contact (never APPLIED). */
export const ADMISSION_LEAD_SETTABLE_STAGES = ['NEW', 'CONTACTED', 'VISITED', 'LOST'] as const;
export type AdmissionLeadSettableStage = (typeof ADMISSION_LEAD_SETTABLE_STAGES)[number];

/** Still being followed up: these count as duplicates and appear in the follow-ups (P2-3.5). */
export const ADMISSION_LEAD_LIVE_STAGES = ['NEW', 'CONTACTED', 'VISITED'] as const;

export const isLiveLeadStage = (stage: AdmissionLeadStage): boolean =>
  (ADMISSION_LEAD_LIVE_STAGES as readonly string[]).includes(stage);

/** How a contact was made (P2-3.4). */
export const ADMISSION_LEAD_CONTACT_KINDS = ['CALL', 'VISIT', 'MESSAGE', 'OTHER'] as const;
export type AdmissionLeadContactKind = (typeof ADMISSION_LEAD_CONTACT_KINDS)[number];

/** A timeline row: a contact, a stage or follow-up changed by hand, or the conversion. */
export const ADMISSION_LEAD_ACTIVITY_KINDS = [
  ...ADMISSION_LEAD_CONTACT_KINDS,
  'CHANGE',
  'CONVERTED',
] as const;
export type AdmissionLeadActivityKind = (typeof ADMISSION_LEAD_ACTIVITY_KINDS)[number];

/** The list's follow-up filter (P2-3.5): before today, today, today and the next six days, none. */
export const ADMISSION_LEAD_FOLLOW_UPS = ['overdue', 'today', 'week', 'none'] as const;
export type AdmissionLeadFollowUpFilter = (typeof ADMISSION_LEAD_FOLLOW_UPS)[number];

/** Limits; each matches a CHECK on the lead tables (or is the API's own rule). */
export const ADMISSION_LEAD_LIMITS = {
  name: 120,
  note: 2000,
  lostReason: 500,
  contactNote: 1000,
  sourceName: 60,
  sources: 50,
  /** A follow-up at most this many days ahead. */
  followUpDays: 366,
  /** A contact logged later: at most this many days back. */
  backdateDays: 30,
  /** The report's longest range, in days. */
  reportDays: 366,
  /** One CSV download's rows at most (the oldest first; `X-Rows-Truncated: true` when cut). */
  csvRows: 10_000,
} as const;

/** The stages' names as the screens show them (the web's messages match them); the CSV uses them. */
export const ADMISSION_LEAD_STAGE_LABELS: Readonly<
  Record<AdmissionLeadStage, { bn: string; en: string }>
> = {
  NEW: { bn: 'নতুন', en: 'New' },
  CONTACTED: { bn: 'যোগাযোগ হয়েছে', en: 'Contacted' },
  VISITED: { bn: 'এসে দেখে গেছেন', en: 'Visited' },
  APPLIED: { bn: 'আবেদন করেছেন', en: 'Applied' },
  LOST: { bn: 'আগ্রহ নেই', en: 'Not interested' },
};

/** The sources an institute starts with (P2-3.2), in this order; its own list from then on. */
export const DEFAULT_ADMISSION_LEAD_SOURCES: readonly { nameBn: string; nameEn: string }[] = [
  { nameBn: 'সরাসরি এসেছেন', nameEn: 'Walk-in' },
  { nameBn: 'ফোন কল', nameEn: 'Phone call' },
  { nameBn: 'ফেসবুক', nameEn: 'Facebook' },
  { nameBn: 'ওয়েবসাইট', nameEn: 'Website' },
  { nameBn: 'পরিচিতজনের সুপারিশ', nameEn: 'Referral' },
  { nameBn: 'পোস্টার বা লিফলেট', nameEn: 'Poster or leaflet' },
  { nameBn: 'অন্যান্য', nameEn: 'Other' },
];

// ───────────────────────────── The rules ─────────────────────────────

/**
 * The stage a contact leaves the lead in (P2-3.4): the one chosen; otherwise a new lead becomes
 * CONTACTED (VISITED after a visit), a contacted one VISITED after a visit, anything else stays.
 */
export function stageAfterContact(
  current: AdmissionLeadStage,
  kind: AdmissionLeadContactKind,
  chosen?: AdmissionLeadSettableStage,
): AdmissionLeadStage {
  if (chosen) return chosen;
  if (current === 'NEW') return kind === 'VISIT' ? 'VISITED' : 'CONTACTED';
  if (current === 'CONTACTED' && kind === 'VISIT') return 'VISITED';
  return current;
}

/** Why a lead may not move from `from` to `to`, or null (P2-3.3). */
export function leadStageProblem(
  from: AdmissionLeadStage,
  to: AdmissionLeadStage,
  lostReason: string | null,
): 'LEAD_APPLIED' | 'APPLIED_BY_CONVERT' | 'LOST_REASON_REQUIRED' | null {
  if (from === 'APPLIED') return 'LEAD_APPLIED';
  if (to === 'APPLIED') return 'APPLIED_BY_CONVERT';
  if (to === 'LOST' && !lostReason) return 'LOST_REASON_REQUIRED';
  return null;
}

export type AdmissionLeadFollowUpBucket = 'overdue' | 'today' | 'week' | 'later' | 'none';

/** Where a follow-up date falls from `today` (the institute's calendar day). */
export function followUpBucket(date: IsoDate | null, today: IsoDate): AdmissionLeadFollowUpBucket {
  if (date === null) return 'none';
  if (date < today) return 'overdue';
  if (date === today) return 'today';
  return date <= addDays(today, 6) ? 'week' : 'later';
}

/**
 * The follow-up dates a filter takes, both ends included (null: open). `none` is the leads
 * without a date; `week` is today and the next six days.
 */
export function followUpRange(
  filter: AdmissionLeadFollowUpFilter,
  today: IsoDate,
): { from: IsoDate | null; to: IsoDate | null } | 'none' {
  switch (filter) {
    case 'overdue':
      return { from: null, to: addDays(today, -1) };
    case 'today':
      return { from: today, to: today };
    case 'week':
      return { from: today, to: addDays(today, 6) };
    case 'none':
      return 'none';
  }
}

/** APPLIED ÷ all, as a percentage with one decimal; null without leads (P2-3.9). */
export function conversionPercent(applied: number, total: number): number | null {
  if (total <= 0) return null;
  return Math.round((applied / total) * 1000) / 10;
}

const BENGALI = /[\u0980-\u09FF]/u;

/**
 * A lead's one name as an application's two (the walk-in form's pre-fill, P2-3.7): Bangla script
 * goes to the Bangla name, anything else to the English one.
 */
export function splitLeadName(name: string | null): { bn: string; en: string } {
  const v = (name ?? '').trim();
  if (!v) return { bn: '', en: '' };
  return BENGALI.test(v) ? { bn: v, en: '' } : { bn: '', en: v };
}

// ───────────────────────────── The API's shapes ─────────────────────────────

interface Named {
  id: string;
  nameBn: string;
  nameEn: string | null;
}

/** GET /admission/lead-sources. */
export interface AdmissionLeadSourceView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  sortOrder: number;
  isActive: boolean;
}

/** One lead in a list (and the follow-ups). */
export interface AdmissionLeadListItem {
  id: string;
  childName: string;
  guardianName: string | null;
  /** E.164. */
  phone: string;
  classLevel: { id: string; nameBn: string; nameEn: string };
  cycle: Named | null;
  source: Named;
  stage: AdmissionLeadStage;
  nextFollowUpOn: IsoDate | null;
  counselor: PersonRef | null;
  lastContactAt: string | null;
  createdAt: string;
  applicationId: string | null;
}

export interface AdmissionLeadsPage {
  items: AdmissionLeadListItem[];
  page: number;
  pageSize: number;
  total: number;
  /** The institute's today, for the follow-up badges. */
  today: IsoDate;
}

/** A timeline row (P2-3.4). */
export interface AdmissionLeadActivityView {
  id: string;
  kind: AdmissionLeadActivityKind;
  at: string;
  by: PersonRef;
  note: string | null;
  stageBefore: AdmissionLeadStage;
  stageAfter: AdmissionLeadStage;
  nextFollowUpOn: IsoDate | null;
}

/** GET /admission/leads/:id. */
export interface AdmissionLeadDetail extends AdmissionLeadListItem {
  note: string | null;
  lostReason: string | null;
  application: { id: string; applicationNo: string; status: string } | null;
  appliedAt: string | null;
  createdBy: PersonRef;
  /** Newest first: the newest 200 at most. */
  activities: AdmissionLeadActivityView[];
  /** All of the lead's activities (more than `activities.length` when the timeline is cut). */
  activitiesTotal: number;
  /** The row's last change (ISO): sent back with an edit or a stage change (409 STALE if older). */
  updatedAt: string;
  /** OWNER/ADMIN: may edit, assign and convert (a counselor sees their own lead only). */
  canManage: boolean;
  today: IsoDate;
}

/** GET /admission/leads/follow-ups: the counselor's (or, for OWNER/ADMIN, everyone's). */
export interface AdmissionLeadFollowUps {
  today: IsoDate;
  overdue: AdmissionLeadListItem[];
  dueToday: AdmissionLeadListItem[];
  /** Live leads (theirs, or the filter's) with no follow-up date. */
  withoutDate: number;
}

/** GET /admission/leads/counselors (OWNER/ADMIN): active staff with a staff profile. */
export interface AdmissionLeadCounselor {
  userId: string;
  name: string;
  nameBn: string | null;
}

export type AdmissionLeadStageCounts = Record<AdmissionLeadStage, number>;

export interface AdmissionLeadReportRow {
  source: Named & { isActive: boolean };
  total: number;
  byStage: AdmissionLeadStageCounts;
  /** APPLIED ÷ total, a percentage with one decimal; null without leads. */
  conversionPercent: number | null;
}

/** GET /admission/leads/report?from&to (OWNER/ADMIN): leads made in the range, per source. */
export interface AdmissionLeadReport {
  from: IsoDate;
  to: IsoDate;
  rows: AdmissionLeadReportRow[];
  total: number;
  byStage: AdmissionLeadStageCounts;
  conversionPercent: number | null;
}

/** POST /admission/leads/:id/convert. */
export interface AdmissionLeadConverted {
  lead: AdmissionLeadDetail;
  application: { id: string; applicationNo: string };
}

/** Zero for every stage (the report's start). */
export const emptyStageCounts = (): AdmissionLeadStageCounts => ({
  NEW: 0,
  CONTACTED: 0,
  VISITED: 0,
  APPLIED: 0,
  LOST: 0,
});
