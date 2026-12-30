import type { MeContext, ModuleKey, Role } from '@jantrik/shared';
import {
  BanknoteIcon,
  BedDoubleIcon,
  BlocksIcon,
  BookMarkedIcon,
  BookOpenCheckIcon,
  BusIcon,
  CalculatorIcon,
  CalendarClockIcon,
  ClipboardCheckIcon,
  ClipboardPenLineIcon,
  CreditCardIcon,
  ReceiptTextIcon,
  CalendarCheckIcon,
  HandHeartIcon,
  HouseIcon,
  IdCardIcon,
  LayoutDashboardIcon,
  LibraryBigIcon,
  LifeBuoyIcon,
  MegaphoneIcon,
  MessageSquareTextIcon,
  NotebookPenIcon,
  PackageIcon,
  PhoneForwardedIcon,
  ScanLineIcon,
  Settings2Icon,
  Trash2Icon,
  TreePalmIcon,
  UserCogIcon,
  UsersIcon,
  WalletIcon,
  type LucideIcon,
} from 'lucide-react';

export type NavKey =
  | 'dashboard'
  | 'notices'
  | 'leave'
  | 'broadcasts'
  | 'students'
  | 'admission'
  | 'admissionFollowUps'
  | 'attendance'
  | 'kiosk'
  | 'fees'
  | 'donations'
  | 'accounts'
  | 'payroll'
  | 'myPayslips'
  | 'boarding'
  | 'exams'
  | 'hifz'
  | 'lessonEval'
  | 'routine'
  | 'diary'
  | 'library'
  | 'transport'
  | 'assets'
  | 'documents'
  | 'setup'
  | 'plan'
  | 'billing'
  | 'support'
  | 'staff'
  | 'recycleBin'
  | 'website';

/** Sidebar groups, in display order. */
export type NavGroup = 'overview' | 'academic' | 'accounts' | 'admin';
export const NAV_GROUPS: NavGroup[] = ['overview', 'academic', 'accounts', 'admin'];

export interface NavItem {
  key: NavKey;
  href: string;
  icon: LucideIcon;
  group: NavGroup;
  /** Product module the page belongs to (CLAUDE.md rule 3). */
  module: ModuleKey;
  /**
   * Modules it needs besides its own (SS-2a.6): the admission CRM's pages read admission's cycles
   * and classes, so it needs ADMISSION too. Missing one hides the item and locks its pages.
   */
  needs?: ModuleKey[];
  /** Roles that may open it; undefined = any member. */
  roles?: Role[];
  /** A module whose screens are not built yet: the sidebar says "soon" (never a dead end). */
  soon?: boolean;
  /**
   * Only in an institute that signed itself up (`MeContext.selfServe`, SS-15): a platform-made
   * one's plan is the platform's (/billing, self-serve step 5a).
   */
  selfServe?: boolean;
}

const STAFF: Role[] = ['OWNER', 'ADMIN', 'TEACHER'];

/** Roles that work in the institute (everyone except guardians and students). */
export const STAFF_ROLES: Role[] = ['OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF'];

export const isStaff = (roles: Role[]): boolean => roles.some((r) => STAFF_ROLES.includes(r));

/** The person's own password page (staff only), reached from the user menu, not the sidebar. */
export const PASSWORD_PATH = '/account/password';

/** The role to show under a person's name: the most senior one they hold. */
export function primaryRole(roles: Role[]): Role | null {
  const order: Role[] = [...STAFF_ROLES, 'GUARDIAN', 'STUDENT'];
  return order.find((r) => roles.includes(r)) ?? null;
}

/** Single source of truth for the sidebar and for page gates. Mirrors the API's guards. */
export const NAV_ITEMS: NavItem[] = [
  {
    key: 'dashboard',
    href: '/dashboard',
    icon: LayoutDashboardIcon,
    group: 'overview',
    module: 'CORE',
  },
  {
    // Every member reads the board; managing it is OWNER/ADMIN (the pages check). Module NOTICES
    // since self-serve step 2a (SS-2a.1), with the SMS broadcasts.
    key: 'notices',
    href: '/notices',
    icon: MegaphoneIcon,
    group: 'overview',
    module: 'NOTICES',
    roles: [...STAFF_ROLES, 'GUARDIAN'],
  },
  {
    // Staff leave (build program item 10a): everyone who works here applies and sees their own;
    // OWNER/ADMIN decide, keep the types and read the register (the pages narrow, the API refuses).
    key: 'leave',
    href: '/leave',
    icon: TreePalmIcon,
    group: 'overview',
    module: 'CORE',
    roles: STAFF_ROLES,
  },
  {
    key: 'broadcasts',
    href: '/broadcasts',
    icon: MessageSquareTextIcon,
    group: 'overview',
    module: 'NOTICES',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    key: 'students',
    href: '/students',
    icon: UsersIcon,
    group: 'academic',
    module: 'CORE',
    roles: STAFF,
  },
  {
    // Admission cycles, applications, tests and offers: module ADMISSION (SS-2a.1).
    key: 'admission',
    href: '/admission',
    icon: ClipboardPenLineIcon,
    group: 'academic',
    module: 'ADMISSION',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    // The admission CRM's follow-ups (phase 2 item 3, P2-3.10): every staff role, as a counselor
    // may be anyone who works here; the API narrows them to the enquiries assigned to them. Module
    // ADMISSION_CRM (the owner's decision of 20 Dec 2026), and ADMISSION too (SS-2a.6); the leads'
    // pages gate on this item.
    key: 'admissionFollowUps',
    href: '/admission/follow-ups',
    icon: PhoneForwardedIcon,
    group: 'academic',
    module: 'ADMISSION_CRM',
    needs: ['ADMISSION'],
    roles: STAFF_ROLES,
  },
  {
    key: 'attendance',
    href: '/attendance',
    icon: CalendarCheckIcon,
    group: 'academic',
    module: 'ATTENDANCE',
    roles: STAFF,
  },
  {
    // The card kiosk (phase 2 item 9b-2, P2-9.17): its picker; the kiosk itself has no shell. The
    // kiosk API's roles, so a dedicated STAFF account can open one (STAFF has no attendance pages).
    key: 'kiosk',
    href: '/attendance/kiosk',
    icon: ScanLineIcon,
    group: 'academic',
    module: 'ATTENDANCE',
    roles: ['OWNER', 'ADMIN', 'STAFF'],
  },
  {
    // The class routine (build program item 9): CORE; OWNER/ADMIN edit, teachers read their own
    // week and their sections', the accountant reads (guardians see their child's on the dashboard).
    key: 'routine',
    href: '/routine',
    icon: CalendarClockIcon,
    group: 'academic',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT'],
  },
  {
    key: 'fees',
    href: '/fees',
    icon: WalletIcon,
    group: 'accounts',
    module: 'FEES',
    roles: ['OWNER', 'ADMIN', 'ACCOUNTANT'],
  },
  {
    // Lillah, zakat and donation funds (madrasa pack 2a, docs/donations.md): module DONATIONS;
    // OWNER/ADMIN/ACCOUNTANT (MD-15; the pages narrow setup, voids and payouts to OWNER/ADMIN).
    key: 'donations',
    href: '/donations',
    icon: HandHeartIcon,
    group: 'accounts',
    module: 'DONATIONS',
    roles: ['OWNER', 'ADMIN', 'ACCOUNTANT'],
  },
  {
    // The books (build program item 3, docs/accounts.md): module ACCOUNTS; OWNER/ADMIN/ACCOUNTANT
    // (AC-9; the pages narrow setup, the opening balances and voids to OWNER/ADMIN, the lock date
    // to the OWNER).
    key: 'accounts',
    href: '/accounts',
    icon: CalculatorIcon,
    group: 'accounts',
    module: 'ACCOUNTS',
    roles: ['OWNER', 'ADMIN', 'ACCOUNTANT'],
  },
  {
    // Payroll (build program item 4, docs/payroll.md): module PAYROLL; OWNER/ADMIN/ACCOUNTANT
    // prepare (PY-3, PY-29; setup and payout accounts OWNER/ADMIN, approval and voids the OWNER).
    key: 'payroll',
    href: '/payroll',
    icon: BanknoteIcon,
    group: 'accounts',
    module: 'PAYROLL',
    roles: ['OWNER', 'ADMIN', 'ACCOUNTANT'],
  },
  {
    // A person's own payslips (PY-3): any staff role while PAYROLL is on.
    key: 'myPayslips',
    href: '/me/payslips',
    icon: ReceiptTextIcon,
    group: 'overview',
    module: 'PAYROLL',
    roles: STAFF_ROLES,
  },
  {
    // Boarding and food (madrasa pack 2b, docs/boarding.md): module BOARDING; OWNER/ADMIN manage,
    // ACCOUNTANT reads (MB-13; the pages hide the writes from the accountant, the API refuses them)
    // and writes the bazar ledger (BZ-2).
    key: 'boarding',
    href: '/boarding',
    icon: BedDoubleIcon,
    group: 'accounts',
    module: 'BOARDING',
    roles: ['OWNER', 'ADMIN', 'ACCOUNTANT'],
  },
  {
    key: 'exams',
    href: '/exams',
    icon: BookOpenCheckIcon,
    group: 'academic',
    module: 'EXAMS',
    roles: STAFF,
  },
  {
    // The Hifz tracker (madrasa pack 1b): a halaqa's teachers and OWNER/ADMIN; module HIFZ.
    key: 'hifz',
    href: '/hifz',
    icon: BookMarkedIcon,
    group: 'academic',
    module: 'HIFZ',
    roles: STAFF,
  },
  {
    // Daily lesson evaluation (build program item 2): a section's and its subjects' teachers,
    // OWNER/ADMIN; module LESSON_EVAL.
    key: 'lessonEval',
    href: '/lesson-eval',
    icon: ClipboardCheckIcon,
    group: 'academic',
    module: 'LESSON_EVAL',
    roles: STAFF,
  },
  {
    // Homework and the class diary (build program item 10b): a section's and its subjects'
    // teachers, OWNER/ADMIN; module DIARY.
    key: 'diary',
    href: '/diary',
    icon: NotebookPenIcon,
    group: 'academic',
    module: 'DIARY',
    roles: STAFF,
  },
  {
    // The library (phase 2 item 4, docs/library.md): module LIBRARY; every staff role searches
    // the catalogue, OWNER/ADMIN and the keepers they name lend (the API narrows).
    key: 'library',
    href: '/library',
    icon: LibraryBigIcon,
    group: 'academic',
    module: 'LIBRARY',
    roles: STAFF_ROLES,
  },
  {
    // Transport (phase 2 item 5, docs/transport.md): module TRANSPORT (P2-MK.5); every staff role
    // reads the routes and their students, OWNER/ADMIN change them (the API narrows).
    key: 'transport',
    href: '/transport',
    icon: BusIcon,
    group: 'academic',
    module: 'TRANSPORT',
    roles: STAFF_ROLES,
  },
  {
    // Document templates and ID cards (sprint 1 P8), OWNER/ADMIN (P8-E): module DOCUMENTS since
    // self-serve step 2a (CORE before, S3; SS-2a.1).
    key: 'documents',
    href: '/documents',
    icon: IdCardIcon,
    group: 'academic',
    module: 'DOCUMENTS',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    // The asset register (phase 2 item 6, docs/assets.md): module ASSETS; every staff role finds
    // an asset and reports a problem, OWNER/ADMIN keep the register (the API narrows).
    key: 'assets',
    href: '/assets',
    icon: PackageIcon,
    group: 'admin',
    module: 'ASSETS',
    roles: STAFF_ROLES,
  },
  {
    key: 'setup',
    href: '/setup',
    icon: Settings2Icon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    // The institute's plan (phase 2 item 1, P2-1.6): the trial's days left, the modules it has and
    // has not (an owner asks for a trial), and the setup checklist's switch. OWNER/ADMIN.
    key: 'plan',
    href: '/plan',
    icon: BlocksIcon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    // The owner's plan and Jantrik's invoices (self-serve step 5a, SS-5a.12): a self-serve
    // institute's owners only, read-only too (a lapsed trial chooses its plan here). The API's
    // guard is OWNER; a platform-made institute's owner never sees it (PageGate, as here).
    key: 'billing',
    href: '/billing',
    icon: CreditCardIcon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER'],
    selfServe: true,
  },
  {
    // Support tickets (phase 2 item 7b, P2-7b): the institute asks Jantrik and reads its answers.
    // OWNER/ADMIN; the API's guard is the same.
    key: 'support',
    href: '/support',
    icon: LifeBuoyIcon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    key: 'staff',
    href: '/staff',
    icon: UserCogIcon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN'],
  },
  {
    // The recycle bin (phase 2 item 7a, docs/recycle-bin.md): deleted questions, draft papers and
    // routine versions kept 30 days; OWNER/ADMIN look and restore (the deletes stay each module's).
    key: 'recycleBin',
    href: '/recycle-bin',
    icon: Trash2Icon,
    group: 'admin',
    module: 'CORE',
    // A teacher's own deleted items, "Items you deleted" (the owner's decision of 20 Dec 2026).
    roles: ['OWNER', 'ADMIN', 'TEACHER'],
  },
  {
    // The institute website builder (phase 2 item 8c, docs/website.md): the editor and its preview
    // behind the login, nothing public yet; module CORE, OWNER/ADMIN (P2-8c.9, P2-8c.11). The
    // shell already carries the house icon (its breadcrumb), so the item adds no icon.
    key: 'website',
    href: '/website',
    icon: HouseIcon,
    group: 'admin',
    module: 'CORE',
    roles: ['OWNER', 'ADMIN'],
  },
];

/** The item's module and those it needs (SS-2a.6), in that order. */
const modulesOf = (item: NavItem): ModuleKey[] => [item.module, ...(item.needs ?? [])];

export function canSee(
  item: NavItem,
  ctx: Pick<MeContext, 'modules' | 'roles'> & { selfServe?: boolean },
): boolean {
  if (item.selfServe && !ctx.selfServe) return false;
  if (!modulesOf(item).every((m) => ctx.modules.includes(m))) return false;
  return roleAllowed(item, ctx.roles);
}

/** The person's roles may open the item (whether or not its module is on). */
export const roleAllowed = (item: NavItem, roles: Role[]): boolean =>
  !item.roles || item.roles.some((r) => roles.includes(r));

/**
 * The module the institute has not got that keeps this person from the item, if that is all that
 * does (their role may open it): the page says it is not in the plan (phase 2 item 1, P2-1.5).
 * The item's own module first, then those it needs. Only to staff: a guardian is told "not
 * available" (the plan and asking for a trial are the institute's business, SS-2a).
 */
export function lockedModule(
  item: NavItem,
  ctx: Pick<MeContext, 'modules' | 'roles'>,
): ModuleKey | null {
  if (!roleAllowed(item, ctx.roles) || !isStaff(ctx.roles)) return null;
  return modulesOf(item).find((m) => !ctx.modules.includes(m)) ?? null;
}

export const navItem = (key: NavKey): NavItem => NAV_ITEMS.find((i) => i.key === key)!;

/**
 * An item's page that needs more modules than the item (SS-2a): the fees area's online payments
 * (ONLINE_PAYMENTS). Hidden and locked as the item is. (Exams' marksheets need EXAMS only: the
 * owner's decision of 28 Dec 2026.)
 */
export const withNeeds = (item: NavItem, needs: ModuleKey[] = []): NavItem =>
  needs.length === 0 ? item : { ...item, needs: [...(item.needs ?? []), ...needs] };

const isManager = (roles: Role[]): boolean => roles.includes('OWNER') || roles.includes('ADMIN');

/**
 * The gate of an OWNER/ADMIN page under an item that more roles open (the admission CRM's new
 * enquiry, report and sources pages, and converting an enquiry, under the follow-ups item): open
 * with the item's module to a manager; the locked-module page only for a manager whose institute
 * lacks the module (anyone else is told "not available", as before).
 */
export function managerGate(key: NavKey): {
  allow: (ctx: Pick<MeContext, 'modules' | 'roles'>) => boolean;
  locked: (ctx: Pick<MeContext, 'modules' | 'roles'>) => ModuleKey | null;
} {
  const item = navItem(key);
  return {
    allow: (ctx) => canSee(item, ctx) && isManager(ctx.roles),
    locked: (ctx) => (isManager(ctx.roles) ? lockedModule(item, ctx) : null),
  };
}

/**
 * The nav item a path belongs to (for the top bar title and breadcrumb, and the sidebar's active
 * pill): the longest href that is the path or a folder of it, so /admission/follow-ups is its own
 * item, not /admission's.
 */
export function navItemForPath(
  pathname: string,
  items: readonly NavItem[] = NAV_ITEMS,
): NavItem | undefined {
  let best: NavItem | undefined;
  for (const i of items) {
    if (pathname !== i.href && !pathname.startsWith(`${i.href}/`)) continue;
    if (!best || i.href.length > best.href.length) best = i;
  }
  return best;
}
