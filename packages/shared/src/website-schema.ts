/**
 * The website builder's request schemas (item 8c, docs/plans/website-builder.md); its views and
 * rules: website.ts. Every limit matches a CHECK on the website tables, so a value the schema
 * accepts is never refused by the database. Content is data (P2-8c.4): plain text, http(s) links.
 */
import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { THEME_PRESETS } from './themes.js';
import {
  WEBSITE_LIMITS as L,
  WEBSITE_PAGE_KINDS,
  WEBSITE_PERSON_GROUPS,
  WEBSITE_POST_DATES,
  WEBSITE_SOCIAL_NETWORKS,
  WEBSITE_TEMPLATES,
  isWebsiteOwnPagePath,
  safeHref,
  websiteEmailOk,
  websitePageBytes,
  type BiText,
  type WebsiteBlock,
} from './website.js';

/** Line endings normalised, trimmed (line breaks kept only where `breaks`). */
const clean = (breaks: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r\n?/g, '\n'))
    .refine((v) => isPlainText(v, breaks), { message: 'invalid_characters' })
    .transform((v) => v.trim());

const within = (max: number) => (v: string) => [...v].length <= max;

/** Required plain text. */
const plain = (max: number, breaks = false) =>
  clean(breaks)
    .refine((v) => /\S/u.test(v), { message: 'Write something' })
    .refine(within(max), { message: `At most ${max} characters` });

/** Optional plain text: empty or missing is null. */
const optional = (max: number, breaks = false) =>
  z
    .union([z.null(), clean(breaks)])
    .optional()
    .transform((v) => v || null)
    .refine((v) => v === null || within(max)(v), { message: `At most ${max} characters` });

/** Text in both languages: Bangla required (bn first), English may be empty (P2-8c.6). */
const bi = (max: number, breaks = false) =>
  z.object({
    bn: plain(max, breaks),
    en: z
      .union([z.null(), clean(breaks)])
      .optional()
      .transform((v) => v ?? '')
      .refine(within(max), { message: `At most ${max} characters` }),
  }) satisfies z.ZodType<BiText, unknown>;

/** An http(s) address, kept as `safeHref` normalises it (P2-8c.4). */
export const websiteUrlSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => [...v].length <= L.url, { message: `At most ${L.url} characters` })
  .transform((v) => safeHref(v) ?? '')
  .refine((v) => v !== '' && v.length <= L.url, { message: 'link_unsafe' });

const optionalUrl = z
  .union([z.literal(''), z.null(), websiteUrlSchema])
  .optional()
  .transform((v) => v || null);

const id = z.uuid().transform((v) => v.toLowerCase());

/** A whole number, Bangla digits too. */
const int = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? Number(toAsciiDigits(v.trim())) : v),
    z.number().int().min(min).max(max),
  );

/** One block (P2-8c, P2-8c.4): unknown types and fields are refused. */
export const websiteBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('heading'), text: bi(L.heading) }),
  z.strictObject({ type: z.literal('text'), text: bi(L.text, true) }),
  z.strictObject({ type: z.literal('image'), itemId: id }),
  z.strictObject({
    type: z.literal('list'),
    items: z.array(bi(L.listItem)).min(1).max(L.listItems),
  }),
  z.strictObject({ type: z.literal('link'), label: bi(L.linkLabel), url: websiteUrlSchema }),
  z.strictObject({ type: z.literal('contact') }),
  z.strictObject({ type: z.literal('posts'), count: int(1, L.postsInBlock) }),
  z.strictObject({
    type: z.literal('gallery'),
    album: z
      .union([z.null(), clean(false)])
      .optional()
      .transform((v) => v || null)
      .refine((v) => v === null || within(L.album)(v), { message: `At most ${L.album}` }),
    count: int(1, L.pictures),
  }),
  z.strictObject({
    type: z.literal('people'),
    group: z
      .enum(WEBSITE_PERSON_GROUPS)
      .nullish()
      .transform((v) => v ?? null),
  }),
]) satisfies z.ZodType<WebsiteBlock, unknown>;

/** A page's blocks: at most 30, and at most WEBSITE_LIMITS.pageBytes of JSON (P8-x6). */
export const websiteBlocksSchema = z
  .array(websiteBlockSchema)
  .max(L.blocks)
  .refine((blocks) => websitePageBytes(blocks) <= L.pageBytes, { message: 'page_too_big' });

/** The `updatedAt` the form opened on: an older copy is 409 STALE. */
const updatedAt = z.iso.datetime({ offset: true });

/** PATCH /website/pages/:kind: only what changed, with the copy's `updatedAt`. */
export const updateWebsitePageSchema = z.strictObject({
  title: bi(L.pageTitle).optional(),
  blocks: websiteBlocksSchema.optional(),
  updatedAt,
});
export type UpdateWebsitePage = z.output<typeof updateWebsitePageSchema>;

export const websitePageKindSchema = z.enum(WEBSITE_PAGE_KINDS);

const menuKinds = WEBSITE_PAGE_KINDS.filter((k) => k !== 'HOME') as Exclude<
  (typeof WEBSITE_PAGE_KINDS)[number],
  'HOME'
>[];

/**
 * The menu after home (P2-8c.14, P2-8c.25): every fixed page once (by kind) and the own pages (kind
 * OWN, by id), in order. Whether it names exactly the site's own pages the service checks (a page
 * added or deleted meanwhile is 409 STALE).
 */
const menuSchema = z
  .array(
    z
      .strictObject({
        kind: z.enum([...menuKinds, 'OWN']),
        ownPageId: id.nullish().transform((v) => v ?? null),
        inMenu: z.boolean(),
      })
      .refine((m) => (m.kind === 'OWN') === (m.ownPageId !== null), { message: 'menu_entry' }),
  )
  .max(menuKinds.length + L.ownPages)
  .refine((list) => menuKinds.every((k) => list.filter((m) => m.kind === k).length === 1), {
    message: 'menu_twice',
  })
  .refine(
    (list) => {
      const own = list.flatMap((m) => (m.ownPageId ? [m.ownPageId] : []));
      return new Set(own).size === own.length;
    },
    { message: 'menu_twice' },
  );

/** A phone as typed (Bangla digits too): digits, an optional leading +, 5–15 digits. */
const phone = z
  .union([z.null(), z.string()])
  .optional()
  .transform((v) =>
    v
      ? toAsciiDigits(v)
          .trim()
          .replace(/[\s\-().]/g, '')
      : null,
  )
  .refine((v) => v === null || /^\+?\d{5,15}$/.test(v), { message: 'phone_invalid' });

/** An e-mail address (websiteEmailOk, which the settings form uses too). */
const email = z
  .union([z.null(), z.string()])
  .optional()
  .transform((v) => v?.trim() || null)
  .refine((v) => v === null || websiteEmailOk(v), { message: 'email_invalid' });

/** PUT /website/settings: the whole form, with the copy's `updatedAt` (null: never saved). */
export const websiteSettingsSchema = z.strictObject({
  template: z.enum(WEBSITE_TEMPLATES),
  themePreset: z
    .enum(THEME_PRESETS)
    .nullish()
    .transform((v) => v ?? null),
  addressBn: optional(L.address, true),
  addressEn: optional(L.address, true),
  phone,
  email,
  mapUrl: optionalUrl,
  social: z
    .array(
      z.strictObject({
        network: z.enum(WEBSITE_SOCIAL_NETWORKS),
        url: websiteUrlSchema.refine((v) => v.startsWith('https://'), { message: 'https_only' }),
      }),
    )
    .max(L.socialLinks)
    .refine((list) => new Set(list.map((s) => s.network)).size === list.length, {
      message: 'social_twice',
    })
    .default([]),
  searchDescriptionBn: optional(L.searchDescription),
  searchDescriptionEn: optional(L.searchDescription),
  /** Every page after home, each once, in order: the fixed ones and the own ones (P2-8c.25). */
  menu: menuSchema,
  updatedAt: updatedAt.nullable(),
});
export type WebsiteSettingsSave = z.output<typeof websiteSettingsSchema>;
export type WebsiteSettingsBody = z.input<typeof websiteSettingsSchema>;

/** A post's day: YYYY-MM-DD (Bangla digits too), within the CHECK's range. */
const postedOn = z.preprocess(
  (v) => (typeof v === 'string' ? toAsciiDigits(v.trim()) : v),
  isoDateSchema.refine(
    (d) => d >= WEBSITE_POST_DATES.min && d <= WEBSITE_POST_DATES.max,
    'date_out_of_range',
  ),
);

/** POST /website/posts. */
export const createWebsitePostSchema = z.strictObject({
  title: bi(L.postTitle),
  body: bi(L.postBody, true),
  postedOn,
  pinned: z.boolean().default(false),
});
export type CreateWebsitePost = z.output<typeof createWebsitePostSchema>;

/**
 * PATCH /website/posts/:id: only what changed. Written out, not `.partial()` of the create
 * schema: an optional field keeps its default under zod 4, so a save without `pinned` would unpin.
 */
export const updateWebsitePostSchema = z.strictObject({
  title: bi(L.postTitle).optional(),
  body: bi(L.postBody, true).optional(),
  postedOn: postedOn.optional(),
  pinned: z.boolean().optional(),
  updatedAt,
});
export type UpdateWebsitePost = z.output<typeof updateWebsitePostSchema>;

/** The album an upload goes into (POST /website/gallery?albumBn=…&albumEn=…). */
export const websiteUploadQuerySchema = z.object({
  albumBn: plain(L.album),
  albumEn: optional(L.album),
});
export type WebsiteUploadQuery = z.output<typeof websiteUploadQuerySchema>;

/** PATCH /website/gallery/:id: only what changed. */
export const updateWebsitePictureSchema = z.strictObject({
  album: bi(L.album).optional(),
  caption: z
    .object({
      bn: optional(L.caption).transform((v) => v ?? ''),
      en: optional(L.caption).transform((v) => v ?? ''),
    })
    .optional(),
  sortOrder: int(0, 10_000).optional(),
  updatedAt,
});
export type UpdateWebsitePicture = z.output<typeof updateWebsitePictureSchema>;

// ─────────────────────────── Phase 2a: people and own pages ───────────────────────────

/** A designation in both languages, either may be empty (no designation). */
const designation = z
  .object({
    bn: optional(L.designation).transform((v) => v ?? ''),
    en: optional(L.designation).transform((v) => v ?? ''),
  })
  .default({ bn: '', en: '' });

/** A person's photo: one of the gallery's pictures (P2-8c.23), or none. */
const photoItemId = id.nullish().transform((v) => v ?? null);

/** POST /website/people. Never a phone or an e-mail (P2-8c.3). */
export const createWebsitePersonSchema = z.strictObject({
  group: z.enum(WEBSITE_PERSON_GROUPS),
  name: bi(L.personName),
  designation,
  photoItemId,
});
export type CreateWebsitePerson = z.output<typeof createWebsitePersonSchema>;
export type CreateWebsitePersonBody = z.input<typeof createWebsitePersonSchema>;

/** PATCH /website/people/:id: only what changed, with the copy's `updatedAt`. */
export const updateWebsitePersonSchema = z.strictObject({
  group: z.enum(WEBSITE_PERSON_GROUPS).optional(),
  name: bi(L.personName).optional(),
  designation: z
    .object({
      bn: optional(L.designation).transform((v) => v ?? ''),
      en: optional(L.designation).transform((v) => v ?? ''),
    })
    .optional(),
  photoItemId: id.nullable().optional(),
  sortOrder: int(0, 10_000).optional(),
  updatedAt,
});
export type UpdateWebsitePerson = z.output<typeof updateWebsitePersonSchema>;
export type UpdateWebsitePersonBody = z.input<typeof updateWebsitePersonSchema>;

/**
 * An own page's path (P2-8c.26): trimmed and lower-cased as typed, then ASCII lower-case letters,
 * digits and single hyphens, 1–40, starting and ending with a letter or digit (the CHECK's rule).
 */
export const websiteOwnPagePathSchema = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .refine(isWebsiteOwnPagePath, { message: 'path_invalid' });

/** POST /website/own-pages: the path and the name; the blocks come with the first edit. */
export const createWebsiteOwnPageSchema = z.strictObject({
  path: websiteOwnPagePathSchema,
  title: bi(L.pageTitle),
});
export type CreateWebsiteOwnPage = z.output<typeof createWebsiteOwnPageSchema>;
export type CreateWebsiteOwnPageBody = z.input<typeof createWebsiteOwnPageSchema>;

/** PATCH /website/own-pages/:id: only what changed, with the copy's `updatedAt`. */
export const updateWebsiteOwnPageSchema = z.strictObject({
  path: websiteOwnPagePathSchema.optional(),
  title: bi(L.pageTitle).optional(),
  blocks: websiteBlocksSchema.optional(),
  updatedAt,
});
export type UpdateWebsiteOwnPage = z.output<typeof updateWebsiteOwnPageSchema>;
export type UpdateWebsiteOwnPageBody = z.input<typeof updateWebsiteOwnPageSchema>;

/**
 * POST /website/unpublish (phase 2b, P2-8c.28): the latest row's number the owner saw
 * (`latestSeq`, 0 for none); another one meanwhile is 409 STALE.
 */
const expectedSeq = z.number().int().min(0).max(2_000_000_000);
export const websiteUnpublishSchema = z.strictObject({ expectedSeq });
export type WebsiteUnpublish = z.output<typeof websiteUnpublishSchema>;

/**
 * POST /website/publish: also the draft's hash the owner saw (`draftHash` of GET
 * /website/publishing); a draft changed since (an ADMIN's edit) is 409 STALE, so nothing is
 * published that the owner has not seen (P2-8c.28).
 */
export const websitePublishSchema = z.strictObject({
  expectedSeq,
  expectedDraftHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type WebsitePublish = z.output<typeof websitePublishSchema>;

/** GET /website/publications: newest first, by page. */
export const websitePublicationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(L.publicationsPage).default(20),
});
export type WebsitePublicationsQuery = z.output<typeof websitePublicationsQuerySchema>;
