import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ModuleNeedsWarning } from './module-needs-warning';

// The owner's decision of 28 Dec 2026 (SS-2b.10): "a module whose required module is off is NOT
// billed … Show a warning on the plan/billing screens". The platform's institute page and plan
// form and the institute's /plan page render this warning; it shows only for a module that is on
// while the module it needs is off. Messages: each call's key and values, as text.

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string, values?: Record<string, string>) =>
    `${namespace}.${key}(${Object.entries(values ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(',')})`,
}));

const render = (enabled: string[], inPackage?: string[]) =>
  renderToStaticMarkup(
    createElement(ModuleNeedsWarning, { enabled, inPackage, name: (m: string) => `name:${m}` }),
  );

describe('the warning for a module that is not billed', () => {
  it('says nothing while every module that needs another has it (or is off)', () => {
    expect(render([])).toBe('');
    expect(render(['FEES', 'ADMISSION'])).toBe('');
    expect(render(['FEES', 'ONLINE_PAYMENTS', 'ADMISSION', 'ADMISSION_CRM'])).toBe('');
  });

  it('names the module and the one it needs, with the module labels, in the owner’s words', () => {
    const html = render(['ONLINE_PAYMENTS', 'ATTENDANCE']);
    expect(html).toContain('data-testid="module-needs-warning"');
    expect(html).toContain('data-testid="not-billed-ONLINE_PAYMENTS"');
    expect(html).toContain('modules.notBilledNeeds(module=name:ONLINE_PAYMENTS,needs=name:FEES)');
    expect(html).not.toContain('ADMISSION_CRM');
  });

  it('one line for each, in the modules’ order', () => {
    const html = render(['ONLINE_PAYMENTS', 'ADMISSION_CRM']);
    const crm = html.indexOf('module=name:ADMISSION_CRM,needs=name:ADMISSION');
    const online = html.indexOf('module=name:ONLINE_PAYMENTS,needs=name:FEES');
    expect(crm).toBeGreaterThan(-1);
    expect(online).toBeGreaterThan(crm);
  });

  it('on a package plan, a module inside the package is billed by the package: it only does not work', () => {
    // ONLINE_PAYMENTS inside the package, ADMISSION_CRM outside it; neither has its module on.
    const html = render(['ONLINE_PAYMENTS', 'ADMISSION_CRM'], ['CORE', 'ONLINE_PAYMENTS']);
    expect(html).toContain('data-testid="needs-ONLINE_PAYMENTS"');
    expect(html).toContain('modules.needsInPackage(module=name:ONLINE_PAYMENTS,needs=name:FEES)');
    expect(html).not.toContain('notBilledNeeds(module=name:ONLINE_PAYMENTS');
    // Outside the package it is billed on its own: the owner's words stay.
    expect(html).toContain('data-testid="not-billed-ADMISSION_CRM"');
    expect(html).toContain(
      'modules.notBilledNeeds(module=name:ADMISSION_CRM,needs=name:ADMISSION)',
    );
  });
});
