# The institute website (phase 2 item 8c: the editor, its preview, the people and own pages, publishing)

Module CORE (P2-8c.11), OWNER and ADMIN only (P2-8c.9). Plan and decisions P2-8c.1 to P2-8c.12:
[plans/phase2.md](plans/phase2.md) → "Item 8c"; this build, the later phases and P2-8c.13 to
P2-8c.33: [plans/website-builder.md](plans/website-builder.md). API:
[`apps/api/src/website`](../apps/api/src/website). Web:
[`apps/web/src/app/(app)/website`](<../apps/web/src/app/(app)/website>),
[`apps/web/src/components/website`](../apps/web/src/components/website) and
[`apps/web/src/lib/website`](../apps/web/src/lib/website). Kinds, limits, `safeHref`, the
snapshot and the site's own words: [`packages/shared/src/website.ts`](../packages/shared/src/website.ts);
the schemas `website-schema.ts`; the templates `website-templates.ts`. Tables and RLS:
[database.md](database.md) → "The institute website".

## Nothing is public yet

Phase 1 builds the editor and a preview, both behind the login. No route answers without a
session and no database role reads the website for a visitor. Going public is phase 3 (Tier C,
the owner's): the `jantrik_website` role with `website_public()`, `GET /public/website/*`, the
subdomains, Caddy and DNS. Phase 2a (below) adds the people page and the institute's own pages,
still behind the login. Phase 2b adds publishing (below): the OWNER publishes and takes the site
offline, which records what visitors will see once phase 3 turns the address on. **Publishing
makes nothing public**: there is no public address yet, and the overview says so in words. See
the plan for the lists.

## What an institute gets

- **Seven fixed pages**: home, about, teachers and staff (phase 2a), admission, notices, gallery,
  contact. Each is a name (bn, en)
  and a list of **blocks** (at most 30): heading, text, picture (one of the gallery's), list,
  link, contact details, a list of the website's notices, a row of gallery pictures; together at
  most 90 000 bytes, which the editor shows as one types (P2-8c.19). A picture block whose
  picture was deleted from the gallery is marked on the block (choose another or remove it). The
  pages are made from the template on the first read (P2-8c.16); a page nobody has edited follows
  a template change, an edited one keeps its texts. Phase 2a adds a ninth block, the people (one
  group, or every group under its name).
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
  only), the search description, and the menu (home first; the other fixed pages and the own
  pages ordered together and shown or hidden; a hidden page still opens at its address:
  P2-8c.14, P2-8c.25).
- **Words that differ by institute** come from the institute's labels: the templates' texts fill
  `{class_level}`, `{section}` and `{student}` when a page is made (P2-8c.5).
- **Languages** (P2-8c.6): Bangla first, English by `?lang=en`; an English text left empty shows
  the Bangla, marked `lang="bn"`. Dates and counts through the shared formatters.

## Phase 2a: the people page and the institute's own pages

- **Teachers and staff** (`/website/people`, P2-8c.21 to P2-8c.24): three groups (teachers,
  officers and staff, the managing committee), each person a name and a designation (bn, en,
  plain text, 100 characters) and perhaps a photo, which is one of the gallery's pictures; at most
  200 people. Ordered by hand within the group (up and down); moved to another group, a person goes to its end. The page says first to ask a person
  before their photo is shown, and that no phone or address goes on the website; the table has no
  phone or e-mail column. Deleting a gallery picture clears it from every person first (audited),
  and their name and designation show alone.
- **Add from staff** (P2-8c.22): `GET /website/people/staff` lists the active staff, each with
  the profile's name, the current payroll designation (none once they have left payroll; read
  through `apps/api/src/payroll/payroll-designations.ts`, the only payroll table code outside
  payroll) and whether they are on the website already. Adding one copies the name and designation once: never a phone or a photo, and later changes on either
  side never reach the other. The group is teachers when they hold an active TEACHER role, else
  staff. A staff member is added once (409 `STAFF_ADDED`, answered before `PEOPLE_FULL` on a
  full site), only while active (422 `STAFF_NOT_ACTIVE`).
- **Own pages** (`/website/own-pages`, P2-8c.21, P2-8c.24, P2-8c.26): at most 10, each at
  `/p/<path>` (lower-case English letters, digits and single hyphens, 1 to 40, unique: 409
  `PATH_TAKEN`; it can change) with a name and the same blocks and limits as a fixed page. A new
  page starts at the end of the menu, not shown; deleting one asks first. The fixed pages are
  never deleted.
- **The menu across both** (P2-8c.25): one list in the settings, home first; a save writes the
  order and "shown" to both tables under the site's lock. A menu that names a deleted own page,
  or leaves one out, is 409 `STALE` (reload). On a site made before 2a the people page joins at
  the end of the menu, shown.
- **The snapshot, version 2** (P2-8c.27): the menu as the shown pages' paths (`''` for home), the
  own pages among the pages (kind `OWN`, path `p/<path>`), and the people by group (name,
  designation, picture id only when the picture is in the snapshot). Never a phone, a staff id
  or a user.

## Phase 2b: publishing

- **Publish** (`/website`, the overview's publishing card; P2-8c.28 to P2-8c.33): the OWNER copies
  the draft into a new publication: the version 2 snapshot exactly as `GET /website/preview`
  builds it, its SHA-256 over canonical JSON (keys sorted) and its size. **Take offline** writes a
  row of its own. Both are rows of `website_publications`, append-only, numbered 1, 2, 3, … per
  institute; the site's state is the latest row (none: never published; PUBLISH: published;
  OFFLINE: offline). Past publications are kept (P2-8c.2). Each asks to confirm first.
- **What it says** (P2-8c.33): the state in words (never published; published, version n, on a
  date, by whom; offline since a date, by whom), "the draft has changes not yet published" when
  the draft's hash differs from the latest publish's, the draft's size against 4 MB, the last few
  publications, and plainly that the website has no public address yet and that what is published
  now is what visitors will see once the address is turned on. An ADMIN sees all of it and "only
  the owner can publish or take the site offline", with no buttons (P2-8c.9).
- **Refusals**: 409 `STALE` (someone published or took it offline meanwhile: the request sends
  the latest number it saw; or, for a publish, the draft changed since the owner's page showed
  it: the request also sends that draft's hash, so an ADMIN's later edit is never published
  unseen), `NOTHING_TO_PUBLISH` (the draft is the published version; after
  OFFLINE the same content may be published again, which puts the site back), `NOT_PUBLISHED`
  (take offline only while published), `PUBLISHES_TODAY_FULL` (30 publishes and take-offlines a
  day, the institute's own day, P2-8c.30); 422 `SITE_TOO_BIG` (over 4 MB of snapshot JSON, with
  the size: delete old website notices, the largest part, or shorten long pages; P2-8c.29).
- **Pictures** (P2-8c.32): a publication names its pictures by their gallery id. A picture deleted
  from the gallery is gone from the published site at once: a guardian's request to remove a
  child's photo never waits for the next publish. The gallery's delete confirm says so when the
  picture is in the live publication; the preview's published view leaves such pictures out, as
  phase 3 will.
- **The preview's switch**: draft or published (`?version=published`, `GET
/website/publications/latest`), drawn by the same renderer; offline, it says the site is
  offline and shows the last published version. The logo: the published view shows one when the
  publication names one, and draws the profile's current logo (the only logo the app serves).
- **The institute's export** (P2-8c.34): every publication row (number, action, size, hash, who,
  when), without the `snapshot` column: the published copies are the website's own text, already
  in the export from the draft tables, and each can be 4 MB.
- **Phase 3 reads** only the latest row by `seq`: a PUBLISH, its snapshot; an OFFLINE or none,
  "not available". Through its own role and definer functions (Tier C), none of them yet.

## The preview

`/website/preview/[[...path]]`: the draft's snapshot (`GET /website/preview`, the same shape
phase 3 will publish) drawn by the site renderer inside the app: at 390 px or the full width
(`?view=phone`), in Bangla or English. Its links stay in the preview. Pictures and the logo come
through the OWNER/ADMIN image routes (P2-8c.20), never a public address. The snapshot carries no
student data: the institute's texts, its profile's name, address, phone, e-mail and logo, its
website notices and pictures.

## API

All under `/website`, `@RequireModule('CORE')`, `@Roles('OWNER', 'ADMIN')`: `GET|PUT settings`;
`GET pages`, `GET|PATCH pages/:kind`; `GET|POST people`, `GET people/staff`,
`POST people/from-staff/:staffProfileId`, `PATCH|DELETE people/:id`; `GET|POST own-pages`,
`GET|PATCH|DELETE own-pages/:id`; `GET|POST posts`, `POST posts/from-notice/:noticeId`,
`GET|PATCH|DELETE posts/:id`; `GET|POST gallery` (multipart, `?albumBn=&albumEn=`),
`PATCH|DELETE gallery/:id`, `GET gallery/:id/image` (private, no-cache); `GET preview`. Edits send
`updatedAt` (409 `STALE`); every write is audited (`website_settings`, `website_page`,
`website_post`, `website_gallery_item`, `website_person`, `website_own_page`, `website_publication`). Phase 2b:
`GET publishing` (with `draftHash`), `POST publish` (`{ expectedSeq, expectedDraftHash }`) and
`POST unpublish` (`{ expectedSeq }`), the OWNER only (an ADMIN gets 403), `GET publications?page=&pageSize=` (newest first, at most 50 a page, never a
snapshot), `GET publications/latest` (404 when never published); `GET gallery` adds `published`,
the picture ids the live publication names. Codes: `STALE`,
`POSTS_FULL` (500), `PICTURES_FULL` (300), `PEOPLE_FULL` (200), `OWN_PAGES_FULL` (10),
`PATH_TAKEN`, `STAFF_ADDED`, `STAFF_NOT_ACTIVE`, `STAFF_NO_NAME`, `NOTICE_COPIED`, `NOTICE_NOT_PUBLISHED`, `NOTICE_NOT_FOR_ALL`, `NOTICE_WITHDRAWN`,
`NOTICE_EMPTY`, `PICTURE_NOT_FOUND`, `NOTHING_TO_PUBLISH`, `NOT_PUBLISHED`,
`PUBLISHES_TODAY_FULL` (30), `SITE_TOO_BIG` (422, with `bytes` and `maxBytes`), the 400 messages `page_too_big` (a page over 90 000 bytes of
blocks, under the 100 KB body limit, P8-x6) and `date_out_of_range`, and the image codes of the
files module.

## Tests

`packages/shared/src/website.test.ts` (block schema, link safety, templates, limits),
`packages/db/test/website-rls.test.ts` (isolation, keys, grants, CHECKs; phase 2a's two tables
too), `apps/api/test/website.e2e-spec.ts` (roles, STALE, copy from a notice, the picture kind and
cap, the snapshot, audit rows, another institute's rows), `apps/api/test/website-people.e2e-spec.ts`
(phase 2a: people, photos, add from staff, the caps, own pages and their paths, the menu across
both, the version 2 snapshot without phones, another institute's rows),
`apps/web/src/components/website/site/site-view.test.ts` (`javascript:`, `data:` and `<script>`
stay inert, in people and own pages too), `apps/web/src/lib/website/blocks.test.ts`,
`apps/web/e2e/website.spec.ts` (390 px: edit the about page, add a notice, see both in the
preview) and `apps/web/e2e/website-people.spec.ts` (390 px: add a teacher, make an own page, put
it in the menu, see both in the preview). Phase 2b: `website-rls.test.ts` (the publications:
isolation, no UPDATE or DELETE, the CHECKs, one row per number),
`apps/api/src/website/website-publishing.spec.ts` (the canonical hash, the size cap, pictures
deleted after publishing), `apps/api/test/website-publishing.e2e-spec.ts` (roles, STALE, nothing
to publish, `draftChanged`, offline and back, NOT_PUBLISHED, no phones or student data, the daily
cap, audit rows, another institute's rows, SITE_TOO_BIG), `apps/web/src/lib/website/publishing.test.ts`
(the state in words, what the buttons allow) and `apps/web/e2e/website-publishing.spec.ts` (390
px: publish, edit, "changes not yet published", take offline).
