import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The dashboard's first load (docs/design.md → Performance budget; perf/budget.json): the page
 * carries what every role's first screen needs, and loads each role's own parts and what sits
 * below the first screen on their own (next/dynamic, import()). This test follows the page's
 * static imports (not `import type`, not `import()`) and fails if one of those parts is reached
 * that way, or if it is no longer loaded at all.
 */

const SRC = path.resolve(import.meta.dirname, '../..');
const PAGE = path.join(SRC, 'app', '(app)', 'dashboard', 'page.tsx');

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

/** Every file the page reaches through static imports: its first load. */
function firstLoad(): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const i of imports(file).static) visit(i);
  };
  visit(PAGE);
  return seen;
}

/** Every file the page reaches at all (static and dynamic imports). */
function reachable(): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const { static: s, lazy } = imports(file);
    for (const i of [...s, ...lazy]) visit(i);
  };
  visit(PAGE);
  return seen;
}

const file = (rel: string) => path.join(SRC, ...rel.split('/'));

/** Each role's own parts, and what sits below the first screen or may never show. */
const ON_THEIR_OWN = [
  // Owners' and admins' overview: today's line, the KPI tiles' mini charts, the panels.
  'components/dashboard/overview-parts.ts',
  'components/dashboard/insight.tsx',
  'components/story-charts.tsx',
  'components/dashboard/attendance-overview.tsx',
  'components/dashboard/principal.tsx',
  'components/dashboard/held-sms-banner.tsx',
  'components/devices/dashboard-alerts.tsx',
  'components/dashboard/getting-started.tsx',
  // A guardian's child cards and what they show.
  'components/dashboard/child-cards.tsx',
  'components/attendance/child-calendar.tsx',
  'components/exams/child-results-summary.tsx',
  'components/fees/guardian/child-fees-summary.tsx',
  'components/hifz/guardian.tsx',
  'components/lesson-eval/child-line.tsx',
  'components/routine/child-line.tsx',
  'components/diary/child-line.tsx',
  // Staff: the routine and leave cards, the fees to check, the exams and Hifz tiles.
  'components/routine/today-card.tsx',
  'components/staff-leave/leave-card.tsx',
  'components/dashboard/pending-fees.tsx',
  'components/dashboard/exams-tile.tsx',
  'components/hifz/hifz-tile.tsx',
  // Notices and banners, nothing until their data is in.
  'components/invitations-banner.tsx',
  'components/exit-notice.tsx',
  'components/billing-notice.tsx',
  'components/trial-banner.tsx',
  'components/support/reply-notice.tsx',
  'components/notices/broadcast-alerts.tsx',
  'components/notices/notices-card.tsx',
];

/** The first screens: they stay in the first load. */
const FIRST_SCREEN = [
  'components/dashboard/hero.tsx',
  'components/dashboard/kpi.tsx',
  'components/dashboard/kpi-chart-boxes.tsx',
  'components/dashboard/deferred.tsx',
];

describe('the dashboard’s first load', () => {
  const first = firstLoad();
  const all = reachable();

  it('leaves out each role’s own parts and what is below the first screen', () => {
    expect(ON_THEIR_OWN.filter((rel) => first.has(file(rel)))).toEqual([]);
  });

  it('still loads each of them, on its own', () => {
    expect(ON_THEIR_OWN.filter((rel) => !all.has(file(rel)))).toEqual([]);
  });

  it('keeps the first screens in it', () => {
    expect(FIRST_SCREEN.filter((rel) => !first.has(file(rel)))).toEqual([]);
  });
});
