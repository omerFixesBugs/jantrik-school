import { trialModuleSchema } from '@jantrik/shared';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreSwitch, ModuleSwitch, switchPayload, switchStep } from './module-switch';

// Self-serve step 4b (SS-4b.9): a self-serve trial's switches on /plan. Core is shown on and
// locked; each switch is named by its module alone, its state in its checked attribute (review of
// #214, round 1, N1: "Fees: on" made a screen reader say "Fees: on, switch, not checked"); switched
// off, a switch asks first. Messages: each call's key and values, as text. The save is a stand-in.

const save = vi.hoisted(() => ({
  isPending: false,
  variables: undefined as { module: string; enabled: boolean } | undefined,
  mutate: () => undefined,
}));

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, string>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(',')})`,
}));
vi.mock('sonner', () => ({ toast: { success: () => undefined, error: () => undefined } }));
vi.mock('@/lib/hooks', () => ({ useErrorMessage: () => (e: unknown) => String(e) }));
vi.mock('@/lib/plan', () => ({ useSwitchTrialModule: () => save }));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children }: { children?: ReactNode }) => createElement('button', null, children),
}));
vi.mock('@/components/ui/dialog', () => {
  const pass = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  return {
    // The confirm's content only while it is open.
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? createElement('div', { 'data-dialog': 'open' }, children) : null,
    DialogContent: pass,
    DialogHeader: pass,
    DialogTitle: pass,
    DialogDescription: pass,
    DialogFooter: pass,
  };
});

/** The switch's <input> tag, by its test id. */
const inputOf = (html: string, module: string) => {
  const tag = new RegExp(`<input[^>]*data-testid="module-switch-${module}"[^>]*/?>`).exec(html);
  expect(tag, module).not.toBeNull();
  return tag![0];
};
/** The text a wrapping <label> gives the switch (none: the name is its aria-label alone). */
const labelText = (html: string) =>
  (/<label[^>]*>(.*?)<\/label>/.exec(html)?.[1] ?? '').replace(/<[^>]*>/g, '');
const fees = (enabled: boolean) =>
  renderToStaticMarkup(createElement(ModuleSwitch, { module: 'FEES', name: 'Fees', enabled }));

describe('the trial’s module switches', () => {
  beforeEach(() => {
    save.isPending = false;
    save.variables = undefined;
  });

  it('Core is on and locked, named by its label alone', () => {
    const input = inputOf(
      renderToStaticMarkup(createElement(CoreSwitch, { name: 'Core' })),
      'CORE',
    );
    expect(input).toContain('role="switch"');
    expect(input).toContain('aria-label="Core"');
    expect(input).toMatch(/\schecked=""/);
    expect(input).toMatch(/\sdisabled=""/);
    expect(input).toMatch(/\sreadonly=""/i);
  });

  it('a module’s switch is named by the module’s label alone, on or off', () => {
    for (const enabled of [true, false]) {
      const html = fees(enabled);
      const input = inputOf(html, 'FEES');
      expect(input).toContain('role="switch"');
      expect(input).toContain('aria-label="Fees"');
      expect(input).not.toContain('aria-labelledby');
      expect(labelText(html)).toBe('');
      expect(html).not.toMatch(/plan\.switchLabel|: on|চালু/);
    }
  });

  it('its checked attribute is its state; it is free to switch unless a save is on its way', () => {
    expect(inputOf(fees(true), 'FEES')).toMatch(/\schecked=""/);
    expect(inputOf(fees(false), 'FEES')).not.toMatch(/\schecked=""/);
    for (const enabled of [true, false]) {
      expect(inputOf(fees(enabled), 'FEES')).not.toMatch(/\sdisabled=""/);
    }
    // While its save is on its way, it shows the state being saved, and waits.
    save.isPending = true;
    save.variables = { module: 'FEES', enabled: false };
    const saving = inputOf(fees(true), 'FEES');
    expect(saving).not.toMatch(/\schecked=""/);
    expect(saving).toMatch(/\sdisabled=""/);
  });

  it('switched on, it saves at once; switched off, it asks first (the confirm is closed until then)', () => {
    expect(switchStep(true)).toBe('save');
    expect(switchStep(false)).toBe('confirm');
    const html = fees(true);
    expect(html).not.toContain('data-dialog');
    expect(html).not.toContain('plan.switchOffTitle');
  });

  // The review of #214, round 2 (N3): the save (switched on at once, or off after the confirm)
  // sends switchPayload's object, exactly its own module and state: never another module, never
  // the page's list.
  it('a switch’s save sends exactly its own module and state', () => {
    for (const module of ['FEES', 'EXAMS'] as const) {
      for (const enabled of [true, false]) {
        const payload = switchPayload(module, enabled);
        expect(payload).toStrictEqual({ module, enabled });
        expect(Object.keys(payload).sort()).toEqual(['enabled', 'module']);
        // What the API takes (a strict object: any other key is refused).
        expect(trialModuleSchema.parse(payload)).toStrictEqual(payload);
      }
    }
  });
});
