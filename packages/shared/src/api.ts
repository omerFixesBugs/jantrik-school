import type { Role } from './auth.js';
import type { ThemePreset } from './themes.js';
import type { CalendarSettings } from './hijri.js';
import type { ExitKind } from './exits.js';

/** Header the web app sends with the tenant a page was loaded for. */
export const TENANT_HEADER = 'X-Jantrik-Tenant';
/** Error code (409) when that header differs from the access token's tenant. */
export const TENANT_MISMATCH = 'TENANT_MISMATCH';

export type ModuleKey =
  | 'CORE'
  | 'ATTENDANCE'
  | 'FEES'
  | 'EXAMS'
  | 'HIFZ'
  | 'DONATIONS'
  | 'BOARDING'
  /** Daily lesson evaluation (build program item 2): free; not yet on the platform's switches. */
  | 'LESSON_EVAL'
  /** The books (build program item 3): chart of accounts, vouchers, funds, reports; free. */
  | 'ACCOUNTS'
  /** Staff salaries (build program item 4): structures, runs, payslips; free (PY-1). */
  | 'PAYROLL'
  /** Homework and the class diary (build program item 10b): free (HW-1). */
  | 'DIARY'
  /** The admission CRM: leads, sources, follow-ups (phase 2 item 3); its own key since 20 Dec 2026. */
  | 'ADMISSION_CRM'
  /** The library (phase 2 item 4): free (P2-MK.2). */
  | 'LIBRARY'
  /** Transport (phase 2 item 5, docs/transport.md): its routes, pages and the guardian's card. */
  | 'TRANSPORT'
  /** The asset register (phase 2 item 6): free (P2-MK.2). */
  | 'ASSETS'
  /** Admission: cycles, applications, tests, offers, the public form (self-serve 2a, SS-2a.1). */
  | 'ADMISSION'
  /** Notices and SMS broadcasts (self-serve 2a; CORE until then). */
  | 'NOTICES'
  /** Documents: templates, TC, testimonials, the register, ID cards, requests (self-serve 2a). */
  | 'DOCUMENTS'
  /** Online fee payments through the institute's gateway; needs FEES too (SS-2a.5). */
  | 'ONLINE_PAYMENTS';

/** GET /me/context — everything the web shell needs after login or switch. */
export interface MeContext {
  tenant: {
    id: string;
    slug: string;
    name: string;
    defaultLocale: 'bn' | 'en';
    instituteType: { key: string; nameBn: string; nameEn: string };
  };
  /** Tenant's UI labels, e.g. `section` → { bn: 'ব্যাচ', en: 'Batch' } for coaching. */
  labels: Record<string, { bn: string; en: string }>;
  modules: ModuleKey[];
  roles: Role[];
  academicYear: { id: string; name: string; startDate: string; endDate: string } | null;
  /** Today in the tenant's timezone (YYYY-MM-DD). Never use the device date. */
  today: string;
  /** The institute's theme (docs/design.md → Themes). */
  appearance: Appearance;
  /** The Hijri date: shown or not, and the institute's day (docs/calendar.md). */
  calendar: CalendarSettings;
  /**
   * The institute is read-only (ARCHIVED: its exit's access has ended, docs/exit.md): its owners
   * may read and export, nothing else.
   */
  readOnly: boolean;
  /**
   * While read-only: the exit's kind (self-serve step 4a, SS-4a.3), for the strip's wording
   * (TRIAL_LAPSED: the free trial ended). Null when not read-only.
   */
  readOnlyKind: ExitKind | null;
  /**
   * The institute signed itself up (`tenants.origin` SELF_SERVE, SS-15): its owners choose their
   * plan on /billing (self-serve step 5a); a platform-made one's plan is the platform's.
   */
  selfServe: boolean;
}

/** An institute's theme: the preset in force and the owner's accent, if any. */
export interface Appearance {
  /** The preset in force: the owner's choice, else the institute type's default. */
  preset: ThemePreset;
  /** The owner's accent ("#rrggbb"), null for the preset's own. */
  accent: string | null;
  /** What the institute type gives by default (for "reset to default"). */
  typeDefault: ThemePreset;
  /** True while the owner's choice (a preset or an accent) is in force; false after a reset. */
  chosen: boolean;
}

export const STUDENT_STATUSES = [
  'ACTIVE',
  'INACTIVE',
  'GRADUATED',
  'TRANSFERRED',
  'DROPPED_OUT',
] as const;
export type StudentStatus = (typeof STUDENT_STATUSES)[number];

/**
 * How GET /students can be ordered. `class`: class order, then section, then roll; `roll`: roll
 * first (the register's order when one section is chosen). Students with no name or roll, and
 * those not enrolled this year, come last in either direction.
 */
export const STUDENT_SORTS = ['code', 'name', 'class', 'roll'] as const;
export type StudentSort = (typeof STUDENT_SORTS)[number];

export const STUDENTS_PAGE_SIZE = 50;

export interface StudentListItem {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  status: StudentStatus;
  /** The stored photo's id (GET …/photo serves it), or null; a replaced photo has a new id. */
  photoId: string | null;
  enrolment: {
    classLevel: { id: string; nameBn: string; nameEn: string };
    section: { id: string; name: string } | null;
    roll: number | null;
  } | null;
  primaryGuardian: { nameBn: string | null; nameEn: string | null; phone: string } | null;
}

export interface StudentsPage {
  items: StudentListItem[];
  page: number;
  pageSize: number;
  /** Number of students matching the query (on every page). */
  total: number;
}

/** GET /students/summary (OWNER/ADMIN): the dashboard's student figures. */
export interface StudentsSummary {
  /** Today in the institute's timezone. */
  today: string;
  /** Students by status (removed records not counted). */
  byStatus: Record<StudentStatus, number>;
  /**
   * Active students enrolled in the current year, by class, in class order: every active class
   * (empty ones too), and an inactive class only while it still has active students.
   */
  byClass: { classLevel: { id: string; nameBn: string; nameEn: string }; count: number }[];
  /**
   * Student records added per month (admitted or imported; removed ones not counted), the last
   * 12 months in the institute's timezone, oldest first, this month last.
   */
  addedByMonth: { month: string; count: number }[];
}

/** GET /me/children — a guardian's own children in the selected institute. */
export interface GuardianChild {
  id: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  /** The stored photo's id (GET …/photo serves it), or null; a replaced photo has a new id. */
  photoId: string | null;
  status: StudentListItem['status'];
  relation:
    | 'FATHER'
    | 'MOTHER'
    | 'BROTHER'
    | 'SISTER'
    | 'GRANDFATHER'
    | 'GRANDMOTHER'
    | 'UNCLE'
    | 'AUNT'
    | 'OTHER';
  /** Enrolment in the current academic year. */
  enrolment: StudentListItem['enrolment'];
}

/**
 * GET /students/filters — class levels with their sections in the current academic year, and the
 * departments grouping them (build program item 1; empty when the institute has none).
 */
export interface StudentFilters {
  classLevels: {
    id: string;
    nameBn: string;
    nameEn: string;
    departmentId: string | null;
    sections: { id: string; name: string }[];
  }[];
  departments: { id: string; nameBn: string; nameEn: string }[];
}
