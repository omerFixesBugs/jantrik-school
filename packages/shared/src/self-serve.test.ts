import { describe, expect, it } from 'vitest';
import {
  PLATFORM_MODULES,
  PLATFORM_NEW_INSTITUTE_MODULES,
  PRICED_MODULES,
  tickNewInstituteModule,
} from './platform.js';
import {
  LOCKABLE_MODULES,
  MODULE_NEEDS,
  isLockableModule,
  setupChecklistStepsFor,
  setupChecklistSummary,
  trialDaysLeft,
} from './self-serve.js';
import { moduleTrialRequestSchema, setupChecklistUpdateSchema } from './self-serve-schema.js';

describe('setup checklist steps', () => {
  it('a module step applies only while its module is on', () => {
    const core = ['profile', 'year', 'classes', 'subjects', 'staff', 'students'];
    expect(setupChecklistStepsFor(['CORE'])).toEqual(core);
    expect(setupChecklistStepsFor(['CORE', 'ATTENDANCE'])).toEqual([...core, 'attendance', 'sms']);
    expect(setupChecklistStepsFor(['CORE', 'EXAMS', 'FEES', 'HIFZ'])).toEqual([
      ...core,
      'fees',
      'exams',
    ]);
  });

  it('counts the steps done and finds the first one open', () => {
    expect(
      setupChecklistSummary([
        { key: 'profile', done: false },
        { key: 'year', done: true },
        { key: 'classes', done: false },
      ]),
    ).toEqual({ done: 1, total: 3, nextStep: 'profile' });
    expect(setupChecklistSummary([{ key: 'year', done: true }])).toEqual({
      done: 1,
      total: 1,
      nextStep: null,
    });
  });

  it('hiding takes a yes or no and nothing else', () => {
    expect(setupChecklistUpdateSchema.safeParse({ hidden: true }).success).toBe(true);
    expect(setupChecklistUpdateSchema.safeParse({ hidden: 'yes' }).success).toBe(false);
    expect(setupChecklistUpdateSchema.safeParse({ hidden: true, steps: [] }).success).toBe(false);
  });
});

describe('the trial', () => {
  it('counts calendar days to the last day: 0 on it, negative after it', () => {
    expect(trialDaysLeft('2026-12-18', '2026-12-30')).toBe(12);
    expect(trialDaysLeft('2026-12-30', '2026-12-30')).toBe(0);
    expect(trialDaysLeft('2026-12-31', '2026-12-30')).toBe(-1);
    // Across a month and a year end.
    expect(trialDaysLeft('2026-12-31', '2027-01-01')).toBe(1);
    expect(trialDaysLeft('2027-02-27', '2027-03-01')).toBe(2);
  });
});

describe('modules not in the plan', () => {
  it('the ones that need another name a switch of the platform; a new institute starts with the four of step 2a (SS-2a.3, SS-2a.5)', () => {
    expect(MODULE_NEEDS).toEqual({ ONLINE_PAYMENTS: 'FEES', ADMISSION_CRM: 'ADMISSION' });
    for (const [m, needs] of Object.entries(MODULE_NEEDS)) {
      expect(PLATFORM_MODULES).toContain(m);
      expect(PLATFORM_MODULES).toContain(needs);
    }
    expect([...PLATFORM_NEW_INSTITUTE_MODULES]).toEqual([
      'ATTENDANCE',
      'ADMISSION',
      'NOTICES',
      'DOCUMENTS',
    ]);
  });

  it('on the new-institute form, ticking FEES ticks ONLINE_PAYMENTS too; unticking removes one (SS-2a.3)', () => {
    const start = [...PLATFORM_NEW_INSTITUTE_MODULES];
    // The untouched form names no module that needs another it lacks.
    for (const m of start) {
      const needs = MODULE_NEEDS[m];
      if (needs) expect(start).toContain(needs);
    }
    const fees = tickNewInstituteModule(start, 'FEES', true);
    expect(fees).toEqual([...start, 'FEES', 'ONLINE_PAYMENTS']);
    expect(tickNewInstituteModule(fees, 'FEES', true)).toEqual(fees);
    expect(tickNewInstituteModule(fees, 'ONLINE_PAYMENTS', false)).toEqual([...start, 'FEES']);
    expect(tickNewInstituteModule(fees, 'FEES', false)).toEqual([...start, 'ONLINE_PAYMENTS']);
    expect(tickNewInstituteModule(start, 'EXAMS', true)).toEqual([...start, 'EXAMS']);
  });

  it('are the platform switches: every module but CORE (TRANSPORT since #165, P2-MK.5)', () => {
    expect([...LOCKABLE_MODULES]).toEqual([...PLATFORM_MODULES]);
    // The four keys of the owner's decision of 20 Dec 2026, and self-serve step 2a's (SS-2a):
    // switches, with a price since step 2b (SS-2b.7).
    const keys = [
      'ADMISSION_CRM',
      'LIBRARY',
      'TRANSPORT',
      'ASSETS',
      'ADMISSION',
      'NOTICES',
      'DOCUMENTS',
      'ONLINE_PAYMENTS',
    ];
    for (const list of [PLATFORM_MODULES, PRICED_MODULES]) {
      expect(list).toEqual(expect.arrayContaining(keys));
    }
    expect(isLockableModule('HIFZ')).toBe(true);
    for (const m of keys) expect(isLockableModule(m)).toBe(true);
    expect(isLockableModule('CORE')).toBe(false);
  });

  it('a trial request names one of them', () => {
    expect(moduleTrialRequestSchema.safeParse({ module: 'HIFZ' }).success).toBe(true);
    for (const module of ['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS', 'ONLINE_PAYMENTS']) {
      expect(moduleTrialRequestSchema.safeParse({ module }).success).toBe(true);
    }
    expect(moduleTrialRequestSchema.safeParse({ module: 'CORE' }).success).toBe(false);
    expect(moduleTrialRequestSchema.safeParse({ module: 'NOT_A_MODULE' }).success).toBe(false);
    expect(moduleTrialRequestSchema.safeParse({}).success).toBe(false);
  });
});
