import { describe, expect, it } from 'vitest';
import { FILE_LIMITS, STORED_FILE_KINDS } from './files.js';
import {
  WEBSITE_LIMITS,
  WEBSITE_PAGE_KINDS,
  WEBSITE_PAGE_PATHS,
  isWebsiteOwnPagePath,
  noticeCopyRefusal,
  pickText,
  safeHref,
  utf8Bytes,
  websitePageBytes,
  websitePageForPath,
} from './website.js';
import {
  createWebsiteOwnPageSchema,
  createWebsitePersonSchema,
  createWebsitePostSchema,
  updateWebsiteOwnPageSchema,
  updateWebsitePersonSchema,
  updateWebsitePageSchema,
  updateWebsitePostSchema,
  websiteBlockSchema,
  websiteBlocksSchema,
  websiteSettingsSchema,
} from './website-schema.js';
import { fillWebsiteTokens, websiteStarterPages } from './website-templates.js';

// Item 8c, the website builder (docs/plans/website-builder.md): link safety, the block schema,
// the templates and the site's paths.

describe('safeHref (P2-8c.4)', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['http://example.com/a?b=1#c', 'http://example.com/a?b=1#c'],
    ['  https://maps.app.goo.gl/xyz  ', 'https://maps.app.goo.gl/xyz'],
    ['HTTPS://Example.com/Path', 'https://example.com/Path'],
  ])('keeps %s', (input, out) => {
    expect(safeHref(input)).toBe(out);
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//example.com',
    '/notices',
    'example.com',
    'https://',
    'https://exa mple.com',
    'https://user:pw@example.com',
    'https://example.com/\u0000',
    `https://example.com/${'a'.repeat(WEBSITE_LIMITS.url)}`,
    '',
    null,
    42,
  ])('refuses %j', (input) => {
    expect(safeHref(input)).toBeNull();
  });
});

describe('the block schema', () => {
  it('takes every block type, Bangla first, an empty English text allowed', () => {
    const blocks = websiteBlocksSchema.parse([
      { type: 'heading', text: { bn: ' স্বাগতম ', en: '' } },
      { type: 'text', text: { bn: 'প্রথম লাইন\r\nদ্বিতীয় লাইন', en: null } },
      { type: 'image', itemId: '0193F5E0-0000-7000-8000-000000000001' },
      { type: 'list', items: [{ bn: 'এক', en: 'One' }] },
      { type: 'link', label: { bn: 'ফেসবুক', en: '' }, url: 'https://facebook.com/x' },
      { type: 'contact' },
      { type: 'posts', count: '৫' },
      { type: 'gallery', album: '', count: 6 },
      { type: 'people', group: 'TEACHER' },
      { type: 'people', group: null },
      { type: 'people' },
    ]);
    expect(blocks[0]).toEqual({ type: 'heading', text: { bn: 'স্বাগতম', en: '' } });
    expect(blocks[1]).toEqual({ type: 'text', text: { bn: 'প্রথম লাইন\nদ্বিতীয় লাইন', en: '' } });
    expect(blocks[2]).toEqual({ type: 'image', itemId: '0193f5e0-0000-7000-8000-000000000001' });
    expect(blocks[6]).toEqual({ type: 'posts', count: 5 });
    expect(blocks[7]).toEqual({ type: 'gallery', album: null, count: 6 });
    expect(blocks.slice(8)).toEqual([
      { type: 'people', group: 'TEACHER' },
      { type: 'people', group: null },
      { type: 'people', group: null },
    ]);
  });

  it.each([
    ['a javascript: link', { type: 'link', label: { bn: 'ক' }, url: 'javascript:alert(1)' }],
    ['a data: link', { type: 'link', label: { bn: 'ক' }, url: 'data:text/html,hi' }],
    ['an unknown type', { type: 'html', html: '<script>alert(1)</script>' }],
    ['an extra field', { type: 'text', text: { bn: 'ক' }, html: '<b>x</b>' }],
    ['a style on a heading', { type: 'heading', text: { bn: 'ক' }, style: 'color:red' }],
    ['an empty Bangla text', { type: 'text', text: { bn: '  ', en: 'Only English' } }],
    ['a line break in a heading', { type: 'heading', text: { bn: 'এক\nদুই' } }],
    ['a direction override', { type: 'text', text: { bn: 'ক\u202eখ' } }],
    ['a text too long', { type: 'text', text: { bn: 'ক'.repeat(WEBSITE_LIMITS.text + 1) } }],
    ['an empty list', { type: 'list', items: [] }],
    ['no posts', { type: 'posts', count: 0 }],
    ['a picture that is not an id', { type: 'image', itemId: 'cat.jpg' }],
    ['an unknown group of people', { type: 'people', group: 'STUDENT' }],
    ['people with a phone', { type: 'people', group: null, phone: '01711000000' }],
  ])('refuses %s', (_, block) => {
    expect(websiteBlockSchema.safeParse(block).success).toBe(false);
  });

  it('keeps "<script>" in a text as the letters typed (it is shown as text, never run)', () => {
    const block = websiteBlockSchema.parse({
      type: 'text',
      text: { bn: '<script>alert(1)</script>', en: '' },
    });
    expect(block).toEqual({ type: 'text', text: { bn: '<script>alert(1)</script>', en: '' } });
  });

  it(`at most ${WEBSITE_LIMITS.blocks} blocks a page`, () => {
    const one = { type: 'contact' };
    expect(websiteBlocksSchema.safeParse(Array(WEBSITE_LIMITS.blocks).fill(one)).success).toBe(
      true,
    );
    expect(
      updateWebsitePageSchema.safeParse({
        blocks: Array(WEBSITE_LIMITS.blocks + 1).fill(one),
        updatedAt: new Date().toISOString(),
      }).success,
    ).toBe(false);
  });

  it(`at most ${WEBSITE_LIMITS.pageBytes} bytes of blocks a page (under the 100 KB body, P8-x6)`, () => {
    expect([utf8Bytes('a'), utf8Bytes('é'), utf8Bytes('ক'), utf8Bytes('😀')]).toEqual([1, 2, 3, 4]);
    // 30 full text blocks in both languages would be about 540 KB of Bangla: refused by size.
    const full = Array(WEBSITE_LIMITS.blocks).fill({
      type: 'text',
      text: { bn: 'ক'.repeat(WEBSITE_LIMITS.text), en: 'ক'.repeat(WEBSITE_LIMITS.text) },
    });
    const refused = websiteBlocksSchema.safeParse(full);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((i) => i.message)).toEqual(['page_too_big']);
    // Just within and just past the budget: Bangla text spread over blocks of 3000 characters.
    const spread = (n: number) =>
      Array.from({ length: Math.ceil(n / WEBSITE_LIMITS.text) }, (_, i) => ({
        type: 'text',
        text: {
          bn: 'ক'.repeat(Math.min(WEBSITE_LIMITS.text, n - i * WEBSITE_LIMITS.text)),
          en: '',
        },
      }));
    let lo = 0;
    let hi = WEBSITE_LIMITS.pageBytes;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (websitePageBytes(spread(mid)) <= WEBSITE_LIMITS.pageBytes) lo = mid;
      else hi = mid - 1;
    }
    expect(websiteBlocksSchema.safeParse(spread(lo)).success).toBe(true);
    expect(websiteBlocksSchema.safeParse(spread(lo + 1)).success).toBe(false);
  });
});

describe('the settings and posts schemas', () => {
  const menu = (['ABOUT', 'PEOPLE', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const).map(
    (kind) => ({ kind, inMenu: true }),
  );
  const OWN = '0193f5e0-0000-7000-8000-00000000000a';
  const base = { template: 'CLASSIC', menu, updatedAt: null };

  it('normalises the contact fields and refuses unsafe or repeated links', () => {
    const s = websiteSettingsSchema.parse({
      ...base,
      phone: '০১৭১১-০০০০০০',
      email: ' office@school.edu.bd ',
      mapUrl: '',
      social: [{ network: 'FACEBOOK', url: 'https://facebook.com/school' }],
    });
    expect(s).toMatchObject({
      phone: '01711000000',
      email: 'office@school.edu.bd',
      mapUrl: null,
      themePreset: null,
      addressBn: null,
    });
    for (const bad of [
      { mapUrl: 'javascript:alert(1)' },
      { social: [{ network: 'FACEBOOK', url: 'http://facebook.com/x' }] },
      {
        social: [
          { network: 'X', url: 'https://x.com/a' },
          { network: 'X', url: 'https://x.com/b' },
        ],
      },
      { menu: [...menu.slice(1), menu[1]] },
      { menu: [{ kind: 'HOME', inMenu: true }, ...menu.slice(1)] },
      // Every fixed page once; an own page by its id, once; a fixed page names no id.
      { menu: menu.slice(1) },
      { menu: [...menu, { kind: 'OWN', inMenu: true }] },
      { menu: [...menu, { kind: 'OWN', ownPageId: 'x', inMenu: true }] },
      {
        menu: [
          ...menu,
          { kind: 'OWN', ownPageId: OWN, inMenu: true },
          { kind: 'OWN', ownPageId: OWN, inMenu: false },
        ],
      },
      { menu: [{ kind: 'ABOUT', ownPageId: OWN, inMenu: true }, ...menu.slice(1)] },
      { phone: 'call us' },
      // An e-mail with a character that prints nothing or turns the text (the CHECK refuses
      // the same; U+0085 is no "space" to JavaScript but one to some databases).
      { email: 'office\u200b@school.org' },
      { email: 'office@school\ufeff.org' },
      { email: 'office\u0085@school.org' },
      { email: 'office\u202e@school.org' },
      { email: 'office @school.org' },
    ]) {
      expect(
        websiteSettingsSchema.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it('a post: Bangla title and body, a day (Bangla digits too)', () => {
    expect(
      createWebsitePostSchema.parse({
        title: { bn: 'ছুটির নোটিশ' },
        body: { bn: 'আগামীকাল ছুটি।', en: 'Closed tomorrow.' },
        postedOn: '২০২৬-১২-২৪',
      }),
    ).toEqual({
      title: { bn: 'ছুটির নোটিশ', en: '' },
      body: { bn: 'আগামীকাল ছুটি।', en: 'Closed tomorrow.' },
      postedOn: '2026-12-24',
      pinned: false,
    });
  });

  it('a post’s day lies in 2000–2100 (the CHECK), else 400 and never a database error', () => {
    const post = (postedOn: string) => ({ title: { bn: 'ক' }, body: { bn: 'খ' }, postedOn });
    for (const ok of ['2000-01-01', '2100-12-31', '২০২৬-১২-২৪']) {
      expect(createWebsitePostSchema.safeParse(post(ok)).success, ok).toBe(true);
    }
    for (const bad of ['1999-12-31', '2101-01-01', '0001-01-01', '9999-12-31']) {
      expect(createWebsitePostSchema.safeParse(post(bad)).success, bad).toBe(false);
    }
    const updatedAt = new Date().toISOString();
    expect(updateWebsitePostSchema.safeParse({ postedOn: '1999-12-31', updatedAt }).success).toBe(
      false,
    );
  });

  it('an edit leaves out what it does not send: no `pinned`, no unpinning', () => {
    const updatedAt = new Date().toISOString();
    const parsed = updateWebsitePostSchema.parse({ title: { bn: 'নতুন শিরোনাম' }, updatedAt });
    expect(parsed).toEqual({ title: { bn: 'নতুন শিরোনাম', en: '' }, updatedAt });
    expect('pinned' in parsed).toBe(false);
    expect(updateWebsitePostSchema.parse({ pinned: true, updatedAt }).pinned).toBe(true);
    expect(updateWebsitePostSchema.safeParse({ updatedAt, extra: 1 }).success).toBe(false);
  });

  it('an e-mail in Bangla letters is kept (it is plain text)', () => {
    expect(websiteSettingsSchema.parse({ ...base, email: 'অফিস@বিদ্যালয়.বাংলা' }).email).toBe(
      'অফিস@বিদ্যালয়.বাংলা',
    );
  });
});

describe('copying a notice (P2-8c.17)', () => {
  const notice = (over: Partial<Parameters<typeof noticeCopyRefusal>[0]> = {}) =>
    noticeCopyRefusal({ state: 'PUBLISHED', audience: 'ALL', targets: [], ...over });

  it('takes a notice that is out, for everyone or all guardians', () => {
    expect(notice()).toBeNull();
    expect(notice({ audience: 'GUARDIANS' })).toBeNull();
    expect(notice({ state: 'EXPIRED' })).toBeNull();
  });

  it('refuses a draft, a scheduled, a withdrawn, a staff-only or a class-targeted notice', () => {
    expect(notice({ state: 'DRAFT' })).toBe('NOTICE_NOT_PUBLISHED');
    expect(notice({ state: 'SCHEDULED' })).toBe('NOTICE_NOT_PUBLISHED');
    expect(notice({ state: 'WITHDRAWN' })).toBe('NOTICE_WITHDRAWN');
    expect(notice({ audience: 'STAFF' })).toBe('NOTICE_NOT_FOR_ALL');
    expect(notice({ audience: 'GUARDIANS', targets: [{ classLevelId: 'x' }] })).toBe(
      'NOTICE_NOT_FOR_ALL',
    );
  });
});

describe('templates (P2-8c.5)', () => {
  it('each template starts every fixed page once, in menu order, every block valid', () => {
    for (const template of ['CLASSIC', 'MODERN'] as const) {
      const pages = websiteStarterPages(template);
      expect(pages.map((p) => p.kind)).toEqual([...WEBSITE_PAGE_KINDS]);
      expect(pages.map((p) => p.sortOrder)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      for (const page of pages) {
        expect(websiteBlocksSchema.parse(page.blocks), `${template} ${page.kind}`).toEqual(
          page.blocks,
        );
        expect(page.title.bn).toBeTruthy();
        expect(page.title.en).toBeTruthy();
        for (const block of page.blocks) {
          expect(JSON.stringify(block)).not.toMatch(/\{[a-z_]+\}/);
        }
      }
    }
  });

  it('the people page: a people block for each group, each under its heading', () => {
    for (const template of ['CLASSIC', 'MODERN'] as const) {
      const people = websiteStarterPages(template).find((p) => p.kind === 'PEOPLE')!;
      expect(people.title).toEqual({ bn: 'শিক্ষক ও কর্মচারী', en: 'Teachers and staff' });
      expect(people.blocks.filter((b) => b.type === 'people')).toEqual([
        { type: 'people', group: 'TEACHER' },
        { type: 'people', group: 'STAFF' },
        { type: 'people', group: 'COMMITTEE' },
      ]);
      people.blocks.forEach((b, i) => {
        if (b.type === 'people') expect(people.blocks[i - 1]?.type).toBe('heading');
      });
      // The institute's word for its students fills the starter text.
      const filled = websiteStarterPages(template, { student: { bn: 'ছাত্র', en: 'Pupil' } });
      expect(JSON.stringify(filled.find((p) => p.kind === 'PEOPLE'))).toContain('ছাত্র');
    }
  });

  it("fills the institute's words, never its type", () => {
    const labels = {
      class_level: { bn: 'কোর্স', en: 'Course' },
      section: { bn: 'ব্যাচ', en: 'Batch' },
    };
    expect(fillWebsiteTokens('প্রতিটি {class_level}', 'bn', labels)).toBe('প্রতিটি কোর্স');
    expect(fillWebsiteTokens('for each {class_level}', 'en', labels)).toBe('for each course');
    expect(fillWebsiteTokens('{student} and {unknown}', 'en', {})).toBe('student and {unknown}');
    const modern = websiteStarterPages('MODERN', labels);
    expect(JSON.stringify(modern.find((p) => p.kind === 'ABOUT'))).toContain('ছোট ব্যাচ');
    expect(JSON.stringify(modern.find((p) => p.kind === 'ABOUT'))).toContain('Small batch sizes');
  });
});

describe('paths and languages', () => {
  it('opens each page by its path, an own page under p/, one notice by its id, nothing else', () => {
    for (const kind of WEBSITE_PAGE_KINDS) {
      const path = WEBSITE_PAGE_PATHS[kind] ? [WEBSITE_PAGE_PATHS[kind]] : [];
      expect(websitePageForPath(path)).toEqual({ path: WEBSITE_PAGE_PATHS[kind], postId: null });
    }
    expect(WEBSITE_PAGE_PATHS.PEOPLE).toBe('people');
    const id = '0193f5e0-0000-7000-8000-000000000001';
    expect(websitePageForPath(['notices', id.toUpperCase()])).toEqual({
      path: 'notices',
      postId: id,
    });
    expect(websitePageForPath(['p', 'fees-2027'])).toEqual({ path: 'p/fees-2027', postId: null });
    for (const bad of [
      ['home'],
      ['about', id],
      ['notices', 'x'],
      ['p'],
      ['p', 'Fees'],
      ['p', 'a--b'],
      ['p', 'fees', 'x'],
      ['a', 'b', 'c'],
    ]) {
      expect(websitePageForPath(bad), bad.join('/')).toBeNull();
    }
  });

  it('an empty English text shows the Bangla one, marked bn (P2-8c.6)', () => {
    expect(pickText({ bn: 'নোটিশ', en: '' }, 'en')).toEqual({ text: 'নোটিশ', lang: 'bn' });
    expect(pickText({ bn: 'নোটিশ', en: 'Notice' }, 'en')).toEqual({ text: 'Notice', lang: 'en' });
    expect(pickText({ bn: 'নোটিশ', en: 'Notice' }, 'bn')).toEqual({ text: 'নোটিশ', lang: 'bn' });
  });
});

describe('WEBSITE_IMAGE (P2-8c.12)', () => {
  it('WebP first, else JPEG, 1600 px, 250 KB', () => {
    expect(STORED_FILE_KINDS).toContain('WEBSITE_IMAGE');
    expect(FILE_LIMITS.WEBSITE_IMAGE).toEqual({
      maxBytes: 256_000,
      box: { width: 1600, height: 1600 },
      mimes: ['image/webp', 'image/jpeg'],
    });
  });
});

describe('people (phase 2a, P2-8c.22 to .24)', () => {
  it('a person: group, Bangla name, an optional designation and gallery picture', () => {
    expect(
      createWebsitePersonSchema.parse({
        group: 'TEACHER',
        name: { bn: ' মো. রহিম ', en: 'Md. Rahim' },
        photoItemId: '0193F5E0-0000-7000-8000-000000000001',
      }),
    ).toEqual({
      group: 'TEACHER',
      name: { bn: 'মো. রহিম', en: 'Md. Rahim' },
      designation: { bn: '', en: '' },
      photoItemId: '0193f5e0-0000-7000-8000-000000000001',
    });
    expect(
      createWebsitePersonSchema.parse({
        group: 'COMMITTEE',
        name: { bn: 'করিম' },
        designation: { bn: 'সভাপতি', en: null },
      }),
    ).toMatchObject({ designation: { bn: 'সভাপতি', en: '' }, photoItemId: null });
    for (const bad of [
      { group: 'STUDENT', name: { bn: 'ক' } },
      { group: 'STAFF', name: { bn: ' ' } },
      { group: 'STAFF', name: { bn: 'এক\nদুই' } },
      { group: 'STAFF', name: { bn: 'ক'.repeat(WEBSITE_LIMITS.personName + 1) } },
      { group: 'STAFF', name: { bn: 'ক' }, designation: { bn: 'ক\u202eখ' } },
      { group: 'STAFF', name: { bn: 'ক' }, designation: { bn: 'ক'.repeat(101) } },
      { group: 'STAFF', name: { bn: 'ক' }, photoItemId: 'face.jpg' },
      // Never a phone or an e-mail (P2-8c.3).
      { group: 'STAFF', name: { bn: 'ক' }, phone: '01711000000' },
      { group: 'STAFF', name: { bn: 'ক' }, email: 'a@b.org' },
    ]) {
      expect(createWebsitePersonSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an edit sends only what changed; the photo may be cleared', () => {
    const updatedAt = '2026-12-27T10:00:00.000Z';
    expect(updateWebsitePersonSchema.parse({ photoItemId: null, updatedAt })).toEqual({
      photoItemId: null,
      updatedAt,
    });
    expect(updateWebsitePersonSchema.parse({ sortOrder: '৩', updatedAt })).toEqual({
      sortOrder: 3,
      updatedAt,
    });
    expect(updateWebsitePersonSchema.safeParse({ sortOrder: -1, updatedAt }).success).toBe(false);
    expect(updateWebsitePersonSchema.safeParse({ staffProfileId: null, updatedAt }).success).toBe(
      false,
    );
  });

  it('the limits', () => {
    expect(WEBSITE_LIMITS).toMatchObject({
      people: 200,
      personName: 100,
      designation: 100,
      ownPages: 10,
      ownPagePath: 40,
    });
  });
});

describe('own pages (phase 2a, P2-8c.26)', () => {
  it.each([
    ['fees', true],
    ['fees-2027', true],
    ['2027', true],
    [`a${'b'.repeat(38)}c`, true],
    ['', false],
    ['Fees', false],
    ['-fees', false],
    ['fees-', false],
    ['a--b', false],
    ['a_b', false],
    ['a b', false],
    ['a/b', false],
    ['বেতন', false],
    [`a${'b'.repeat(39)}c`, false],
  ])('the path %j is %s', (path, ok) => {
    expect(isWebsiteOwnPagePath(path)).toBe(ok);
  });

  it('a new page: its path (trimmed, lower-cased as typed) and its name', () => {
    expect(
      createWebsiteOwnPageSchema.parse({ path: ' Fees-2027 ', title: { bn: 'বেতন', en: 'Fees' } }),
    ).toEqual({ path: 'fees-2027', title: { bn: 'বেতন', en: 'Fees' } });
    for (const bad of [
      { path: 'a--b', title: { bn: 'ক' } },
      { path: 'বেতন', title: { bn: 'ক' } },
      { path: 'fees', title: { bn: '' } },
      { path: 'fees', title: { bn: 'ক'.repeat(61) } },
      { path: 'fees', title: { bn: 'ক' }, blocks: [] },
    ]) {
      expect(createWebsiteOwnPageSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an edit: the path, the name or the blocks, as a fixed page’s', () => {
    const updatedAt = '2026-12-27T10:00:00.000Z';
    expect(
      updateWebsiteOwnPageSchema.parse({
        blocks: [{ type: 'text', text: { bn: 'লেখা' } }, { type: 'people' }],
        updatedAt,
      }),
    ).toEqual({
      blocks: [
        { type: 'text', text: { bn: 'লেখা', en: '' } },
        { type: 'people', group: null },
      ],
      updatedAt,
    });
    const big = Array.from({ length: 28 }, () => ({
      type: 'text',
      text: { bn: 'ক'.repeat(1100), en: '' },
    }));
    expect(updateWebsiteOwnPageSchema.safeParse({ blocks: big, updatedAt }).success).toBe(false);
    expect(
      updateWebsiteOwnPageSchema.safeParse({
        blocks: [{ type: 'link', label: { bn: 'ক' }, url: 'javascript:alert(1)' }],
        updatedAt,
      }).success,
    ).toBe(false);
  });

  it('the menu names an own page by its id', () => {
    const OWN = '0193F5E0-0000-7000-8000-00000000000A';
    const menu = [
      ...(['ABOUT', 'PEOPLE', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const).map(
        (kind) => ({ kind, inMenu: true }),
      ),
      { kind: 'OWN', ownPageId: OWN, inMenu: false },
    ];
    const s = websiteSettingsSchema.parse({ template: 'CLASSIC', menu, updatedAt: null });
    expect(s.menu[0]).toEqual({ kind: 'ABOUT', ownPageId: null, inMenu: true });
    expect(s.menu.at(-1)).toEqual({ kind: 'OWN', ownPageId: OWN.toLowerCase(), inMenu: false });
  });
});
