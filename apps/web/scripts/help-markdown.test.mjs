import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isScreenHref } from '../src/lib/help/screen-link.mjs';
import {
  appRoutesIn,
  buildHelp,
  convertPage,
  isDay,
  parseBlocks,
  parseInline,
  ROUTE,
  splitFrontMatter,
} from './help-markdown.mjs';

/** A context that knows these pages and collects warnings. */
function ctx(pages = ['glossary', 'attendance-take']) {
  const warnings = [];
  return { pages: new Set(pages), warn: (m) => warnings.push(m), warnings };
}

const page = (front, body = '') => `---\n${front}\n---\n${body}`;

describe('front matter', () => {
  it('reads scalars, quoted values and lists (also wrapped over lines, as Prettier writes them)', () => {
    const { fields, body, bodyLine } = splitFrontMatter(
      page(
        [
          'title: নম্বর দেওয়া',
          "routes: ['/exams/[id]/sheet', /exams]",
          'roles:',
          '  [',
          '    OWNER,',
          "    'ADMIN',",
          '  ]',
          'module: "EXAMS"',
          'updated: 2026-12-17',
          'verified: 2026-12-23',
        ].join('\n'),
        '\nনিচে।',
      ),
    );
    expect(fields).toEqual({
      title: 'নম্বর দেওয়া',
      routes: ['/exams/[id]/sheet', '/exams'],
      roles: ['OWNER', 'ADMIN'],
      module: 'EXAMS',
      updated: '2026-12-17',
      verified: '2026-12-23',
    });
    expect(body).toBe('\nনিচে।');
    expect(bodyLine).toBe(13);
  });

  it('reads a block list and Windows line ends', () => {
    const { fields } = splitFrontMatter(
      '---\r\ntitle: ক\r\nroutes:\r\n  - /a\r\n  - "/b"\r\n---\r\n',
    );
    expect(fields).toEqual({ title: 'ক', routes: ['/a', '/b'] });
  });

  it('refuses a page without front matter, or with a line it cannot read', () => {
    expect(() => splitFrontMatter('# title\n')).toThrow(/no front matter/);
    expect(() => splitFrontMatter('---\ntitle: a\n')).toThrow(/no closing/);
    expect(() => splitFrontMatter('---\njust words\n---\n')).toThrow(/not understood/);
    expect(() => splitFrontMatter('---\ntitle: a\ntitle: b\n---\n')).toThrow(/twice/);
  });

  it('verified: absent is a draft (null); a day is kept; anything else is an error', () => {
    const c = ctx();
    expect(convertPage('a', page('title: ক'), c).page.verified).toBeNull();
    expect(convertPage('a', page('title: ক\nverified: 2026-12-23'), c).page.verified).toBe(
      '2026-12-23',
    );
    expect(() => convertPage('a', page('title: ক\nverified: yes'), c)).toThrow(/verified/);
    expect(() => convertPage('a', page('title: ক\nverified: 2026-02-30'), c)).toThrow(/verified/);
    expect(() => convertPage('a', page('title: ক\nupdated: 17-12-2026'), c)).toThrow(/updated/);
  });

  it('needs a title, and routes written as Next names them', () => {
    const c = ctx();
    expect(() => convertPage('a', page('routes: [/a]'), c)).toThrow(/title/);
    expect(() => convertPage('a', page('title: ক\nroutes: [students]'), c)).toThrow(/route/);
    expect(() => convertPage('a', page('title: ক\nroutes: /students'), c)).toThrow(/list/);
    expect(() => convertPage('A b', page('title: ক'), c)).toThrow(/file name/);
    expect(isDay('2026-12-31')).toBe(true);
    expect(isDay('2026-13-01')).toBe(false);
    expect(ROUTE.test('/children/[id]/fees/pay/[intentId]')).toBe(true);
    expect(ROUTE.test('/students/')).toBe(false);
    expect(ROUTE.test('/students/[...rest]')).toBe(false);
  });
});

describe('the body', () => {
  it('headings ## and ###, paragraphs joined over lines', () => {
    const c = ctx();
    expect(parseBlocks('## এই পাতায়\n\nএক\nদুই\n\n### ধাপ ##\n', c)).toEqual([
      { t: 'h2', c: ['এই পাতায়'] },
      { t: 'p', c: ['এক দুই'] },
      { t: 'h3', c: ['ধাপ'] },
    ]);
    expect(c.warnings).toEqual([]);
  });

  it('numbered and bulleted lists, a line under an item continuing it', () => {
    const c = ctx();
    expect(parseBlocks('1. এক\n2. দুই\n   আরও\n\n- ক\n* খ\n\n3. তিন\n', c)).toEqual([
      { t: 'ol', items: [['এক'], ['দুই আরও']] },
      { t: 'ul', items: [['ক'], ['খ']] },
      { t: 'ol', start: 3, items: [['তিন']] },
    ]);
    expect(c.warnings).toEqual([]);
  });

  it('a list right under a paragraph starts a list', () => {
    expect(parseBlocks('হাজিরা মডিউল চালু থাকলে:\n\n- এক\n', ctx())).toEqual([
      { t: 'p', c: ['হাজিরা মডিউল চালু থাকলে:'] },
      { t: 'ul', items: [['এক']] },
    ]);
    expect(parseBlocks('লেখা\n- এক\n', ctx())).toEqual([
      { t: 'p', c: ['লেখা'] },
      { t: 'ul', items: [['এক']] },
    ]);
  });

  it('bold, also around a link', () => {
    const c = ctx();
    expect(parseInline('**শিক্ষক**: শুধু নিজের', c)).toEqual([
      { t: 'b', c: ['শিক্ষক'] },
      ': শুধু নিজের',
    ]);
    expect(parseInline('**দেখুন [শব্দ](glossary.md)**', c)).toEqual([
      { t: 'b', c: ['দেখুন ', { t: 'page', page: 'glossary', c: ['শব্দ'] }] },
    ]);
    // Not closed: the stars stay as text.
    expect(parseInline('৫ ** ৩', c)).toEqual(['৫ ** ৩']);
    expect(c.warnings).toEqual([]);
  });

  it('links: another help page, a screen; anything else is its text', () => {
    const c = ctx();
    expect(parseInline('[হাজিরা নেওয়া](attendance-take.md) ও [খাতা](/attendance)', c)).toEqual([
      { t: 'page', page: 'attendance-take', c: ['হাজিরা নেওয়া'] },
      ' ও ',
      { t: 'route', href: '/attendance', c: ['খাতা'] },
    ]);
    expect(c.warnings).toEqual([]);

    const bad = ctx();
    expect(
      parseInline(
        [
          '[ক](javascript:alert(1))',
          '[খ](https://example.com)',
          '[গ](//evil.example)',
          '[ঘ](missing.md)',
          '[ঙ](/students/[id])',
          '[চ](data:text/html,x)',
        ].join(' '),
        bad,
      ),
    ).toEqual(['ক) খ গ ঘ ঙ চ']);
    expect(bad.warnings).toHaveLength(6);
  });

  it('a screen link is a path of plain segments on this site, never a way to another host', () => {
    for (const ok of [
      '/',
      '/attendance',
      '/attendance/today',
      '/fees?tab=dues',
      '/a-b/c_d.e~f#top',
    ]) {
      expect(isScreenHref(ok), ok).toBe(true);
    }
    for (const bad of [
      '//evil.com',
      '/.//evil.com',
      '/..//evil.com',
      '/./x',
      '/x/../y',
      '/\t/evil.com',
      '/\n/evil.com',
      '/ /evil.com',
      '/\\evil.com',
      '/%2e%2e//evil.com',
      '/x%2fy',
      '/a//b',
      '/a/',
      '/students/[id]',
      '/x?a=<b>',
      'attendance',
      'https://evil.com',
      'javascript:alert(1)',
      '',
      undefined,
    ]) {
      expect(isScreenHref(bad), JSON.stringify(bad)).toBe(false);
    }
    // In a page: shown as text.
    const c = ctx();
    expect(parseInline('[ক](/.//evil.com) [খ](/..//evil.com) [গ](/x/./y)', c)).toEqual(['ক খ গ']);
    expect(c.warnings).toHaveLength(3);
  });

  it('HTML is text: a <script> comes out as its letters, with a warning', () => {
    const c = ctx();
    const blocks = parseBlocks('<script>alert("x")</script>\n\n<b onclick="x">বোতাম</b>\n', c);
    expect(blocks).toEqual([
      { t: 'p', c: ['<script>alert("x")</script>'] },
      { t: 'p', c: ['<b onclick="x">বোতাম</b>'] },
    ]);
    expect(c.warnings).toEqual(['line 1: HTML is shown as text', 'line 3: HTML is shown as text']);
  });

  it('other syntax stays plain text, with a warning naming the line', () => {
    const c = ctx();
    const blocks = parseBlocks(
      '# বড় শিরোনাম\n\n> উদ্ধৃতি\n\n| ক | খ |\n\n- এক\n  - ভেতরে\n',
      c,
      10,
    );
    expect(blocks).toEqual([
      { t: 'p', c: ['# বড় শিরোনাম'] },
      { t: 'p', c: ['> উদ্ধৃতি'] },
      { t: 'p', c: ['| ক | খ |'] },
      { t: 'ul', items: [['এক'], ['ভেতরে']] },
    ]);
    expect(c.warnings).toEqual([
      'line 10: only ## and ### headings are shown as headings',
      'line 12: quotes, tables, code and rules are shown as plain text',
      'line 14: quotes, tables, code and rules are shown as plain text',
      'line 17: a list inside a list is shown as one list',
    ]);
  });
});

describe('a folder of pages', () => {
  const files = [
    {
      name: 'students.md',
      text: page(
        'title: তালিকা\nroutes: [/students]',
        '\n## ক\n\n[প্রোফাইল](students-profile.md)\n',
      ),
    },
    {
      name: 'students-profile.md',
      text: page("title: প্রোফাইল\nroutes: ['/students/[id]']\nupdated: 2026-12-15"),
    },
    { name: 'glossary.md', text: page('title: শব্দের মানে') },
    { name: 'notes.txt', text: 'not a page' },
  ];

  it('converts each page and maps each route to its page', () => {
    const { pages, index, errors, warnings } = buildHelp(files);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(pages.map((p) => p.slug)).toEqual(['glossary', 'students', 'students-profile']);
    expect(index).toEqual({
      routes: { '/students': 'students', '/students/[id]': 'students-profile' },
    });
    expect(pages[2]).toEqual({
      slug: 'students-profile',
      title: 'প্রোফাইল',
      updated: '2026-12-15',
      verified: null,
      blocks: [],
    });
  });

  it('a route on two pages (by shape) is an error; the second page is left out', () => {
    const { pages, index, errors } = buildHelp([
      ...files,
      { name: 'zz-other.md', text: page("title: অন্য\nroutes: [/other, '/students/[studentId]']") },
    ]);
    expect(errors).toEqual([
      'zz-other.md: route /students/[studentId] is already on students-profile.md',
    ]);
    expect(pages.map((p) => p.slug)).not.toContain('zz-other');
    expect(index.routes['/other']).toBeUndefined();
  });

  it("with the app's screens: a route that is no screen is an error, the name index is kept", () => {
    const screens = ['/students', '/students/[id]', '/students/import', '/students/new', '/fees'];
    const { pages, index, errors } = buildHelp(
      [
        ...files,
        { name: 'index.md', text: page('title: সূচি') },
        { name: 'ghost.md', text: page("title: নেই\nroutes: ['/ghost', /fees]") },
        { name: 'renamed.md', text: page("title: অন্য নাম\nroutes: ['/students/[studentId]']") },
      ],
      screens,
    );
    expect(errors).toEqual([
      'ghost.md: route /ghost is not a screen of the app',
      'index.md: the name "index" is kept for the route index',
      'renamed.md: route /students/[studentId] is not a screen of the app (the screen is /students/[id])',
    ]);
    expect(pages.map((p) => p.slug)).toEqual(['glossary', 'students', 'students-profile']);
    // The fixed screens beside /students/[id] are "no page"; /fees overlaps nothing.
    expect(index).toEqual({
      routes: {
        '/students': 'students',
        '/students/[id]': 'students-profile',
        '/students/import': null,
        '/students/new': null,
      },
    });
  });

  it("the app's screens: each page.tsx as its route, route groups left out", () => {
    const root = mkdtempSync(path.join(tmpdir(), 'help-routes-'));
    try {
      for (const dir of [
        '',
        '(app)/students',
        '(app)/students/[id]',
        '(app)/students/(list)/import',
        '(app)/_parts',
        '(app)/@modal/x',
        '(app)/(.)photo',
        '(app)/docs/[...slug]',
        '(app)/maybe/[[...slug]]',
      ]) {
        mkdirSync(path.join(root, dir), { recursive: true });
        writeFileSync(path.join(root, dir, 'page.tsx'), '');
      }
      writeFileSync(path.join(root, '(app)/students/layout.tsx'), '');
      expect(appRoutesIn(root)).toEqual(['/', '/students', '/students/[id]', '/students/import']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    const real = appRoutesIn(path.resolve(import.meta.dirname, '../src/app'));
    expect(real).toContain('/attendance/today');
    expect(real).toContain('/students/import');
    expect(real.some((r) => r.includes('('))).toBe(false);
  });

  it('a broken page is an error, the others still convert', () => {
    const { pages, errors } = buildHelp([
      ...files,
      { name: 'broken.md', text: '## no front matter' },
    ]);
    expect(errors).toEqual(['broken.md: no front matter (the page must start with ---)']);
    expect(pages).toHaveLength(3);
  });
});

describe('docs/help/bn', () => {
  const dir = path.resolve(import.meta.dirname, '../../../docs/help/bn');
  const real = readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ name, text: readFileSync(path.join(dir, name), 'utf8') }));

  it('every page converts, with no errors and no warnings, and names only real screens', () => {
    const screens = appRoutesIn(path.resolve(import.meta.dirname, '../src/app'));
    const { pages, index, errors, warnings } = buildHelp(real, screens);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(pages).toHaveLength(real.length);
    // The Playwright check opens this one.
    expect(index.routes['/attendance/today']).toBe('attendance-today');
    for (const p of pages) expect(p.blocks.length, p.slug).toBeGreaterThan(0);
  });
});
