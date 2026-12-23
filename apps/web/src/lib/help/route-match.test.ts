import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// The converter itself (plain Node, run before next build): the real pages' route index.
import { appRoutesIn, buildHelp, splitFrontMatter } from '../../../scripts/help-markdown.mjs';
import { helpPageFor, type HelpRoutes } from './route-match';

const ROUTES: HelpRoutes = {
  '/attendance': 'attendance-take',
  '/attendance/today': 'attendance-today',
  '/students': 'students',
  '/students/new': 'students-new',
  '/students/[id]': 'students-profile',
  '/exams/[id]/sheet': 'exams-marks-entry',
  '/exams/[id]/sheet/blank': 'exams-marks-entry',
  '/children/[id]/fees/pay/[intentId]': 'guardian-fees',
};

describe('helpPageFor', () => {
  it('a fixed route', () => {
    expect(helpPageFor('/attendance/today', ROUTES)).toBe('attendance-today');
    expect(helpPageFor('/attendance', ROUTES)).toBe('attendance-take');
    expect(helpPageFor('/attendance/today/', ROUTES)).toBe('attendance-today');
  });

  it('[id] matches one segment, never none or two', () => {
    expect(helpPageFor('/students/0f3a-77', ROUTES)).toBe('students-profile');
    expect(helpPageFor('/exams/abc/sheet/blank', ROUTES)).toBe('exams-marks-entry');
    expect(helpPageFor('/children/c1/fees/pay/p9', ROUTES)).toBe('guardian-fees');
    expect(helpPageFor('/students/a/b', ROUTES)).toBeNull();
    expect(helpPageFor('/exams/sheet', ROUTES)).toBeNull();
  });

  it('a fixed segment wins over [id]', () => {
    expect(helpPageFor('/students/new', ROUTES)).toBe('students-new');
    expect(helpPageFor('/x/new', { '/x/[id]': 'by-id', '/x/new': 'new-one' })).toBe('new-one');
    expect(helpPageFor('/a/b/c', { '/a/[x]/c': 'later', '/a/b/[y]': 'earlier' })).toBe('earlier');
  });

  it('no page: another screen, the root, a near miss', () => {
    expect(helpPageFor('/setup', ROUTES)).toBeNull();
    expect(helpPageFor('/', ROUTES)).toBeNull();
    expect(helpPageFor('/attendance/todayx', ROUTES)).toBeNull();
    expect(helpPageFor('/attendance', {})).toBeNull();
  });

  it('a "no page" entry wins over a pattern like any fixed screen', () => {
    const routes = {
      ...ROUTES,
      '/students/import': null,
      '/exams/[id]': 'exams-exam',
      '/exams/setup': null,
    };
    expect(helpPageFor('/students/import', routes)).toBeNull();
    expect(helpPageFor('/students/s-1', routes)).toBe('students-profile');
    expect(helpPageFor('/exams/setup', routes)).toBeNull();
    expect(helpPageFor('/exams/e-1', routes)).toBe('exams-exam');
    // A screen with an [id] of its own and no page, beside a fixed one that has a page.
    const mixed = { '/fees/reports': 'fees-reports', '/fees/[x]': null };
    expect(helpPageFor('/fees/reports', mixed)).toBe('fees-reports');
    expect(helpPageFor('/fees/abc', mixed)).toBeNull();
  });

  it('never returns a page name that is not one (the name goes into a URL)', () => {
    expect(helpPageFor('/a', { '/a': '../secret' })).toBeNull();
    expect(helpPageFor('/a', { '/a': 'x/y' })).toBeNull();
  });
});

describe('the real pages (docs/help/bn) and the real screens (src/app)', () => {
  const dir = path.resolve(import.meta.dirname, '../../../../../docs/help/bn');
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), 'utf8') }));

  // The same scan the build makes (scripts/build-help.mjs).
  const screens = appRoutesIn(path.resolve(import.meta.dirname, '../../app'));
  const { index } = buildHelp(files, screens);

  /** The page whose front matter names this screen, from the pages themselves. */
  const own = new Map<string, string>();
  for (const { name, text } of files) {
    const routes = splitFrontMatter(text).fields['routes'] ?? [];
    for (const route of Array.isArray(routes) ? routes : []) own.set(route, name.slice(0, -3));
  }

  it('every route pattern, with its [params] filled in, finds its own page', () => {
    const routes = Object.entries(index.routes).filter(([, slug]) => slug !== null);
    expect(routes.length).toBeGreaterThan(10);
    for (const [pattern, slug] of routes) {
      const url = pattern.replace(/\[[^\]]+\]/g, 'x1');
      expect(helpPageFor(url, index.routes), pattern).toBe(slug);
    }
    expect(helpPageFor('/students/new', index.routes)).toBe('students-new');
  });

  it('every screen of the app opens its own page, or none (a fixed screen beside an [id] one)', () => {
    expect(screens.length).toBeGreaterThan(200);
    expect(own.size).toBeGreaterThan(10);
    const wrong: string[] = [];
    for (const screen of screens) {
      const url = screen.replace(/\[[^\]]+\]/g, 'x1');
      const got = helpPageFor(url, index.routes);
      const want = own.get(screen) ?? null;
      if (got !== want) wrong.push(`${screen}: ${got} (want ${want})`);
    }
    expect(wrong).toEqual([]);
  });
});
