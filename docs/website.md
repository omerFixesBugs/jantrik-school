# The institute website (phase 2 item 8c, phase 1: the editor and its preview)

Module CORE (P2-8c.11), OWNER and ADMIN only (P2-8c.9). Plan and decisions P2-8c.1 to P2-8c.12:
[plans/phase2.md](plans/phase2.md) → "Item 8c"; this build, the later phases and P2-8c.13 to
P2-8c.20: [plans/website-builder.md](plans/website-builder.md). API:
[`apps/api/src/website`](../apps/api/src/website). Web:
[`apps/web/src/app/(app)/website`](<../apps/web/src/app/(app)/website>),
[`apps/web/src/components/website`](../apps/web/src/components/website) and
[`apps/web/src/lib/website`](../apps/web/src/lib/website). Kinds, limits, `safeHref`, the
snapshot and the site's own words: [`packages/shared/src/website.ts`](../packages/shared/src/website.ts);
the schemas `website-schema.ts`; the templates `website-templates.ts`. Tables and RLS:
[database.md](database.md) → "The institute website".

## Nothing is public yet

Phase 1 builds the editor and a preview, both behind the login. No route answers without a
session, no database role reads the website for a visitor, and there is no publish button: the
overview and the preview say so in words. Going public is phase 3 (Tier C, the owner's): the
`jantrik_website` role with `website_public()`, `GET /public/website/*`, the subdomains, Caddy
and DNS, and `website_publications` (publish, take offline). Phase 2 adds the people page, the
institute's own pages and the students-by-class block. See the plan for both lists.

## What an institute gets

- **Six fixed pages**: home, about, admission, notices, gallery, contact. Each is a name (bn, en)
  and a list of **blocks** (at most 30): heading, text, picture (one of the gallery's), list,
  link, contact details, a list of the website's notices, a row of gallery pictures; together at
  most 90 000 bytes, which the editor shows as one types (P2-8c.19). A picture block whose
  picture was deleted from the gallery is marked on the block (choose another or remove it). The
  pages are made from the template on the first read (P2-8c.16); a page nobody has edited follows
  a template change, an edited one keeps its texts.
- **Content is data** (P2-8c.4): plain text with line breaks, no HTML, scripts, embeds or custom
  CSS. A link is clickable only to http or https (`safeHref`: the schema refuses others, and the
  renderer checks again and shows anything else as text). The map is a link. The renderer
  (`components/website/site/site-view.tsx`) has no state or effects and never sets HTML; the
  phone menu is a `<details>` element.
- **Admission** (P2-8c.8): the page's text and an "অনলাইনে আবেদন করুন" button to
  `/apply/<slug>`, the existing application page (it says whether applications are open).
- **The website's notices**: written on `/website/posts`, or copied from the notice board (text
  only, today, not pinned; each notice once). Only a published notice for everyone or all
  guardians can be copied: never a draft, a scheduled notice, a staff notice, one for some
  classes or sections, or a withdrawn one (P2-8c.17). A post's date is 2000 to 2100.
  Important ones first, then the newest. They never reach the notice board, nor it them.
- **Gallery**: pictures in albums, with captions (P2-8c.12): a `WEBSITE_IMAGE` file each (WebP,
  JPEG as a fallback, within 1600 px and 250 KB, on white), counted in the institute's storage,
  at most 300. The page says to ask a guardian before a student's picture and to keep names and
  rolls out of captions (P2-8c.3).
- **Settings**: the template (CLASSIC: the name in the middle and the menu under it; MODERN: the
  menu on top, a large heading on home), the colours (the institute's app theme and accent, or
  another preset; light or dark as the visitor's device, never forced dark: P2-8c.15), contact
  overrides over the profile's address, phone and e-mail, the map link, five social links (https
  only), the search description, and the menu (home first; the other five ordered and shown or
  hidden; a hidden page still opens at its address: P2-8c.14).
- **Words that differ by institute** come from the institute's labels: the templates' texts fill
  `{class_level}`, `{section}` and `{student}` when a page is made (P2-8c.5).
- **Languages** (P2-8c.6): Bangla first, English by `?lang=en`; an English text left empty shows
  the Bangla, marked `lang="bn"`. Dates and counts through the shared formatters.

## The preview

`/website/preview/[[...path]]`: the draft's snapshot (`GET /website/preview`, the same shape
phase 3 will publish) drawn by the site renderer inside the app: at 390 px or the full width
(`?view=phone`), in Bangla or English. Its links stay in the preview. Pictures and the logo come
through the OWNER/ADMIN image routes (P2-8c.20), never a public address. The snapshot carries no
student data: the institute's texts, its profile's name, address, phone, e-mail and logo, its
website notices and pictures.

## API

All under `/website`, `@RequireModule('CORE')`, `@Roles('OWNER', 'ADMIN')`: `GET|PUT settings`;
`GET pages`, `GET|PATCH pages/:kind`; `GET|POST posts`, `POST posts/from-notice/:noticeId`,
`GET|PATCH|DELETE posts/:id`; `GET|POST gallery` (multipart, `?albumBn=&albumEn=`),
`PATCH|DELETE gallery/:id`, `GET gallery/:id/image` (private, no-cache); `GET preview`. Edits send
`updatedAt` (409 `STALE`); every write is audited (`website_settings`, `website_page`,
`website_post`, `website_gallery_item`). Codes: `STALE`, `POSTS_FULL` (500), `PICTURES_FULL`
(300), `NOTICE_COPIED`, `NOTICE_NOT_PUBLISHED`, `NOTICE_NOT_FOR_ALL`, `NOTICE_WITHDRAWN`,
`NOTICE_EMPTY`, `PICTURE_NOT_FOUND`, the 400 messages `page_too_big` (a page over 90 000 bytes of
blocks, under the 100 KB body limit, P8-x6) and `date_out_of_range`, and the image codes of the
files module.

## Tests

`packages/shared/src/website.test.ts` (block schema, link safety, templates, limits),
`packages/db/test/website-rls.test.ts` (isolation, keys, grants, CHECKs),
`apps/api/test/website.e2e-spec.ts` (roles, STALE, copy from a notice, the picture kind and cap,
the snapshot, audit rows, another institute's rows), `apps/web/src/components/website/site/site-view.test.ts`
(`javascript:`, `data:` and `<script>` stay inert), `apps/web/src/lib/website/blocks.test.ts`, and
`apps/web/e2e/website.spec.ts` (390 px: edit the about page, add a notice, see both in the
preview).
