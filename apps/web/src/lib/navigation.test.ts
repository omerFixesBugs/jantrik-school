import { LOCKABLE_MODULES, PLATFORM_MODULES, type MeContext, type Role } from '@jantrik/shared';
import { createTranslator } from 'next-intl';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { canSee, lockedModule, managerGate, navItem, type NavKey } from './navigation';
import { MODULE_NAV, moduleName, OWN_NAME } from './plan';

// The module keys of the owner's decision of 20 Dec 2026 (docs/plans/phase2.md → Module keys):
// the admission CRM, the library, transport and the asset register leave CORE for their own
// modules (transport since #165 merged, 21 Dec 2026), so an institute without one has no sidebar
// item for it, and its pages show the locked-module page (phase 2 item 1) to a role that could
// open them.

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
    for (const m of LOCKABLE_MODULES) expect(navItem(MODULE_NAV[m]).module, m).toBe(m);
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
  // its locked page (and so a trial request) name the module as the platform does.
  it.each(['bn', 'en'])(
    '%s: the CRM is named as on the platform; the rest as in the sidebar',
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
      expect(OWN_NAME).toEqual(['ADMISSION_CRM']);
      expect(name('ADMISSION_CRM')).toBe(at(msgs, 'platformInstitutes.modules.ADMISSION_CRM'));
      expect(name('ADMISSION_CRM')).not.toBe(at(msgs, 'nav.admissionFollowUps'));
      for (const m of LOCKABLE_MODULES.filter((x) => x !== 'ADMISSION_CRM')) {
        expect(name(m), m).toBe(at(msgs, `nav.${MODULE_NAV[m]}`));
      }
      // Only the modules that need their own name have one.
      expect(Object.keys(at(msgs, 'modules.name') as object)).toEqual([...OWN_NAME]);
    },
  );
});

describe('the admission CRM, the library, transport and the assets under their own modules', () => {
  it.each<[NavKey, string]>([
    ['admissionFollowUps', 'ADMISSION_CRM'],
    ['library', 'LIBRARY'],
    ['transport', 'TRANSPORT'],
    ['assets', 'ASSETS'],
  ])('%s belongs to %s: off hides it and locks its pages; on shows it', (key, module) => {
    const item = navItem(key);
    expect(item.module).toBe(module);
    for (const role of ['OWNER', 'ADMIN', 'TEACHER', 'ACCOUNTANT', 'STAFF'] as Role[]) {
      expect(canSee(item, ctx([], [role])), role).toBe(false);
      expect(lockedModule(item, ctx([], [role])), role).toBe(module);
      expect(canSee(item, ctx([module], [role])), role).toBe(true);
      expect(lockedModule(item, ctx([module], [role])), role).toBeNull();
    }
    // A guardian never had the page: "not available", not the plan's locked page.
    expect(lockedModule(item, ctx([], ['GUARDIAN']))).toBeNull();
    expect(canSee(item, ctx([module], ['GUARDIAN']))).toBe(false);
  });

  it('the CRM’s OWNER/ADMIN pages (new, report, sources, converting): the module and a manager', () => {
    const gate = managerGate('admissionFollowUps');
    for (const role of ['OWNER', 'ADMIN'] as Role[]) {
      expect(gate.allow(ctx(['ADMISSION_CRM'], [role]))).toBe(true);
      expect(gate.allow(ctx([], [role]))).toBe(false);
      expect(gate.locked(ctx([], [role]))).toBe('ADMISSION_CRM');
      expect(gate.locked(ctx(['ADMISSION_CRM'], [role]))).toBeNull();
    }
    // Staff who are not managers: "not available" either way, never the plan's locked page.
    for (const role of ['TEACHER', 'ACCOUNTANT', 'STAFF'] as Role[]) {
      expect(gate.allow(ctx(['ADMISSION_CRM'], [role]))).toBe(false);
      expect(gate.locked(ctx([], [role]))).toBeNull();
    }
  });

  it('the rest of admission stays CORE', () => {
    expect(navItem('admission').module).toBe('CORE');
    expect(canSee(navItem('admission'), ctx([], ['ADMIN']))).toBe(true);
  });
});
