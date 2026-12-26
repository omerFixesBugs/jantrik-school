import type { WebsiteBlock, WebsiteSnapshot } from '@jantrik/shared';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SiteView, type SiteParts } from './site-view';

// The site renderer (phase 2 item 8c, P2-8c.4): content is data. Links reach the page only when
// they are http(s) (checked again here, past the schemas: an old or tampered snapshot), text is
// text (a <script> in it is shown, never run), and an English text left empty shows the Bangla
// one marked lang="bn" (P2-8c.6).

const parts: SiteParts = {
  href: (path) => `/site/${path}`,
  otherLanguageHref: '/site/?lang=en',
  Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) =>
    createElement('a', { href, ...rest }, children),
  Picture: ({ picture, alt }) => createElement('img', { src: `/pic/${picture.id}`, alt }),
  Logo: () => createElement('img', { src: '/logo', alt: '' }),
};

const POST = '0194d1a8-0000-7000-8000-000000000001';
const PIC = '0194d1a8-0000-7000-8000-000000000002';
const OWN = '0194d1a8-0000-7000-8000-000000000003';
const EVIL = '<script>alert(1)</script><img src=x onerror=alert(2)>';
const SHOWN_EVIL = '&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;';

const picture = {
  id: PIC,
  fileId: PIC,
  album: { bn: 'শিক্ষক', en: '' },
  caption: { bn: '', en: '' },
  width: 800,
  height: 800,
};

/** One of the institute's own pages (phase 2a, P2-8c.26), at /p/<path>. */
const ownPage = (blocks: WebsiteBlock[], inMenu = true) => ({
  kind: 'OWN' as const,
  id: OWN,
  path: 'p/fees-2027',
  title: { bn: 'বেতন', en: 'Fees' },
  inMenu,
  blocks,
});

function site(blocks: WebsiteBlock[], extra: Partial<WebsiteSnapshot> = {}): WebsiteSnapshot {
  return {
    version: 2,
    template: 'CLASSIC',
    theme: { preset: 'SCHOOL', accent: null },
    institute: { slug: 'shapla', name: { bn: 'শাপলা বিদ্যালয়', en: '' }, logo: null },
    contact: { address: null, phone: null, email: null, mapUrl: null, social: [] },
    description: null,
    menu: ['', 'about'],
    pages: [
      {
        kind: 'HOME',
        id: null,
        path: '',
        title: { bn: 'প্রচ্ছদ', en: 'Home' },
        inMenu: true,
        blocks: [],
      },
      {
        kind: 'ABOUT',
        id: null,
        path: 'about',
        title: { bn: 'আমাদের কথা', en: 'About us' },
        inMenu: true,
        blocks,
      },
    ],
    posts: [],
    pictures: [],
    people: [],
    admissionPath: '/apply/shapla',
    ...extra,
  };
}

const render = (s: WebsiteSnapshot, path: string[], lang: 'bn' | 'en' = 'bn') =>
  renderToStaticMarkup(createElement(SiteView, { site: s, path, lang, parts }));

const link = (url: string): WebsiteBlock => ({
  type: 'link',
  label: { bn: 'এখানে দেখুন', en: '' },
  url,
});

describe('the site renderer keeps content inert', () => {
  it('a javascript: link is text, not a link', () => {
    const html = render(site([link('javascript:alert(1)')]), ['about']);
    expect(html).toContain('এখানে দেখুন');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/href="[^"]*alert/);
  });

  it('a data: link is text, not a link', () => {
    const html = render(site([link('data:text/html,<script>alert(1)</script>')]), ['about']);
    expect(html).not.toMatch(/href="data:/i);
    expect(html).not.toContain('<script');
    expect(html).toContain('এখানে দেখুন');
  });

  it('a spaced or mixed-case javascript: link and a social link of another scheme are text', () => {
    const html = render(
      site([link(' JavaScript:alert(1)'), link('java\nscript:alert(1)'), link('/relative')], {
        contact: {
          address: null,
          phone: null,
          email: null,
          mapUrl: 'javascript:alert(1)',
          social: [{ network: 'FACEBOOK', url: 'javascript:alert(1)' }],
        },
      }),
      ['about'],
    );
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toContain('href="/relative"');
  });

  it('an https link is a link that opens apart, without the opener', () => {
    const html = render(site([link('https://example.org/a?b=1')]), ['about']);
    expect(html).toContain('href="https://example.org/a?b=1"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('<script> in a text, a heading, a list and a notice is shown as text', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const html = render(
      site(
        [
          { type: 'heading', text: { bn: evil, en: '' } },
          { type: 'text', text: { bn: evil, en: '' } },
          { type: 'list', items: [{ bn: evil, en: '' }] },
          { type: 'posts', count: 5 },
        ],
        {
          posts: [
            {
              id: POST,
              title: { bn: evil, en: '' },
              body: { bn: evil, en: '' },
              postedOn: '2026-12-24',
              pinned: false,
            },
          ],
        },
      ),
      ['about'],
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src=x');
    // Shown as the characters typed: escaped text, never an element or an attribute.
    expect(html).toContain(
      '&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;',
    );
    expect(html).not.toMatch(/<[a-z]+[^>]*\sonerror=/i);
  });
});

describe('the site renderer', () => {
  it('shows the Bangla where the English is empty, marked lang="bn"', () => {
    const html = render(
      site([{ type: 'text', text: { bn: 'আমাদের ইতিহাস', en: '' } }]),
      ['about'],
      'en',
    );
    expect(html).toContain('lang="en"');
    expect(html).toContain('<p class="max-w-3xl leading-relaxed');
    expect(html).toMatch(/<p[^>]*lang="bn"[^>]*>আমাদের ইতিহাস<\/p>/);
    expect(html).toContain('About us');
  });

  it('opens a notice by its path, and says "not found" for an unknown path or notice', () => {
    const s = site([], {
      posts: [
        {
          id: POST,
          title: { bn: 'বার্ষিক ক্রীড়া', en: '' },
          body: { bn: 'মাঠে সকাল ৯টায়', en: '' },
          postedOn: '2026-12-24',
          pinned: true,
        },
      ],
      pages: [
        ...site([]).pages,
        {
          kind: 'NOTICES',
          id: null,
          path: 'notices',
          title: { bn: 'নোটিশ', en: '' },
          inMenu: false,
          blocks: [],
        },
      ],
    });
    const html = render(s, ['notices', POST]);
    expect(html).toContain('বার্ষিক ক্রীড়া');
    expect(html).toContain('মাঠে সকাল ৯টায়');
    expect(html).toContain('২৪ ডিসেম্বর, ২০২৬');
    expect(render(s, ['nowhere'])).toContain('পাতাটি পাওয়া যায়নি।');
    expect(render(s, ['notices', PIC])).toContain('পাতাটি পাওয়া যায়নি।');
  });

  it('draws a picture block only for a gallery picture, and the admission page’s button', () => {
    const s = site([{ type: 'image', itemId: PIC }], {
      pictures: [
        {
          id: PIC,
          fileId: PIC,
          album: { bn: 'ক্রীড়া', en: '' },
          caption: { bn: 'দৌড়', en: '' },
          width: 1600,
          height: 1200,
        },
      ],
    });
    expect(render(s, ['about'])).toContain(`src="/pic/${PIC}"`);
    expect(render({ ...s, pictures: [] }, ['about'])).not.toContain('/pic/');
    const admission = site([], {
      pages: [
        ...site([]).pages,
        {
          kind: 'ADMISSION',
          id: null,
          path: 'admission',
          title: { bn: 'ভর্তি', en: '' },
          inMenu: true,
          blocks: [],
        },
      ],
    });
    expect(render(admission, ['admission'])).toContain('href="/apply/shapla"');
    expect(
      render({ ...admission, admissionPath: 'javascript:alert(1)' }, ['admission']),
    ).not.toContain('javascript:');
  });
});

describe('the people and own pages keep content inert (phase 2a)', () => {
  it('a person’s name and designation are text, never markup, and no phone is drawn', () => {
    const html = render(
      site([{ type: 'people', group: null }], {
        people: [
          {
            id: POST,
            group: 'TEACHER',
            name: { bn: EVIL, en: '' },
            designation: { bn: EVIL, en: '' },
            pictureId: null,
          },
        ],
      }),
      ['about'],
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain(SHOWN_EVIL);
    expect(html).not.toMatch(/<[a-z]+[^>]*\sonerror=/i);
    expect(html).not.toContain('tel:');
  });

  it('an own page’s javascript: link is text and its <script> is shown as text', () => {
    const s = site([], {
      menu: ['', 'about', 'p/fees-2027'],
      pages: [
        ...site([]).pages,
        ownPage([
          { type: 'text', text: { bn: EVIL, en: '' } },
          link('javascript:alert(1)'),
          link('java\nscript:alert(1)'),
        ]),
      ],
    });
    const html = render(s, ['p', 'fees-2027']);
    expect(html).toContain('বেতন');
    expect(html).toContain('এখানে দেখুন');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toContain('<script');
    expect(html).toContain(SHOWN_EVIL);
  });

  it('an own page’s address is only /p/ and a safe path: anything else is "not found"', () => {
    const s = site([], { pages: [...site([]).pages, ownPage([])] });
    for (const path of [['p'], ['p', 'Fees-2027'], ['p', '..'], ['p', 'javascript:alert(1)']]) {
      expect(render(s, path)).toContain('পাতাটি পাওয়া যায়নি।');
    }
    expect(render(s, ['fees-2027'])).toContain('পাতাটি পাওয়া যায়নি।');
  });
});

describe('the site renderer, phase 2a', () => {
  const people = [
    {
      id: '0194d1a8-0000-7000-8000-000000000011',
      group: 'TEACHER' as const,
      name: { bn: 'রহিমা খাতুন', en: 'Rahima Khatun' },
      designation: { bn: 'প্রধান শিক্ষক', en: 'Head teacher' },
      pictureId: PIC,
    },
    {
      id: '0194d1a8-0000-7000-8000-000000000012',
      group: 'COMMITTEE' as const,
      name: { bn: 'আবদুল করিম', en: '' },
      designation: { bn: '', en: '' },
      pictureId: null,
    },
  ];

  it('shows every group under its name, each person with their photo if it is in the gallery', () => {
    const s = site([{ type: 'people', group: null }], { people, pictures: [picture] });
    const html = render(s, ['about']);
    expect(html).toContain('শিক্ষকবৃন্দ');
    expect(html).toContain('পরিচালনা কমিটি');
    // A group with no one in it is left out.
    expect(html).not.toContain('কর্মকর্তা ও কর্মচারী');
    expect(html).toContain('রহিমা খাতুন');
    expect(html).toContain('প্রধান শিক্ষক');
    expect(html).toContain(`src="/pic/${PIC}"`);
    expect(html).toContain('alt="রহিমা খাতুন"');
    // The photo's picture left the gallery: the name and designation show alone (P2-8c.23).
    expect(render({ ...s, pictures: [] }, ['about'])).not.toContain('/pic/');
    expect(render(s, ['about'], 'en')).toContain('Head teacher');
  });

  it('shows one group alone, or says there is no one', () => {
    const s = site([{ type: 'people', group: 'COMMITTEE' }], { people });
    const html = render(s, ['about']);
    expect(html).toContain('আবদুল করিম');
    expect(html).not.toContain('রহিমা খাতুন');
    expect(html).not.toContain('<h2');
    expect(render({ ...s, people: [] }, ['about'])).toContain('এখনো কারও নাম যোগ করা হয়নি');
  });

  it('puts an own page in the menu by its path and opens it there', () => {
    const s = site([], {
      menu: ['', 'about', 'p/fees-2027'],
      pages: [...site([]).pages, ownPage([{ type: 'text', text: { bn: 'মাসিক বেতন', en: '' } }])],
    });
    const home = render(s, []);
    expect(home).toContain('href="/site/p/fees-2027"');
    const html = render(s, ['p', 'fees-2027']);
    expect(html).toContain('মাসিক বেতন');
    expect(html).toContain('aria-current="page"');
    // Out of the menu, the page still opens at its address.
    const hidden = { ...s, menu: ['', 'about'], pages: [...site([]).pages, ownPage([], false)] };
    expect(render(hidden, [])).not.toContain('/site/p/fees-2027');
    expect(render(hidden, ['p', 'fees-2027'])).toContain('বেতন');
  });
});
