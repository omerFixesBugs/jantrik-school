import type { ModuleKey } from './api.js';
import type { IsoDate } from './dates.js';
import type { OnboardingStep } from './onboarding.js';

// Self-serve UX (phase 2 item 1, docs/plans/phase2.md → P2-1): the owner's setup checklist, the
// trial's days left and the modules an institute does not have yet (with a trial request that only
// tells Jantrik). Nothing here changes an institute's modules or its plan.

// ───────────────────────────── The setup checklist ─────────────────────────────

/**
 * Every step, in the order an institute usually does them. Each is worked out from data the
 * institute already has (never ticked by hand): attendance and sms need ATTENDANCE, fees FEES and
 * exams EXAMS (P2-1.1).
 */
export const SETUP_CHECKLIST_STEPS = [
  'profile',
  'year',
  'classes',
  'subjects',
  'staff',
  'students',
  'attendance',
  'sms',
  'fees',
  'exams',
] as const;
export type SetupChecklistStep = (typeof SETUP_CHECKLIST_STEPS)[number];

/** The module a step needs; the others need only CORE. */
const STEP_MODULE: Partial<Record<SetupChecklistStep, string>> = {
  attendance: 'ATTENDANCE',
  sms: 'ATTENDANCE',
  fees: 'FEES',
  exams: 'EXAMS',
};

/** The steps that apply to an institute with these modules on, in order. */
export function setupChecklistStepsFor(modules: readonly string[]): SetupChecklistStep[] {
  return SETUP_CHECKLIST_STEPS.filter((s) => {
    const needs = STEP_MODULE[s];
    return !needs || modules.includes(needs);
  });
}

/** GET /setup/checklist (OWNER, ADMIN). */
export interface SetupChecklist {
  /** The steps that apply, in order, each done or not. */
  steps: { key: SetupChecklistStep; done: boolean }[];
  done: number;
  total: number;
  /** The first step not done yet; null once all are. */
  nextStep: SetupChecklistStep | null;
  /** An owner hid the checklist from the dashboard (for the whole institute). */
  hidden: boolean;
  /** The setup wizard while it is open (institutes the platform created), else null. */
  wizard: { nextStep: OnboardingStep | null } | null;
}

/** The checklist's figures from its steps. */
export function setupChecklistSummary(
  steps: SetupChecklist['steps'],
): Pick<SetupChecklist, 'done' | 'total' | 'nextStep'> {
  return {
    done: steps.filter((s) => s.done).length,
    total: steps.length,
    nextStep: steps.find((s) => !s.done)?.key ?? null,
  };
}

// ───────────────────────────── The trial ─────────────────────────────

/** GET /plan/trial (OWNER, ADMIN): null unless the institute is in its trial with an end date. */
export interface TrialStatus {
  trial: {
    /** The trial's last day. */
    endsOn: IsoDate;
    /** Calendar days from today (the institute's) to the last day: 0 on it, below 0 after it. */
    daysLeft: number;
  } | null;
}

/**
 * GET /plan/package (OWNER, ADMIN, SS-2c.8): the institute's package, read only, while it pays by
 * one (null otherwise). Its names and modules as copied; no price.
 */
export interface PlanPackageView {
  package: { nameBn: string; nameEn: string; modules: LockableModule[] } | null;
}

/** Calendar days from `today` to the trial's last day (0 on that day, negative after it). */
export function trialDaysLeft(today: IsoDate, endsOn: IsoDate): number {
  return Math.round(
    (Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}

// ───────────────────────────── Modules not in the plan ─────────────────────────────

/**
 * The modules an institute can be without (CORE is always on): the platform's switches
 * (`PLATFORM_MODULES`, kept apart here because platform.ts carries zod; a test keeps them equal).
 * /plan, the locked-module page and the trial requests name each, so each must have pages someone
 * can open: a nav item whose module is not here renders a blank page while it is off.
 */
export const LOCKABLE_MODULES = [
  'ATTENDANCE',
  'FEES',
  'EXAMS',
  'HIFZ',
  'DONATIONS',
  'BOARDING',
  'LESSON_EVAL',
  'ACCOUNTS',
  'PAYROLL',
  'DIARY',
  'ADMISSION_CRM',
  'LIBRARY',
  'TRANSPORT',
  'ASSETS',
  'ADMISSION',
  'NOTICES',
  'DOCUMENTS',
  'ONLINE_PAYMENTS',
] as const satisfies readonly ModuleKey[];
export type LockableModule = (typeof LOCKABLE_MODULES)[number];

export const isLockableModule = (key: string): key is LockableModule =>
  (LOCKABLE_MODULES as readonly string[]).includes(key);

/**
 * Modules that do nothing without another (SS-2a.5, SS-2a.6): their routes require both. The
 * platform allows switching one on alone and says so next to the switch. On alone, it is not
 * billed either (the owner, 28 Dec 2026, SS-2b.10): the database's `module_needs()` holds the same
 * pairs (a db test pins them). Here, not in platform.ts, so /plan can use it without zod.
 */
export const MODULE_NEEDS: Readonly<Partial<Record<LockableModule, LockableModule>>> = {
  ONLINE_PAYMENTS: 'FEES',
  ADMISSION_CRM: 'ADMISSION',
};

/**
 * The modules on while the module each needs is off (`MODULE_NEEDS`), in the modules' order: they
 * do nothing and are not billed until it is on (SS-2b.10). The plan and billing screens warn about
 * each one.
 */
export function modulesNotBilled(
  enabled: readonly string[],
): { module: LockableModule; needs: LockableModule }[] {
  return LOCKABLE_MODULES.flatMap((module) => {
    const needs = MODULE_NEEDS[module];
    return needs && enabled.includes(module) && !enabled.includes(needs) ? [{ module, needs }] : [];
  });
}

/** An open trial request (GET /plan/module-requests, OWNER and ADMIN). */
export interface ModuleTrialRequestView {
  id: string;
  module: LockableModule;
  /** When the owner asked. */
  requestedAt: string;
}
