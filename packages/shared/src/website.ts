// The institute website builder (item 8c, docs/plans/website-builder.md): the pages, the blocks,
// the limits, link safety and the draft's snapshot. Phase 1 is the editor and an in-app preview;
// nothing is public. The request schemas are in website-schema.ts, the templates in
// website-templates.ts. No zod here: the site's renderer imports these.

import { isPlainText } from './documents/layout.js';
import type { FileRef } from './files.js';
import type { NoticeAudience, NoticeState } from './notices.js';
import type { ThemePreset } from './themes.js';

/** The fixed pages, in their starting menu order (P2-8c, one row per kind per institute). */
export const WEBSITE_PAGE_KINDS = [
  'HOME',
  'ABOUT',
  'ADMISSION',
  'NOTICES',
  'GALLERY',
  'CONTACT',
] as const;
export type WebsitePageKind = (typeof WEBSITE_PAGE_KINDS)[number];
export const isWebsitePageKind = (v: unknown): v is WebsitePageKind =>
  typeof v === 'string' && (WEBSITE_PAGE_KINDS as readonly string[]).includes(v);

/** Each page's path in the site (and under /website/preview); the home page is the root. */
export const WEBSITE_PAGE_PATHS: Record<WebsitePageKind, string> = {
  HOME: '',
  ABOUT: 'about',
  ADMISSION: 'admission',
  NOTICES: 'notices',
  GALLERY: 'gallery',
  CONTACT: 'contact',
};

/** The layouts (P2-8c.5): chosen by the institute, never by its type. */
export const WEBSITE_TEMPLATES = ['CLASSIC', 'MODERN'] as const;
export type WebsiteTemplate = (typeof WEBSITE_TEMPLATES)[number];

/** The social networks a site links to (P2-8c.18): each at most once, https only. */
export const WEBSITE_SOCIAL_NETWORKS = [
  'FACEBOOK',
  'YOUTUBE',
  'INSTAGRAM',
  'X',
  'LINKEDIN',
] as const;
export type WebsiteSocialNetwork = (typeof WEBSITE_SOCIAL_NETWORKS)[number];

export const WEBSITE_BLOCK_TYPES = [
  'heading',
  'text',
  'image',
  'list',
  'link',
  'contact',
  'posts',
  'gallery',
] as const;
export type WebsiteBlockType = (typeof WEBSITE_BLOCK_TYPES)[number];

/** Limits shared by the schemas, the editor and the CHECKs (P2-8c.19). */
export const WEBSITE_LIMITS = {
  pageTitle: 60,
  blocks: 30,
  heading: 120,
  text: 3000,
  listItems: 20,
  listItem: 200,
  linkLabel: 80,
  url: 500,
  /** A posts block shows at most this many (the notices page shows them all). */
  postsInBlock: 50,
  posts: 500,
  postTitle: 150,
  postBody: 5000,
  /** Pictures per site (P2-8c.12): gallery rows, each one WEBSITE_IMAGE file. */
  pictures: 300,
  album: 60,
  caption: 200,
  address: 300,
  email: 254,
  phone: 20,
  searchDescription: 300,
  socialLinks: WEBSITE_SOCIAL_NETWORKS.length,
  /**
   * A page's blocks as JSON, in UTF-8 bytes: well under the API's 100 KB body limit (P8-x6), with
   * room for the title and the rest of the save. The CHECK allows a little more (jsonb's text
   * adds a space after each `:` and `,`).
   */
  pageBytes: 90_000,
} as const;

/** The days a post may carry (the CHECK's range). */
export const WEBSITE_POST_DATES = { min: '2000-01-01', max: '2100-12-31' } as const;

/** A string's length in UTF-8 bytes (no TextEncoder: this package has no DOM types). */
export function utf8Bytes(value: string): number {
  let n = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/** The size a page's blocks take, as the save sends them (WEBSITE_LIMITS.pageBytes). */
export const websitePageBytes = (blocks: readonly unknown[]): number =>
  utf8Bytes(JSON.stringify(blocks));

/**
 * A text in both languages. An empty `en` shows the Bangla text, marked `lang="bn"` (P2-8c.6);
 * `bn` may be empty only where the English one is not.
 */
export interface BiText {
  bn: string;
  en: string;
}

/** The text to show in a language, and the language it is really in (for the `lang` mark). */
export function pickText(text: BiText, lang: 'bn' | 'en'): { text: string; lang: 'bn' | 'en' } {
  if (lang === 'en' && text.en.trim()) return { text: text.en, lang: 'en' };
  if (text.bn.trim()) return { text: text.bn, lang: 'bn' };
  return { text: text.en, lang: 'en' };
}

/**
 * A page is a list of blocks: content is data, never HTML (P2-8c.4). Text is plain text with line
 * breaks; a link is clickable only to http(s) (`safeHref`); a picture is one of the gallery's
 * (P2-8c.13); contact, posts and gallery show the institute's own data.
 */
export type WebsiteBlock =
  | { type: 'heading'; text: BiText }
  | { type: 'text'; text: BiText }
  | { type: 'image'; itemId: string }
  | { type: 'list'; items: BiText[] }
  | { type: 'link'; label: BiText; url: string }
  | { type: 'contact' }
  | { type: 'posts'; count: number }
  | { type: 'gallery'; album: string | null; count: number };

/** The WHATWG URL parser (Node and every browser have it; this package has no DOM types). */
interface ParsedUrl {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
  href: string;
}
const UrlParser = (globalThis as unknown as { URL: new (input: string) => ParsedUrl }).URL;

/** Characters that print nothing (zero-width spaces and joiners, marks, the BOM). */
const ZERO_WIDTH = /[\u200b-\u200f\u2060-\u2064\ufeff]/;

/**
 * The contact e-mail (trimmed): one plain word around an @, with no control, direction or
 * zero-width character. The CHECK website_settings_contact_email refuses the same, and its
 * "space" is exactly this \s. The schema and the settings form both use it (no zod here).
 */
export function websiteEmailOk(value: string): boolean {
  return (
    value.length <= WEBSITE_LIMITS.email &&
    /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) &&
    isPlainText(value, false) &&
    !ZERO_WIDTH.test(value)
  );
}

/**
 * A link's address when it is http or https with a host, else null: anything else (javascript:,
 * data:, a relative path, a malformed URL) is shown as text (P2-8c.4). The schemas refuse such a
 * link, and the renderer checks again.
 */
export function safeHref(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const v = url.trim();
  if (!/^https?:\/\//i.test(v) || v.length > WEBSITE_LIMITS.url) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(v)) return null;
  let parsed: ParsedUrl;
  try {
    parsed = new UrlParser(v);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname || parsed.username || parsed.password) return null;
  return parsed.href;
}

/** A social link (P2-8c.18). */
export interface WebsiteSocialLink {
  network: WebsiteSocialNetwork;
  url: string;
}

/** One entry of the settings' menu: the five pages after home, in order (P2-8c.14). */
export interface WebsiteMenuEntry {
  kind: Exclude<WebsitePageKind, 'HOME'>;
  inMenu: boolean;
}

/** GET /website/settings. */
export interface WebsiteSettingsView {
  template: WebsiteTemplate;
  /** Null: the institute's own app theme (P2-8c.15). */
  themePreset: ThemePreset | null;
  /** Overrides of the profile's contact details (null: the profile's). */
  addressBn: string | null;
  addressEn: string | null;
  phone: string | null;
  email: string | null;
  mapUrl: string | null;
  social: WebsiteSocialLink[];
  searchDescriptionBn: string | null;
  searchDescriptionEn: string | null;
  menu: WebsiteMenuEntry[];
  /** What the site shows where nothing is overridden: the institute profile. */
  profile: {
    nameBn: string;
    nameEn: string | null;
    addressBn: string | null;
    addressEn: string | null;
    phone: string | null;
    email: string | null;
  };
  /** The institute's link name: the admission button goes to /apply/<slug> (P2-8c.8). */
  slug: string;
  /** Null until the first save (send it back as is). */
  updatedAt: string | null;
}

/** GET /website/pages: a page without its blocks. */
export interface WebsitePageSummary {
  kind: WebsitePageKind;
  title: BiText;
  inMenu: boolean;
  sortOrder: number;
  /** A person changed it (a template change no longer touches it, P2-8c.16). */
  edited: boolean;
  updatedAt: string;
}

/** GET /website/pages/:kind. */
export interface WebsitePageView extends WebsitePageSummary {
  blocks: WebsiteBlock[];
}

/** A public notice (a post) as the editor sees it. */
export interface WebsitePostView {
  id: string;
  title: BiText;
  body: BiText;
  /** The day it shows (YYYY-MM-DD). */
  postedOn: string;
  pinned: boolean;
  /** The notice it was copied from (P2-8c.17), or null. */
  noticeId: string | null;
  updatedAt: string;
}

/** A gallery picture as the editor sees it. */
export interface WebsitePictureView {
  id: string;
  album: BiText;
  caption: BiText;
  sortOrder: number;
  image: FileRef;
  updatedAt: string;
}

/** GET /website/gallery. */
export interface WebsiteGalleryView {
  pictures: WebsitePictureView[];
  /** P2-8c.12. */
  max: number;
}

/** The snapshot's shape: the public part (phase 3) will read the same. */
export const WEBSITE_SNAPSHOT_VERSION = 1;

/** A page in the snapshot. */
export interface WebsiteSnapshotPage {
  kind: WebsitePageKind;
  path: string;
  title: BiText;
  inMenu: boolean;
  blocks: WebsiteBlock[];
}

/** A post in the snapshot: pinned first, then the newest. */
export interface WebsiteSnapshotPost {
  id: string;
  title: BiText;
  body: BiText;
  postedOn: string;
  pinned: boolean;
}

/** A picture in the snapshot (its bytes come from an image route). */
export interface WebsiteSnapshotPicture {
  id: string;
  fileId: string;
  album: BiText;
  caption: BiText;
  width: number;
  height: number;
}

/**
 * GET /website/preview: the whole draft in one read (P2-8c.2 will copy exactly this into a
 * publication). No student data is in it (P2-8c.3): the institute's own texts, its profile's
 * name, address, phone, e-mail and logo, its public notices and pictures.
 */
export interface WebsiteSnapshot {
  version: typeof WEBSITE_SNAPSHOT_VERSION;
  template: WebsiteTemplate;
  /** The colours: the chosen preset, else the institute's preset and accent (P2-8c.15). */
  theme: { preset: ThemePreset; accent: string | null };
  institute: {
    slug: string;
    name: BiText;
    /** The profile's logo, or null. */
    logo: FileRef | null;
  };
  contact: {
    address: BiText | null;
    phone: string | null;
    email: string | null;
    mapUrl: string | null;
    social: WebsiteSocialLink[];
  };
  description: BiText | null;
  /** The menu: home first, then the pages shown in it, in order (P2-8c.14). */
  menu: WebsitePageKind[];
  /** Every page, in menu order (a hidden one still opens by its path). */
  pages: WebsiteSnapshotPage[];
  posts: WebsiteSnapshotPost[];
  pictures: WebsiteSnapshotPicture[];
  /** The admission button's target (P2-8c.8). */
  admissionPath: string;
}

/** Which page a site path opens: `[]` home, `['notices', id]` one notice; else null (not found). */
export function websitePageForPath(
  path: readonly string[],
): { kind: WebsitePageKind; postId: string | null } | null {
  if (path.length === 0) return { kind: 'HOME', postId: null };
  const [first, second, ...rest] = path;
  if (rest.length) return null;
  const kind = WEBSITE_PAGE_KINDS.find((k) => k !== 'HOME' && WEBSITE_PAGE_PATHS[k] === first);
  if (!kind) return null;
  if (second === undefined) return { kind, postId: null };
  if (kind !== 'NOTICES' || !/^[0-9a-f-]{36}$/i.test(second)) return null;
  return { kind, postId: second.toLowerCase() };
}

/** The site's own words (the menu button, "read more"…), in its two languages. */
export const WEBSITE_WORDS = {
  bn: {
    menu: 'মেনু',
    language: 'English',
    readMore: 'বিস্তারিত',
    allNotices: 'সব নোটিশ',
    noNotices: 'এখনো কোনো নোটিশ নেই।',
    noPictures: 'এখনো কোনো ছবি নেই।',
    pinned: 'জরুরি',
    applyOnline: 'অনলাইনে আবেদন করুন',
    applyHint: 'আবেদন খোলা আছে কি না, আবেদন পাতাতেই দেখা যাবে।',
    address: 'ঠিকানা',
    phone: 'ফোন',
    email: 'ই-মেইল',
    map: 'মানচিত্রে দেখুন',
    follow: 'আমাদের সঙ্গে থাকুন',
    back: 'সব নোটিশ',
    notFound: 'পাতাটি পাওয়া যায়নি।',
    home: 'প্রচ্ছদ',
    social: {
      FACEBOOK: 'ফেসবুক',
      YOUTUBE: 'ইউটিউব',
      INSTAGRAM: 'ইনস্টাগ্রাম',
      X: 'এক্স',
      LINKEDIN: 'লিংকডইন',
    },
  },
  en: {
    menu: 'Menu',
    language: 'বাংলা',
    readMore: 'Read more',
    allNotices: 'All notices',
    noNotices: 'No notices yet.',
    noPictures: 'No pictures yet.',
    pinned: 'Important',
    applyOnline: 'Apply online',
    applyHint: 'The application page says whether applications are open.',
    address: 'Address',
    phone: 'Phone',
    email: 'E-mail',
    map: 'See on the map',
    follow: 'Follow us',
    back: 'All notices',
    notFound: 'This page was not found.',
    home: 'Home',
    social: {
      FACEBOOK: 'Facebook',
      YOUTUBE: 'YouTube',
      INSTAGRAM: 'Instagram',
      X: 'X',
      LINKEDIN: 'LinkedIn',
    },
  },
} as const satisfies Record<'bn' | 'en', unknown>;
export type WebsiteWords = (typeof WEBSITE_WORDS)['bn' | 'en'];

/**
 * Why a notice may not be copied to the website (P2-8c.17), or null when it may: only a notice
 * that is out (published, its time come, withdrawn never) and addressed to everyone or to all
 * guardians, with no class or section narrowing it. A draft, a scheduled notice, a staff-only one
 * or one for some classes stays inside the app, as the later public site would show the copy.
 */
export function noticeCopyRefusal(notice: {
  state: NoticeState;
  audience: NoticeAudience;
  targets: readonly unknown[];
}): 'NOTICE_WITHDRAWN' | 'NOTICE_NOT_PUBLISHED' | 'NOTICE_NOT_FOR_ALL' | null {
  if (notice.state === 'WITHDRAWN') return 'NOTICE_WITHDRAWN';
  if (notice.state === 'DRAFT' || notice.state === 'SCHEDULED') return 'NOTICE_NOT_PUBLISHED';
  if (notice.audience === 'STAFF' || notice.targets.length > 0) return 'NOTICE_NOT_FOR_ALL';
  return null;
}
