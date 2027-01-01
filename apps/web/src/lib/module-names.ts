import type { LockableModule } from '@jantrik/shared';
import type { NavKey } from '@/lib/navigation';

// A module's name, from the `modules` and `nav` messages: pure, so a page with no institute (the
// sign-up page, self-serve step 6b) names the modules as /plan and /billing do. lib/plan.ts
// re-exports these beside its hooks.

/**
 * Each module's page in the sidebar: its name comes from there (nav.<key>), unless OWN_NAME.
 * Online payments have no page of their own (they live in the fees area): OWN_NAME only.
 */
export const MODULE_NAV: Record<Exclude<LockableModule, 'ONLINE_PAYMENTS'>, NavKey> = {
  ATTENDANCE: 'attendance',
  FEES: 'fees',
  EXAMS: 'exams',
  HIFZ: 'hifz',
  DONATIONS: 'donations',
  BOARDING: 'boarding',
  LESSON_EVAL: 'lessonEval',
  ACCOUNTS: 'accounts',
  PAYROLL: 'payroll',
  DIARY: 'diary',
  ADMISSION_CRM: 'admissionFollowUps',
  LIBRARY: 'library',
  TRANSPORT: 'transport',
  ASSETS: 'assets',
  ADMISSION: 'admission',
  NOTICES: 'notices',
  DOCUMENTS: 'documents',
};

/**
 * Modules whose name on /plan and their locked page is their own (modules.name.<m>), not their
 * sidebar item's: the CRM's item is its follow-ups, and the module is what the platform calls it,
 * "Admission enquiries (CRM)" (review round 1 of #176: one name for the CRM); NOTICES has two
 * items (notices, SMS broadcasts) and ONLINE_PAYMENTS none (SS-2a.9).
 */
export const OWN_NAME = [
  'ADMISSION_CRM',
  'NOTICES',
  'ONLINE_PAYMENTS',
] as const satisfies readonly LockableModule[];
type OwnNamed = (typeof OWN_NAME)[number];
const ownNamed = (m: LockableModule): m is OwnNamed =>
  (OWN_NAME as readonly LockableModule[]).includes(m);

/** A module's name on /plan and its locked page, from `modules` and `nav` translators. */
export function moduleName(
  m: LockableModule,
  modules: (key: `name.${OwnNamed}`) => string,
  navLabel: (key: NavKey) => string,
): string {
  return ownNamed(m) ? modules(`name.${m}`) : navLabel(MODULE_NAV[m]);
}
