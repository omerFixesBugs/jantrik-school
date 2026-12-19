import type { PersonRef } from './attendance.js';
import { addDays, type IsoDate } from './dates.js';
import { toAsciiDigits } from './digits.js';

// The library (phase 2 item 4, docs/plans/phase2.md → P2-4, docs/library.md): titles and their
// copies, each copy's accession number (its barcode), lending to students and staff, returns,
// renewals and the overdue list. No zod here (the browser imports it); the request schemas are in
// library-schema.ts, the barcode in code128.ts.

// ───────────────────────────── States and limits ─────────────────────────────

/** Where a physical copy is (P2-4.5). ON_LOAN only through a loan. */
export const LIBRARY_COPY_STATES = [
  'AVAILABLE',
  'ON_LOAN',
  'LOST',
  'DAMAGED',
  'WITHDRAWN',
] as const;
export type LibraryCopyState = (typeof LIBRARY_COPY_STATES)[number];

/** The states a person sets by hand (never ON_LOAN: that is an issue). */
export const LIBRARY_SETTABLE_STATES = ['AVAILABLE', 'LOST', 'DAMAGED', 'WITHDRAWN'] as const;
export type LibrarySettableState = (typeof LIBRARY_SETTABLE_STATES)[number];

/** How a loan ended. */
export const LIBRARY_LOAN_ENDS = ['RETURNED', 'LOST'] as const;
export type LibraryLoanEnd = (typeof LIBRARY_LOAN_ENDS)[number];

/** Who borrows (P2-4.6). */
export const LIBRARY_MEMBER_KINDS = ['STUDENT', 'STAFF'] as const;
export type LibraryMemberKind = (typeof LIBRARY_MEMBER_KINDS)[number];

/** A title's language (P2-4.3). */
export const LIBRARY_LANGUAGES = ['bn', 'en', 'ar', 'other'] as const;
export type LibraryLanguage = (typeof LIBRARY_LANGUAGES)[number];

/** Limits; each matches a CHECK on the library tables (or is the API's own rule). */
export const LIBRARY_LIMITS = {
  title: 300,
  authors: 300,
  publisher: 200,
  edition: 60,
  shelf: 60,
  note: 1000,
  stateNote: 500,
  closeNote: 500,
  categoryName: 60,
  categories: 50,
  accessionNo: 30,
  /**
   * A number typed in for a new copy: at most this long, so its Code 128 bars stay wide enough to
   * print and scan on a 62 mm label. Auto numbers are shorter; lookups still take up to 30.
   */
  typedAccessionNo: 18,
  accessionPrefix: 8,
  /** Copies added at once (P2-4.11). */
  copiesAtOnce: 200,
  /** An issue date at most this many days back (a paper register carried over, P2-4.8). */
  backdateDays: 60,
  /** A due date at most this many days after the issue. */
  dueDays: 366,
  /** The most borrowed report's longest range (P2-4.10). */
  reportDays: 366,
  /** Rows of the overdue list and its CSV at most. */
  overdueRows: 5000,
  /** Labels printed at once. */
  labels: 480,
  /** A member's history on their page: the newest loans. */
  history: 200,
} as const;

/** The rules an institute starts with (P2-4.7), until OWNER/ADMIN save their own. */
export const LIBRARY_DEFAULT_SETTINGS = {
  studentLoanDays: 14,
  staffLoanDays: 30,
  studentMaxLoans: 2,
  staffMaxLoans: 5,
  maxRenewals: 2,
  accessionPrefix: 'L',
} as const;

/** The settings' limits (the CHECKs on library_settings). */
export const LIBRARY_SETTING_RANGES = {
  loanDays: { min: 1, max: 365 },
  maxLoans: { min: 1, max: 50 },
  maxRenewals: { min: 0, max: 10 },
} as const;

/** The categories an institute starts with (P2-4.3), in this order; its own list from then on. */
export const DEFAULT_LIBRARY_CATEGORIES: readonly { nameBn: string; nameEn: string }[] = [
  { nameBn: 'পাঠ্যবই', nameEn: 'Textbooks' },
  { nameBn: 'গল্প ও উপন্যাস', nameEn: 'Stories and novels' },
  { nameBn: 'কবিতা', nameEn: 'Poetry' },
  { nameBn: 'বিজ্ঞান', nameEn: 'Science' },
  { nameBn: 'ইতিহাস', nameEn: 'History' },
  { nameBn: 'জীবনী', nameEn: 'Biography' },
  { nameBn: 'ধর্ম', nameEn: 'Religion' },
  { nameBn: 'অভিধান ও রেফারেন্স', nameEn: 'Dictionaries and reference' },
  { nameBn: 'শিশু-কিশোর', nameEn: "Children's books" },
  { nameBn: 'অন্যান্য', nameEn: 'Other' },
];

/** The copy states' names as the screens show them (the web's messages match); the CSV uses them. */
export const LIBRARY_COPY_STATE_LABELS: Readonly<
  Record<LibraryCopyState, { bn: string; en: string }>
> = {
  AVAILABLE: { bn: 'আছে', en: 'Available' },
  ON_LOAN: { bn: 'ধার দেওয়া', en: 'On loan' },
  LOST: { bn: 'হারানো', en: 'Lost' },
  DAMAGED: { bn: 'নষ্ট', en: 'Damaged' },
  WITHDRAWN: { bn: 'বাতিল', en: 'Withdrawn' },
};

// ───────────────────────────── Accession numbers and ISBNs ─────────────────────────────

const ACCESSION = /^[A-Z0-9][A-Z0-9./-]{0,29}$/;

/**
 * An accession number as typed or scanned (P2-4.4): Bangla digits to ASCII, trimmed, upper case;
 * null when it is not one (the CHECK's pattern). A scanner types the label's text exactly.
 */
export function normalizeAccessionNo(raw: string): string | null {
  const v = toAsciiDigits(raw).trim().toUpperCase();
  return ACCESSION.test(v) ? v : null;
}

/** The counter's number `n` with the institute's prefix: `L-000123` (just digits with no prefix). */
export function accessionNumber(prefix: string, n: number): string {
  const digits = String(n).padStart(6, '0');
  return prefix ? `${prefix}-${digits}` : digits;
}

/**
 * An ISBN as typed (P2-4.3): Bangla digits to ASCII, spaces and hyphens dropped, `x` as `X`;
 * the ASCII form when it is a valid ISBN-10 or ISBN-13 (its check digit right), else null.
 */
export function normalizeIsbn(raw: string): string | null {
  const v = toAsciiDigits(raw).replace(/[\s-]/g, '').toUpperCase();
  if (/^[0-9]{9}[0-9X]$/.test(v)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const d = v[i] === 'X' ? 10 : Number(v[i]);
      sum += d * (10 - i);
    }
    return sum % 11 === 0 ? v : null;
  }
  if (/^97[89][0-9]{10}$/.test(v)) {
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(v[i]) * (i % 2 === 0 ? 1 : 3);
    return sum % 10 === 0 ? v : null;
  }
  return null;
}

/** A title cut to fit a label (P2-4.4): whole characters, an ellipsis when cut. */
export function labelTitle(title: string, max = 40): string {
  const chars = [...title.trim()];
  return chars.length <= max
    ? chars.join('')
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

// ───────────────────────────── The rules ─────────────────────────────

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function libraryDaysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Days a loan due on `due` is late on `today` (0 when not yet late). */
export function daysOverdue(due: IsoDate, today: IsoDate): number {
  return Math.max(0, libraryDaysBetween(due, today));
}

/** The settings' rules for one kind of member. */
export interface LibraryRules {
  studentLoanDays: number;
  staffLoanDays: number;
  studentMaxLoans: number;
  staffMaxLoans: number;
  maxRenewals: number;
}

export const loanDaysFor = (rules: LibraryRules, kind: LibraryMemberKind): number =>
  kind === 'STUDENT' ? rules.studentLoanDays : rules.staffLoanDays;

export const maxLoansFor = (rules: LibraryRules, kind: LibraryMemberKind): number =>
  kind === 'STUDENT' ? rules.studentMaxLoans : rules.staffMaxLoans;

/** The due date an issue gets by default (P2-4.8): the issue date plus the loan days. */
export const defaultDueOn = (issuedOn: IsoDate, loanDays: number): IsoDate =>
  addDays(issuedOn, loanDays);

/**
 * Why an issue date or due date may not be used (P2-4.8), or null: the issue date is today or up
 * to `backdateDays` earlier; the due date is at least the default and at most a year after the
 * issue.
 */
export function issueDatesProblem(
  issuedOn: IsoDate,
  dueOn: IsoDate,
  today: IsoDate,
  loanDays: number,
): 'ISSUE_DATE' | 'DUE_DATE' | null {
  if (issuedOn > today || issuedOn < addDays(today, -LIBRARY_LIMITS.backdateDays)) {
    return 'ISSUE_DATE';
  }
  if (
    dueOn < defaultDueOn(issuedOn, loanDays) ||
    dueOn > addDays(issuedOn, LIBRARY_LIMITS.dueDays)
  ) {
    return 'DUE_DATE';
  }
  return null;
}

/**
 * A renewal's new due date (P2-4.8): the due date plus the loan days; when an OWNER/ADMIN renews a
 * late loan, from today instead (so it is not still late).
 */
export function renewedDueOn(due: IsoDate, today: IsoDate, loanDays: number): IsoDate {
  return addDays(due < today ? today : due, loanDays);
}

/**
 * A copy may be moved by hand from `from` to `to` (P2-4.5): never to or from ON_LOAN except
 * "lost" while out (which closes the loan); to the same state is no change.
 */
export function copyStateProblem(
  from: LibraryCopyState,
  to: LibrarySettableState,
): 'COPY_ON_LOAN' | 'SAME_STATE' | null {
  if (from === to) return 'SAME_STATE';
  if (from === 'ON_LOAN' && to !== 'LOST') return 'COPY_ON_LOAN';
  return null;
}

/** Only OWNER/ADMIN withdraw a copy, or bring a withdrawn one back (P2-4.5). */
export const stateChangeNeedsAdmin = (from: LibraryCopyState, to: LibrarySettableState): boolean =>
  from === 'WITHDRAWN' || to === 'WITHDRAWN';

// ───────────────────────────── The API's shapes ─────────────────────────────

interface Named {
  id: string;
  nameBn: string;
  nameEn: string | null;
}

/** GET /library/access: what the signed-in person may do here (P2-4.2). */
export interface LibraryAccess {
  /** OWNER/ADMIN: everything. */
  manage: boolean;
  /** A library keeper named by OWNER/ADMIN. */
  keeper: boolean;
  /** Issue, return, renew, the overdue list, members (manage or keeper). */
  circulate: boolean;
}

/** GET /library/settings. */
export interface LibrarySettingsView extends LibraryRules {
  accessionPrefix: string;
  /** The next auto-numbered copy's number (shown in the settings). */
  nextAccessionNo: string;
  /** Null until OWNER/ADMIN first save (the defaults apply). */
  updatedAt: string | null;
}

/** GET /library/categories. */
export interface LibraryCategoryView {
  id: string;
  nameBn: string;
  nameEn: string | null;
  sortOrder: number;
  isActive: boolean;
}

/** GET /library/keepers (OWNER/ADMIN). */
export interface LibraryKeeperView {
  userId: string;
  name: string;
  nameBn: string | null;
  addedAt: string;
  addedBy: PersonRef;
}

/** GET /library/keepers/candidates: active staff with a staff profile. */
export interface LibraryStaffOption {
  userId: string;
  name: string;
  nameBn: string | null;
}

/** One title in the catalogue list. */
export interface LibraryTitleListItem {
  id: string;
  title: string;
  authors: string | null;
  publisher: string | null;
  isbn: string | null;
  language: LibraryLanguage;
  shelf: string | null;
  category: Named | null;
  copies: number;
  available: number;
}

export interface LibraryTitlesPage {
  items: LibraryTitleListItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** A member as the screens show them (a student with their class, or a staff member). */
export interface LibraryMemberRef {
  kind: LibraryMemberKind;
  /** The student's id, or the staff member's user id. */
  id: string;
  nameBn: string | null;
  nameEn: string | null;
  /** A student's number (ASCII). */
  studentCode: string | null;
  classLevel: Named | null;
  section: { id: string; name: string } | null;
  roll: number | null;
}

/** A copy's open loan as its title page shows it. */
export interface LibraryCopyLoanRef {
  id: string;
  member: LibraryMemberRef;
  issuedOn: IsoDate;
  dueOn: IsoDate;
}

/** One copy on its title's page. */
export interface LibraryCopyView {
  id: string;
  accessionNo: string;
  state: LibraryCopyState;
  stateNote: string | null;
  stateChangedAt: string;
  updatedAt: string;
  loan: LibraryCopyLoanRef | null;
}

/** GET /library/titles/:id. */
export interface LibraryTitleDetail extends LibraryTitleListItem {
  edition: string | null;
  publishedYear: number | null;
  note: string | null;
  createdBy: PersonRef;
  createdAt: string;
  /** Sent back with an edit (409 STALE if older). */
  updatedAt: string;
  copyList: LibraryCopyView[];
  today: IsoDate;
}

/** GET /library/copies/lookup?accessionNo=: a scanned copy, its title and any open loan. */
export interface LibraryCopyLookup {
  id: string;
  accessionNo: string;
  state: LibraryCopyState;
  title: { id: string; title: string; authors: string | null };
  loan: (LibraryCopyLoanRef & { renewals: number }) | null;
  today: IsoDate;
}

/** A loan in a member's list, the overdue list and the results of a write. */
export interface LibraryLoanView {
  id: string;
  copy: { id: string; accessionNo: string };
  title: { id: string; title: string; authors: string | null };
  member: LibraryMemberRef;
  issuedOn: IsoDate;
  dueOn: IsoDate;
  renewals: number;
  issuedBy: PersonRef;
  closedAt: string | null;
  closedOn: IsoDate | null;
  closedAs: LibraryLoanEnd | null;
  closeNote: string | null;
  /** Days late today (0 when not), for open loans; days it was late when returned, for closed. */
  daysOverdue: number;
}

/** POST /library/loans and the return and renewal routes: the loan after the write. */
export interface LibraryLoanResult {
  loan: LibraryLoanView;
  copyState: LibraryCopyState;
  today: IsoDate;
}

/** A member found (GET /library/members). */
export interface LibraryMemberHit extends LibraryMemberRef {
  /** Open loans now, and how many of them are late. */
  openLoans: number;
  overdueLoans: number;
  /** Staff: their roles here. */
  roles: string[];
}

/** GET /library/members/students/:id and /staff/:userId. */
export interface LibraryMemberDetail extends LibraryMemberHit {
  /** May borrow (active, enrolled this year for a student). */
  active: boolean;
  maxLoans: number;
  loanDays: number;
  open: LibraryLoanView[];
  /** Closed loans, newest first: the newest LIBRARY_LIMITS.history at most. */
  history: LibraryLoanView[];
  historyTotal: number;
  /** A student's primary guardian's phone (E.164), for the keeper to call. */
  guardianPhone: string | null;
  today: IsoDate;
}

/** One row of the overdue list (P2-4.9). */
export interface LibraryOverdueRow extends LibraryLoanView {
  /** A student's primary guardian's phone (E.164). */
  guardianPhone: string | null;
  /** A staff member's roles. */
  roles: string[];
}

/** GET /library/overdue. */
export interface LibraryOverdue {
  today: IsoDate;
  rows: LibraryOverdueRow[];
  /** More matched than the list holds. */
  truncated: boolean;
}

/** A recent issue or return on the home page. */
export interface LibraryActivity {
  kind: 'ISSUED' | 'RETURNED' | 'LOST';
  at: string;
  loanId: string;
  title: string;
  accessionNo: string;
  member: LibraryMemberRef;
}

/** GET /library/summary (P2-4.10). */
export interface LibrarySummary {
  today: IsoDate;
  titles: number;
  copies: number;
  byState: Record<LibraryCopyState, number>;
  overdue: number;
  dueToday: number;
  recent: LibraryActivity[];
}

/** GET /library/most-borrowed?from&to. */
export interface LibraryMostBorrowed {
  from: IsoDate;
  to: IsoDate;
  rows: { title: { id: string; title: string; authors: string | null }; loans: number }[];
}

/** GET /library/classes: this year's classes and their sections (the filters of the desk). */
export interface LibraryClassOption {
  id: string;
  nameBn: string;
  nameEn: string | null;
  sections: { id: string; name: string }[];
}

/** GET /library/labels: copies to print (not withdrawn). */
export interface LibraryLabel {
  copyId: string;
  accessionNo: string;
  title: string;
  state: LibraryCopyState;
}

/** The empty count of every state (the summary's start). */
export const emptyCopyStateCounts = (): Record<LibraryCopyState, number> => ({
  AVAILABLE: 0,
  ON_LOAN: 0,
  LOST: 0,
  DAMAGED: 0,
  WITHDRAWN: 0,
});
