# Item 8c: the institute website builder

Branch `feat/website-builder`. The plan and decisions P2-8c.1 to P2-8c.12 are in
[phase2.md → Item 8c](phase2.md#item-8c-institute-website-builder). The owner (23 Dec 2026): "static
public pages (home, about, notices, gallery, contact, admission link) on a path-based preview.
Public results by roll stay off and out of this PR." Confirmed Tier B on 24 Dec.

## Phase 1 (this PR, Tier B): the editor and a preview behind the login

**Nothing is public.** OWNER/ADMIN edit the site inside the app (module CORE) and see the draft at
`/website/preview[/<page>]`, exactly as the public site will later render it.

- **Tables** (one migration `website_builder`; each: `tenant_id` NOT NULL, RLS enabled and forced,
  wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`, composite
  keys, exit class `INSTITUTE`, audit entity NOT_YET_LISTED, isolation test
  `packages/db/test/website-rls.test.ts`, listed in `schema-safety.test.ts`):
  - `website_settings`: one row per institute: `template` (`website_template`: CLASSIC, MODERN),
    `theme_preset` (NULL: the institute's own theme), contact overrides (address bn/en, phone,
    e-mail), `map_url`, `social_links` (jsonb), the search description bn/en, `updated_by_id`.
    Grants `SELECT, INSERT`, UPDATE of the editable columns.
  - `website_pages`: `kind` (`website_page_kind`: HOME, ABOUT, ADMISSION, NOTICES, GALLERY,
    CONTACT; `UNIQUE (tenant_id, kind)`), titles bn/en, `blocks` (jsonb, the shared zod schema),
    `sort_order`, `in_menu`, `updated_by_id` (NULL until a person edits it). Grants `SELECT,
INSERT`, UPDATE of the editable columns; no DELETE (the fixed pages are never deleted).
  - `website_posts`: title and body bn/en, `posted_on`, `pinned`, `notice_id` (composite to
    `notices`, nullable, one post per notice), who wrote and changed it. Grants `SELECT, INSERT,
DELETE`, UPDATE of the editable columns (never the notice).
  - `website_gallery_items`: `album_bn`/`album_en`, `image_file_id` + `image_file_kind` (always
    WEBSITE_IMAGE, composite to `stored_files (tenant_id, id, kind)`, unique), captions bn/en,
    `sort_order`. The same grants as posts (never the file: a new picture is a new item).
  - `stored_file_kind` gains `WEBSITE_IMAGE` (its own migration, as item 2a's QUESTION_IMAGE): WebP
    first, else JPEG, 1600 px, 250 KB; the `stored_files_mime` and `stored_files_size` CHECKs are
    re-made with every other kind's rule word for word.
- **API** `/website/*`, `@RequireModule('CORE')`, `@Roles('OWNER', 'ADMIN')`: `GET|PUT settings`;
  `GET pages`, `GET|PATCH pages/:kind`; `GET|POST posts`, `GET|PATCH|DELETE posts/:id`,
  `POST posts/from-notice/:noticeId`; `GET|POST gallery` (the upload: multipart `file`, the album
  in the query), `PATCH|DELETE gallery/:id`, `GET gallery/:id/image`; `GET preview` (the whole
  draft as one snapshot, `WebsiteSnapshot` in `packages/shared`, the shape the public part will
  read). Edits send `updatedAt` (409 STALE); every write is audited (`website_settings`,
  `website_page`, `website_post`, `website_gallery_item`).
- **Shared:** `website.ts` (kinds, limits, `safeHref`, the snapshot types, the site's own words
  bn/en), `website-schema.ts` (the block and request schemas), `website-templates.ts` (CLASSIC and
  MODERN: the starter pages in bn and en, with `{class_level}`-style tokens filled from the
  institute's labels).
- **Web:** sidebar "ওয়েবসাইট" (admin group, OWNER/ADMIN, an icon the shell already has);
  `/website` (overview, "this is a preview; going public comes later"), `/website/pages/[kind]`
  (blocks with bn and en side by side, one column on a phone), `/website/posts`,
  `/website/gallery` (with the guardians' consent reminder), `/website/settings`,
  `/website/preview/[[...path]]` (390 px / desktop switch, bn/en switch). The site renderer is
  plain markup (`components/website/site/*`): no state, no effects, links only through `safeHref`.
- **Tests:** shared (blocks, link safety, templates), db (isolation, schema-safety, exit tables,
  the files CHECKs), API e2e `website.e2e-spec.ts` (roles, STALE, copy from a notice, image kind
  and cap, the snapshot, audit rows, another institute's rows), web unit (the renderer keeps
  `javascript:`, `data:` and `<script>` inert), Playwright `website.spec.ts` at 390 px.

## Phase 2 (Tier B): more content and publishing, in two PRs

The owner (27 Dec 2026): "Website phase 2: yes, start it (teachers/staff/committee pages, custom
pages, publishing). Tier B as usual." Phase 2 is two PRs, one after the other. Neither changes a
grant, policy or column grant of an existing table (phase 1's four website tables included):
what needs one is shaped as a new table instead (P2-8c.21). Nothing in either is public.

### 2a (branch `feat/website-people`): the people page and the institute's own pages

- **Tables** (one migration `website_people_and_own_pages`, plus `website_page_kind_people` alone
  before it: `ALTER TYPE … ADD VALUE` cannot be used in the transaction that adds it, as phase
  1's `WEBSITE_IMAGE`). Each: `tenant_id` NOT NULL, RLS enabled and forced, wrapped
  `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`, composite keys
  `ON DELETE RESTRICT`, exit class `INSTITUTE`, audit entity NOT_YET_LISTED, isolation test in
  `website-rls.test.ts`, listed in `schema-safety.test.ts`:
  - `website_page_kind` gains `PEOPLE` (path `people`): a fixed page like the other six, made from
    the template on the first read (by INSERT, which the app holds; no backfill).
  - `website_people`: `group` (`website_person_group`: TEACHER, STAFF, COMMITTEE), `name_bn`,
    `name_en`, `designation_bn`, `designation_en`, `photo_item_id` (composite to
    `website_gallery_items (tenant_id, id)`, nullable), `staff_profile_id` (composite to
    `staff_profiles (tenant_id, id)`, nullable, `UNIQUE (tenant_id, staff_profile_id)`, never
    changed), `sort_order` (0–10 000), who made and changed it. No phone or e-mail column
    (P2-8c.3). Grants `SELECT, INSERT, DELETE`, UPDATE of the texts, group, photo, order and
    `updated_*`; never `staff_profile_id` or `created_by_id`.
  - `website_own_pages`: `path` (`UNIQUE (tenant_id, path)`, P2-8c.26), `title_bn`, `title_en`,
    `blocks` (the same shared schema, 90 000-byte API limit and 100 000-byte CHECK as
    `website_pages`), `sort_order` (1–100), `in_menu`, who made and changed it. Grants `SELECT,
INSERT, DELETE`, UPDATE of the path, titles, blocks, order, menu and `updated_*`.
- **API** (`/website`, CORE, OWNER/ADMIN, phase 1's patterns: `updatedAt` → 409 `STALE`, every
  write audited as `website_person` or `website_own_page`): `GET|POST people`, `PATCH|DELETE
people/:id`, `GET people/staff` (the active staff to add from: name and payroll designation,
  never a phone), `POST people/from-staff/:staffProfileId`; `GET|POST own-pages`,
  `GET|PATCH|DELETE own-pages/:id` (the fixed pages stay at `pages/:kind`, never deleted);
  `PUT settings` orders the menu across both tables (P2-8c.25); `GET preview` carries the people
  and the own pages (`WebsiteSnapshot` version 2). Deleting a gallery picture clears it from any
  person first, in the same transaction (P2-8c.23).
- **Shared:** the `people` block (one group, or all of them under their names), the PEOPLE page's
  starter blocks in both templates, the own-page path schema, the limits (P2-8c.24).
- **Web:** `/website/people` (the three groups; add, edit, order, delete; a photo from the
  gallery; "add from staff"; the consent reminder), `/website/own-pages` (list, "new page") and
  `/website/own-pages/[id]` (path, titles, the same block editor; delete with a confirm), the
  settings' menu with both kinds, the preview at `/website/preview/people` and
  `/website/preview/p/<path>`. No sidebar entry: the website overview links them.
- **Out of 2a:** publishing (2b), the "students by class and gender" block, results by roll.

### 2b (later, another builder): publishing

`website_publications`: append-only (`SELECT, INSERT` only), the OWNER only (P2-8c.2, P2-8c.9):
a publish is a row holding the whole `WebsiteSnapshot` (version 2: the people and own pages of 2a
included), and "take offline" is its own row (a kind, no snapshot), so the site's state is the
latest row and no existing table's grants change (the phase 1 plan's `published_version`,
`published_at` and `offline_at` on `website_settings` would have needed new column grants: Tier
C). The overview shows "published on a date" or "offline"; the public read of the latest row is
phase 3.

## Phase 3 (Tier C, the owner): going public

The NOLOGIN role `jantrik_website` with `website_public(slug)` and `website_public_image(slug, id)`
(definer functions, policies `TO jantrik_website`); `GET /public/website/:slug[/images/:id]`;
hostnames, the wildcard certificate, Caddy, DNS and their `.env` lines (P2-8c.1, P2-8c.7); the
WEBSITE module key (P2-8c.11); docs/exit.md (a site goes offline when access ends, P2-8c.10).
Results by roll stay off (asked in phase2.md).

## Decisions added in the build (defaults; the owner confirms them with the PR)

- **P2-8c.13 A page's picture comes from the gallery.** Default: every WEBSITE_IMAGE is uploaded
  to the gallery; an image block names a gallery picture (`itemId`). So each file has exactly one
  composite key (`website_gallery_items`), the 300 cap (P2-8c.12) is a count of gallery rows taken
  under the institute's file lock, and a deleted picture leaves its block empty (not shown).
- **P2-8c.14 The menu.** Default: the home page is always first and always in the menu (the
  site's name links to it too); the other five are ordered and shown or hidden in the settings
  (`sort_order`, `in_menu` on `website_pages`). A page hidden from the menu still opens by its
  path.
- **P2-8c.15 The theme.** Default: `theme_preset` NULL follows the institute's app theme (preset
  and accent); a chosen preset uses its own colours. Light or dark follows the visitor's system
  (in the preview: the app's own mode); never forced dark.
- **P2-8c.16 Changing the template.** Default: the template is the layout and the starter pages.
  Pages are made from it on the first read; a page nobody has edited yet (`updated_by_id` NULL)
  follows a template change, an edited page keeps its texts.
- **P2-8c.17 Copy from a notice.** Confirmed by the owner, 27 Dec 2026 ("keep it as built").
  Default (changed in review): only a notice that is already
  out to everyone: published (its publish time has passed; `noticeState` PUBLISHED or EXPIRED)
  and addressed to everyone or all guardians (audience `ALL` or `GUARDIANS`, with no class or
  section targets). The picker lists only those and says so in words; the API refuses the rest
  with 422 `NOTICE_NOT_PUBLISHED` (a draft or a scheduled notice), `NOTICE_NOT_FOR_ALL` (`STAFF`,
  or targeted to some classes or sections) or `NOTICE_WITHDRAWN` (shared `noticeCopyRefusal`).
  The posts become public in phase 3, so a draft, a staff notice or one meant for some classes
  must never get there by a copy. Alternative for the owner: list every notice, show its audience
  and state, and ask to confirm. Text only: the notice's title and body become the post's Bangla
  title and body (a notice has one language), today's date, not pinned. One post per notice (409
  NOTICE_COPIED); later edits of either never reach the other.
- **P2-8c.18 Contact.** Default: name, address, phone, e-mail and logo come from the institute
  profile (the registered name when it has none); the settings may override the address, phone
  and e-mail. The map is an http(s) link (a maps share link), never an embed. Social links:
  Facebook, YouTube, Instagram, X and LinkedIn, each once, https only.
- **P2-8c.19 Limits.** Default: 30 blocks a page, 500 posts, 300 pictures (P2-8c.12); text blocks
  up to 3000 characters a language, a post's body up to 5000 (as a notice). A page's blocks take
  at most 90 000 bytes of JSON (`WEBSITE_LIMITS.pageBytes`, 400 `page_too_big`), under the API's
  100 KB body limit (P8-x6): 30 full Bangla blocks would be about 270 KB a language. The editor
  shows the size as one types, warns past 80 % and does not send a page over it; the CHECK allows
  100 000 bytes (the stored jsonb text adds a space after each `:` and `,`). A post's date is
  2000-01-01 to 2100-12-31, as its CHECK.
- **P2-8c.20 Pictures in the preview.** Default: read through an OWNER/ADMIN route
  (`GET /website/gallery/:id/image`, `Cache-Control: private`), as every stored file today; the
  public image route is phase 3.

## Decisions added in phase 2a (defaults; the owner confirms them with the PR)

- **P2-8c.21 Own pages in their own table.** Default: `website_own_pages`, not kind OWN in
  `website_pages` as the first plan said. `website_pages` then keeps its grants (no DELETE: a
  fixed page can never be deleted, by the database itself) and no grant, policy or column grant
  of an existing table changes, which keeps 2a Tier B. An own page has the same blocks, schema
  and limits as a fixed page; only its path and its DELETE differ.
- **P2-8c.22 What "add from staff" copies.** Default: the staff profile's names (its Bangla name
  as Bangla, its other name as English; the one name as Bangla when there is no Bangla one) and,
  when the person is on payroll now, the payroll designation (bn, en), as text, once (409
  `STAFF_ADDED` the second time). Never the phone, an e-mail or a photo: the office's number only
  (P2-8c.3). Only staff with an active staff membership here (422 `STAFF_NOT_ACTIVE`); another
  institute's profile does not exist here (404). The person's row keeps `staff_profile_id` only so
  the same person is not added twice; later edits on either side never reach the other. The
  designation is read through payroll's own read-only reader (`PayrollDesignations`), never its
  tables. Only a current payroll row offers one: no leaving date, or one from today on (payroll
  pays until then); someone who has left payroll is offered with no designation. The group:
  teachers when they hold an active TEACHER role here, else officers and staff; it can be
  changed like any person's.
- **P2-8c.23 A person's photo.** Default: optional, one of the gallery's pictures (P2-8c.13: every
  website picture lives in the gallery), never the staff or student photo. The people page says
  to ask the person before showing their photo. Deleting the picture from the gallery clears it
  from every person using it, in the same transaction and before the delete; the person then has
  no photo (their name and designation show alone).
- **P2-8c.24 Limits.** Default: 200 people a site (409 `PEOPLE_FULL`) and 10 own pages (409
  `OWN_PAGES_FULL`), each counted under the site's lock as posts are. A name and a designation
  are one line of at most 100 characters (a staff name is at most 100, a payroll designation 80);
  an own page's title at most 60, as a fixed page's; its blocks as a fixed page's (30 blocks,
  90 000 bytes).
- **P2-8c.25 The menu across fixed and own pages.** Default: home is first and always shown
  (P2-8c.14); the six other fixed pages and the own pages are ordered together in one list in the
  settings, each shown or hidden. One save writes both tables' `sort_order` and `in_menu` under
  the site's lock; a menu that does not name every page exactly once is 409 `STALE` (a page was
  added or deleted meanwhile: reload). A new own page joins the end of the list, out of the menu
  until it is turned on (a half-written page never appears there by itself). On a site made
  before 2a, the people page joins the end of the menu, shown, as every starter page.
- **P2-8c.26 Own-page paths.** Default: each own page opens at `/p/<path>`, so it never meets a
  fixed page's path (or a later one's). The path is ASCII: lower-case letters, digits and single
  hyphens, 1–40 characters, starting and ending with a letter or digit (`fees-2027`); unique in
  the site (409 `PATH_TAKEN`); the same rule in the schema and a CHECK. It may be changed while
  nothing is public; phase 3 decides whether a changed path keeps the old one as a redirect.
- **P2-8c.27 The snapshot, version 2.** Default: `WebsiteSnapshot` gains `people` (group, names,
  designations, the gallery picture's id, in order; no phone, e-mail or staff link) and the own
  pages among `pages` (kind `OWN`, path `p/<path>`, their id for the editor's link), and `menu`
  becomes the shown pages' paths in order ('' for home). 2b stores this shape; phase 3 reads it.
