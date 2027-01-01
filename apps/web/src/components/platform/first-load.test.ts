import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The platform's institute page and billing page, first load (docs/design.md → Performance budget;
 * perf/budget.json). Their dialogs load only when opened (next/dynamic): the plan dialog with the
 * plan's fields and package choice, and one invoice with its payment and void forms. Self-serve
 * step 2c's package choice took the institute page past its budget once, through billing-kit
 * importing a taka field from plan-fields. Self-serve 6c adds the sign-up decision dialog (approve,
 * reject, another trial), reached from the sign-up requests page and the institute page's sign-up
 * card. This test follows the pages' static imports (not
 * `import type`, not `import()`) and fails if a dialog is reached that way, or not at all.
 */

const SRC = path.resolve(import.meta.dirname, '../..');
const SHELL = path.join(SRC, 'app', '(platform)', 'platform', '(shell)');
const INSTITUTE_PAGE = path.join(SHELL, 'institutes', '[id]', 'page.tsx');
const BILLING_PAGE = path.join(SHELL, 'billing', 'page.tsx');
const SIGNUP_PAGE = path.join(SHELL, 'signup-requests', 'page.tsx');
const PLATFORM = path.join(SRC, 'components', 'platform');
const PLAN_DIALOG = path.join(PLATFORM, 'plan-dialog.tsx');
const PLAN_FIELDS = path.join(PLATFORM, 'plan-fields.tsx');
const INVOICE_DIALOG = path.join(PLATFORM, 'invoice-dialog.tsx');
const SIGNUP_DIALOG = path.join(PLATFORM, 'signup-decision-dialog.tsx');
const SIGNUP_CARD = path.join(PLATFORM, 'signup-trial-card.tsx');

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of ['.tsx', '.ts', '/index.tsx', '/index.ts']) {
    if (existsSync(base + ext)) return base + ext;
  }
  return null;
}

function imports(file: string): { static: string[]; lazy: string[] } {
  const src = readFileSync(file, 'utf8');
  const found = { static: [] as string[], lazy: [] as string[] };
  for (const m of src.matchAll(/(?:import|export)\s+(type\s+)?(?:[^'"]*?\s+from\s+)?'([^']+)'/g)) {
    const target = m[1] ? null : resolve(file, m[2]!);
    if (target) found.static.push(target);
  }
  for (const m of src.matchAll(/import\(\s*'([^']+)'\s*\)/g)) {
    const target = resolve(file, m[1]!);
    if (target) found.lazy.push(target);
  }
  return found;
}

/** Every file the page reaches: through static imports only (its first load), or at all. */
function reach(page: string, lazyToo: boolean): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const { static: s, lazy } = imports(file);
    for (const i of lazyToo ? [...s, ...lazy] : s) visit(i);
  };
  visit(page);
  return seen;
}

describe('the platform pages’ first load', () => {
  it('the institute page loads the plan dialog, the plan fields and the invoice dialog only when opened', () => {
    const first = reach(INSTITUTE_PAGE, false);
    expect(first.has(PLAN_DIALOG)).toBe(false);
    expect(first.has(PLAN_FIELDS)).toBe(false);
    expect(first.has(INVOICE_DIALOG)).toBe(false);
    const all = reach(INSTITUTE_PAGE, true);
    expect(all.has(PLAN_DIALOG)).toBe(true);
    expect(all.has(PLAN_FIELDS)).toBe(true);
    expect(all.has(INVOICE_DIALOG)).toBe(true);
  });

  it('the billing page loads the invoice dialog only when one is opened', () => {
    expect(reach(BILLING_PAGE, false).has(INVOICE_DIALOG)).toBe(false);
    expect(reach(BILLING_PAGE, true).has(INVOICE_DIALOG)).toBe(true);
  });

  it('the sign-up requests page and the institute page load the decision dialog only when opened (6c)', () => {
    for (const page of [SIGNUP_PAGE, INSTITUTE_PAGE]) {
      expect(reach(page, false).has(SIGNUP_DIALOG)).toBe(false);
      expect(reach(page, true).has(SIGNUP_DIALOG)).toBe(true);
    }
    // The institute page's sign-up card too: a self-serve institute's only, at the page's budget.
    expect(reach(INSTITUTE_PAGE, false).has(SIGNUP_CARD)).toBe(false);
    expect(reach(INSTITUTE_PAGE, true).has(SIGNUP_CARD)).toBe(true);
  });
});
