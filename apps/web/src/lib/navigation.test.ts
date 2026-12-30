import { LOCKABLE_MODULES, PLATFORM_MODULES, type MeContext, type Role } from '@jantrik/shared';
import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { canSee, lockedModule, managerGate, navItem, withNeeds, type NavKey } from './navigation';
import { MODULE_NAV, moduleName, OWN_NAME } from './plan';

// The module keys of the owner's decision of 20 Dec 2026 (docs/plans/phase2.md → Module keys):
// the admission CRM, the library, transport and the asset register leave CORE for their own
// modules (transport since #165 merged, 21 Dec 2026), so an institute without one has no sidebar
// item for it, and its pages show the locked-module page (phase 2 item 1) to a role that could
// open them. Self-serve step 2a (SS-2a) did the same for admission, notices and broadcasts,
// documents and online payments.

const ctx = (modules: string[], roles: Role[]): Pick<MeContext, 'modules' | 'roles'> => ({
  modules: ['CORE', ...modules] as MeContext['modules'],
  roles,
});

const at = (messages: Record<string, unknown>, dotted: string): unknown =>
  dotted
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);

describe('every switchable module is named and described', () => {
  const messages: Record<string, Record<string, unknown>> = {};
  beforeAll(async () => {
    messages['bn'] = await loadMessages('bn');
    messages['en'] = await loadMessages('en');
  });

  it('a module not in the plan names its own page (/plan, the locked page)', () => {
    for (const m of LOCKABLE_MODULES) {
      // Online payments have no page of their own: they live in the fees area.
      if (m === 'ONLINE_PAYMENTS') expect(MODULE_NAV).not.toHaveProperty(m);
      else expect(navItem(MODULE_NAV[m]).module, m).toBe(m);
    }
  });

  it.each(['bn', 'en'])('%s: what each does, and the platform’s word for each', (locale) => {
    const missing: string[] = [];
    for (const m of LOCKABLE_MODULES) {
      if (typeof at(messages[locale]!, `modules.about.${m}`) !== 'string') missing.push(m);
    }
    for (const m of PLATFORM_MODULES) {
      const key = `platformInstitutes.modules.${m}`;
      if (typeof at(messages[locale]!, key) !== 'string') missing.push(key);
    }
    expect(missing).toEqual([]);
  });

  // Review round 1 of #176: one name for the CRM. Its sidebar item is its follow-ups, but /plan,
  // its locked page (and so a trial request) name the module as the platform does. The same for
  // NOTICES (two sidebar items) and ONLINE_PAYMENTS (none), SS-2a.9.
  it.each(['bn', 'en'])(
    '%s: the CRM, notices and online payments are named as on the platform; the rest as in the sidebar',
    (locale) => {
      const msgs = messages[locale]!;
      const translator = (namespace: string) =>
        createTranslator({
          locale,
          messages: msgs as never,
          namespace: namespace as never,
        }) as unknown as (key: string) => string;
      const name = (m: (typeof LOCKABLE_MODULES)[number]) =>
        moduleName(m, translator('modules'), translator('nav'));
      expect(OWN_NAME).toEqual(['ADMISSION_CRM', 'NOTICES', 'ONLINE_PAYMENTS']);
      for (const m of OWN_NAME) {
        expect(name(m), m).toBe(at(msgs, `platformInstitutes.modules.${m}`));
      }
      expect(name('ADMISSION_CRM')).not.toBe(at(msgs, 'nav.admissionFollowUps'));
      expect(name('NOTICES')).not.toBe(at(msgs, 'nav.notices'));
      for (const m of LOCKABLE_MODULES) {
        if (m === 'ADMISSION_CRM' || m === 'NOTICES' || m === 'ONLINE_PAYMENTS') continue;
        expect(name(m), m).toBe(at(msgs, `nav.${MODULE_NAV[m]}`));
      }
      // Admission and documents: the platform calls them as the sidebar does.
      for (const m of ['ADMISSION', 'DOCUMENTS'] as const) {
        expect(name(m), m).toBe(at(msgs, `platformInstitutes.modules.${m}`));
      }
      // Only the modules that need their own name have one.
      expect(Object.keys(at(msgs, 'modules.name') as object)).toEqual([...OWN_NAME]);
    },
  );
});

describe('the admission CRM, the library, transport and the assets under their own modules', () => {
  // The CRM also needs ADMISSION since self-serve 2a (SS-2a.1): its forms read the cycles.
  it.each<[NavKey, string, string[]]>([
    ['admissionFollowUps', 'ADMISSION_CRM', ['ADMISSION']],
    ['library', 'LIBRARY', []],
    ['transport', 'TRANSPORT', []],
    ['assets', 'ASSETS', []],
  ])('%s belongs to %s: off hides it and locks its pages; on shows it', (key, module, needs) => {
    const item = navItem(key);
    expect(item.module).toBe(module);
    const on = [module, ...needs];
    for (const role of ['OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF'] as Role[]) {
      expect(canSee(item, ctx(needs, [role])), role).toBe(false);
      expect(lockedModule(item, ctx(needs, [role])), role).toBe(module);
      expect(canSee(item, ctx(on, [role])), role).toBe(true);
      expect(lockedModule(item, ctx(on, [role])), role).toBeNull();
    }
    // A guardian never had the page: "not available", not the plan's locked page.
    expect(lockedModule(item, ctx(needs, ['GUARDIAN']))).toBeNull();
    expect(canSee(item, ctx(on, ['GUARDIAN']))).toBe(false);
  });

  it('the CRM’s OWNER/ADMIN pages (new, report, sources, converting): the module and a manager', () => {
    const gate = managerGate('admissionFollowUps');
    const crm = ['ADMISSION_CRM', 'ADMISSION'];
    for (const role of ['OWNER', 'ADMIN'] as Role[]) {
      expect(gate.allow(ctx(crm, [role]))).toBe(true);
      expect(gate.allow(ctx(['ADMISSION'], [role]))).toBe(false);
      expect(gate.locked(ctx(['ADMISSION'], [role]))).toBe('ADMISSION_CRM');
      expect(gate.locked(ctx(crm, [role]))).toBeNull();
    }
    // Staff who are not managers: "not available" either way, never the plan's locked page.
    for (const role of ['TEACHER', 'ACCOUNTANT', 'STAFF'] as Role[]) {
      expect(gate.allow(ctx(crm, [role]))).toBe(false);
      expect(gate.locked(ctx(['ADMISSION'], [role]))).toBeNull();
    }
  });
});

describe('admission, notices, documents and online payments under their own modules (SS-2a)', () => {
  const STAFF_ROLES: Role[] = ['OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF'];
  it.each<[NavKey, string, Role[]]>([
    ['admission', 'ADMISSION', ['OWNER', 'ADMIN']],
    ['notices', 'NOTICES', STAFF_ROLES],
    ['broadcasts', 'NOTICES', ['OWNER', 'ADMIN']],
    ['documents', 'DOCUMENTS', ['OWNER', 'ADMIN']],
  ])('%s belongs to %s: off hides it and locks its pages; on shows it', (key, module, roles) => {
    const item = navItem(key);
    expect(item.module).toBe(module);
    for (const role of roles) {
      expect(canSee(item, ctx([], [role])), role).toBe(false);
      expect(lockedModule(item, ctx([], [role])), role).toBe(module);
      expect(canSee(item, ctx([module], [role])), role).toBe(true);
      expect(lockedModule(item, ctx([module], [role])), role).toBeNull();
    }
  });

  it('a guardian reads the notices while NOTICES is on; off, "not available", never the plan’s page', () => {
    const item = navItem('notices');
    expect(canSee(item, ctx(['NOTICES'], ['GUARDIAN']))).toBe(true);
    expect(canSee(item, ctx([], ['GUARDIAN']))).toBe(false);
    expect(lockedModule(item, ctx([], ['GUARDIAN']))).toBeNull();
  });

  it('the CRM needs ADMISSION too: without it the CRM’s pages lock on ADMISSION', () => {
    const item = navItem('admissionFollowUps');
    for (const role of STAFF_ROLES) {
      expect(canSee(item, ctx(['ADMISSION_CRM'], [role])), role).toBe(false);
      expect(lockedModule(item, ctx(['ADMISSION_CRM'], [role])), role).toBe('ADMISSION');
      // Neither: the CRM's own module first.
      expect(lockedModule(item, ctx([], [role])), role).toBe('ADMISSION_CRM');
      expect(canSee(item, ctx(['ADMISSION_CRM', 'ADMISSION'], [role])), role).toBe(true);
    }
    // Admission alone is enough for admission.
    expect(canSee(navItem('admission'), ctx(['ADMISSION'], ['ADMIN']))).toBe(true);
  });

  it('online payments: a page of fees that needs a module more', () => {
    const online = withNeeds(navItem('fees'), ['ONLINE_PAYMENTS']);
    for (const role of ['OWNER', 'ADMIN', 'ACCOUNTANT'] as Role[]) {
      expect(canSee(online, ctx(['FEES'], [role])), role).toBe(false);
      expect(lockedModule(online, ctx(['FEES'], [role])), role).toBe('ONLINE_PAYMENTS');
      // ONLINE_PAYMENTS needs FEES (SS-2a.5): without FEES, the page locks on FEES.
      expect(lockedModule(online, ctx(['ONLINE_PAYMENTS'], [role])), role).toBe('FEES');
      expect(canSee(online, ctx(['FEES', 'ONLINE_PAYMENTS'], [role])), role).toBe(true);
    }
    // The rest of the fees area does not need it.
    expect(canSee(navItem('fees'), ctx(['FEES'], ['ACCOUNTANT']))).toBe(true);
    // No needs: the item itself.
    expect(withNeeds(navItem('fees'))).toBe(navItem('fees'));
  });

  it('marksheets need EXAMS only (the owner’s decision of 28 Dec 2026, MK-4): DOCUMENTS off keeps them', () => {
    // The marksheets page gates on the exams item as it is: no `needs`.
    const exams = navItem('exams');
    expect(exams.needs ?? []).toEqual([]);
    for (const role of ['OWNER', 'ADMIN'] as Role[]) {
      expect(canSee(exams, ctx(['EXAMS'], [role])), role).toBe(true);
      expect(lockedModule(exams, ctx(['EXAMS'], [role])), role).toBeNull();
      expect(lockedModule(exams, ctx(['DOCUMENTS'], [role])), role).toBe('EXAMS');
    }
  });
});

// Self-serve step 5a (SS-5a.12): /billing is a self-serve institute's owners' only; a
// platform-made institute's plan is the platform's.
describe('billing: a self-serve institute’s owners only', () => {
  it('shows to an owner of a self-serve institute, to nobody else', () => {
    const item = navItem('billing');
    expect(canSee(item, { ...ctx([], ['OWNER']), selfServe: true })).toBe(true);
    expect(canSee(item, { ...ctx([], ['OWNER']), selfServe: false })).toBe(false);
    expect(canSee(item, ctx([], ['OWNER']))).toBe(false);
    for (const role of ['ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF', 'GUARDIAN'] as Role[]) {
      expect(canSee(item, { ...ctx([], [role]), selfServe: true }), role).toBe(false);
    }
    // Never a locked-module page: its module is CORE.
    expect(lockedModule(item, ctx([], ['OWNER']))).toBeNull();
  });
});
