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
  trialReminderSmsText,
} from './self-serve.js';
import {
  moduleTrialRequestSchema,
  setupChecklistUpdateSchema,
  trialModuleSchema,
} from './self-serve-schema.js';
import { smsLength } from './sms.js';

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

  it('the owner’s switch names one module, never CORE, and its new state', () => {
    const ok = (body: unknown) => trialModuleSchema.safeParse(body).success;
    for (const module of LOCKABLE_MODULES) {
      expect(ok({ module, enabled: true }), module).toBe(true);
      expect(ok({ module, enabled: false }), module).toBe(true);
    }
    expect(ok({ module: 'CORE', enabled: true })).toBe(false);
    expect(ok({ module: 'fees', enabled: true })).toBe(false);
    expect(ok({ module: 'NOPE', enabled: true })).toBe(false);
    expect(ok({ module: 'FEES', enabled: 'true' })).toBe(false);
    expect(ok({ module: 'FEES', enabled: null })).toBe(false);
    expect(ok({ module: 'FEES' })).toBe(false);
    expect(ok({ enabled: true })).toBe(false);
    // The old full list is refused, as is anything extra.
    expect(ok({ modules: ['FEES'] })).toBe(false);
    expect(ok({ module: 'FEES', enabled: true, modules: [] })).toBe(false);
  });
});

describe('the trial reminder SMS', () => {
  const link = 'https://app.jantrik.com/plan';

  it('says the days left in bn (Bangla digits, the link in ASCII) or en, and the last day', () => {
    expect(trialReminderSmsText({ locale: 'bn', daysLeft: 3, link })).toBe(
      `জান্ত্রিক: ফ্রি ট্রায়াল আর ৩ দিন বাকি। প্ল্যান বেছে নিন: ${link}`,
    );
    expect(trialReminderSmsText({ locale: 'bn', daysLeft: 0, link })).toBe(
      `জান্ত্রিক: ফ্রি ট্রায়ালের আজই শেষ দিন। প্ল্যান বেছে নিন: ${link}`,
    );
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 7, link })).toBe(
      `Jantrik: 7 days left in your free trial. Choose your plan: ${link}`,
    );
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 1, link })).toBe(
      `Jantrik: 1 day left in your free trial. Choose your plan: ${link}`,
    );
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 0, link })).toBe(
      `Jantrik: today is the last day of your free trial. Choose your plan: ${link}`,
    );
  });

  it('asks without a link when there is none', () => {
    expect(trialReminderSmsText({ locale: 'bn', daysLeft: 1, link: null })).toBe(
      'জান্ত্রিক: ফ্রি ট্রায়াল আর ১ দিন বাকি। প্ল্যান বেছে নিন।',
    );
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 3 })).toBe(
      'Jantrik: 3 days left in your free trial. Choose your plan.',
    );
  });

  it('stays short: one segment, two for bn with a link; the name only if it adds none', () => {
    for (const daysLeft of [7, 3, 1, 0]) {
      expect(smsLength(trialReminderSmsText({ locale: 'en', daysLeft, link })).segments).toBe(1);
      expect(smsLength(trialReminderSmsText({ locale: 'bn', daysLeft, link })).segments).toBe(2);
      for (const locale of ['bn', 'en'] as const) {
        expect(smsLength(trialReminderSmsText({ locale, daysLeft, link: null })).segments).toBe(1);
      }
    }
    // A short name fits; a long one is left out (it would add a segment).
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 3, name: ' Alo  Coaching ', link })).toBe(
      `Jantrik: 3 days left in Alo Coaching's free trial. Choose your plan: ${link}`,
    );
    expect(trialReminderSmsText({ locale: 'bn', daysLeft: 3, name: 'আলো কোচিং', link })).toBe(
      `জান্ত্রিক: আলো কোচিং-এর ফ্রি ট্রায়াল আর ৩ দিন বাকি। প্ল্যান বেছে নিন: ${link}`,
    );
    const long = 'Shapla Model High School and College of Science and Technology, Mirpur 10, Dhaka';
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 3, name: long, link })).toBe(
      `Jantrik: 3 days left in your free trial. Choose your plan: ${link}`,
    );
    // A Bangla name in an English text would turn it into UCS-2: left out.
    expect(trialReminderSmsText({ locale: 'en', daysLeft: 3, name: 'শাপলা স্কুল', link })).toBe(
      `Jantrik: 3 days left in your free trial. Choose your plan: ${link}`,
    );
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
