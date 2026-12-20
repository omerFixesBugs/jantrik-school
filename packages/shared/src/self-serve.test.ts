import { describe, expect, it } from 'vitest';
import { PLATFORM_MODULES, UNPRICED_MODULES } from './platform.js';
import {
  LOCKABLE_MODULES,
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
  it('are the platform switches: every module but CORE, and TRANSPORT until its pages exist (P2-MK.5)', () => {
    expect([...LOCKABLE_MODULES]).toEqual(PLATFORM_MODULES.filter((m) => m !== 'TRANSPORT'));
    // The four keys of the owner's decision of 20 Dec 2026: switches, free until the S3 change.
    for (const list of [PLATFORM_MODULES, UNPRICED_MODULES]) {
      expect(list).toEqual(
        expect.arrayContaining(['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS']),
      );
    }
    expect(isLockableModule('HIFZ')).toBe(true);
    for (const m of ['ADMISSION_CRM', 'LIBRARY', 'ASSETS']) expect(isLockableModule(m)).toBe(true);
    expect(isLockableModule('TRANSPORT')).toBe(false);
    expect(isLockableModule('CORE')).toBe(false);
  });

  it('a trial request names one of them', () => {
    expect(moduleTrialRequestSchema.safeParse({ module: 'HIFZ' }).success).toBe(true);
    for (const module of ['ADMISSION_CRM', 'LIBRARY', 'ASSETS']) {
      expect(moduleTrialRequestSchema.safeParse({ module }).success).toBe(true);
    }
    expect(moduleTrialRequestSchema.safeParse({ module: 'CORE' }).success).toBe(false);
    // Transport's pages are not on main yet (#165): nobody asks for a module they cannot open.
    expect(moduleTrialRequestSchema.safeParse({ module: 'TRANSPORT' }).success).toBe(false);
    expect(moduleTrialRequestSchema.safeParse({}).success).toBe(false);
  });
});
