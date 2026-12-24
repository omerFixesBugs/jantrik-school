import { describe, expect, it } from 'vitest';
import { FILE_LIMITS, STORED_FILE_KINDS } from './files.js';
import {
  WEBSITE_LIMITS,
  WEBSITE_PAGE_KINDS,
  WEBSITE_PAGE_PATHS,
  noticeCopyRefusal,
  pickText,
  safeHref,
  utf8Bytes,
  websitePageBytes,
  websitePageForPath,
} from './website.js';
import {
  createWebsitePostSchema,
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
    ]);
    expect(blocks[0]).toEqual({ type: 'heading', text: { bn: 'স্বাগতম', en: '' } });
    expect(blocks[1]).toEqual({ type: 'text', text: { bn: 'প্রথম লাইন\nদ্বিতীয় লাইন', en: '' } });
    expect(blocks[2]).toEqual({ type: 'image', itemId: '0193f5e0-0000-7000-8000-000000000001' });
    expect(blocks[6]).toEqual({ type: 'posts', count: 5 });
    expect(blocks[7]).toEqual({ type: 'gallery', album: null, count: 6 });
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
  const menu = (['ABOUT', 'ADMISSION', 'NOTICES', 'GALLERY', 'CONTACT'] as const).map((kind) => ({
    kind,
    inMenu: true,
  }));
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
      expect(pages.map((p) => p.sortOrder)).toEqual([0, 1, 2, 3, 4, 5]);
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
  it('opens each page by its path, one notice by its id, nothing else', () => {
    for (const kind of WEBSITE_PAGE_KINDS) {
      const path = WEBSITE_PAGE_PATHS[kind] ? [WEBSITE_PAGE_PATHS[kind]] : [];
      expect(websitePageForPath(path)).toEqual({ kind, postId: null });
    }
    const id = '0193f5e0-0000-7000-8000-000000000001';
    expect(websitePageForPath(['notices', id.toUpperCase()])).toEqual({
      kind: 'NOTICES',
      postId: id,
    });
    for (const bad of [['home'], ['about', id], ['notices', 'x'], ['p', 'x'], ['a', 'b', 'c']]) {
      expect(websitePageForPath(bad)).toBeNull();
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
