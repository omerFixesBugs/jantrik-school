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

### 2b (branch `feat/website-publishing`): publishing

**Nothing becomes public.** Publishing records the version visitors will see once phase 3 turns
the public address on; taking the site offline records that it must not be shown. The OWNER only
(P2-8c.2, P2-8c.9). No grant, policy or column grant of an existing table changes: the state lives
in the new table alone (the phase 1 plan's `published_*` columns on `website_settings` would have
needed new column grants: Tier C).

- **Table** (one migration `website_publications`; `tenant_id` NOT NULL, RLS enabled and forced,
  wrapped `tenant_isolation`, `UNIQUE (tenant_id, id)`, indexes leading with `tenant_id`, exit
  class `INSTITUTE` with `snapshot_hash` reviewed and `snapshot` excluded (P2-8c.34), audit entity `website_publication`
  NOT_YET_LISTED, isolation test in `website-rls.test.ts`, listed in `schema-safety.test.ts`):
  `website_publications`: `seq` (1, 2, 3, … per institute), `action` (`website_publication_action`:
  PUBLISH, OFFLINE), `snapshot` (jsonb), `snapshot_hash`, `snapshot_bytes`, `created_by_id`,
  `created_at`. One unique index `(tenant_id, seq DESC)`: the uniqueness and phase 3's "latest
  row" read. CHECKs: the three snapshot columns present iff PUBLISH; the hash 64 lower-case hex;
  `seq` ≥ 1; `snapshot_bytes` 2 to 4 000 000. Grants `SELECT, INSERT` only (P2-8c.28).
- **API** (`/website`, CORE; reading OWNER/ADMIN, writing OWNER only, an ADMIN gets 403):
  `GET publishing` (the state NEVER, PUBLISHED or OFFLINE; `latestSeq`, 0 when none; the latest
  PUBLISH's number, time, who and size; when it went offline and who; `draftChanged` and
  `draftHash`; the draft's size against the cap; today's count against the daily cap);
  `POST publish {expectedSeq, expectedDraftHash}` and `POST unpublish {expectedSeq}` under the
  site lock (`lockSite`): 409 `STALE` (another latest row, or for a publish a draft changed since),
  `NOTHING_TO_PUBLISH`, `NOT_PUBLISHED`, `PUBLISHES_TODAY_FULL`; 422 `SITE_TOO_BIG` (with the
  size); each row audited (`website_publication`); `GET publications?page=` (newest first, 20 a
  page; seq, action, who, when, bytes; never a snapshot); `GET publications/latest` (the latest
  PUBLISH's snapshot for the preview, its pictures as the gallery has them now, P2-8c.32; 404 when
  never published). `GET gallery` adds the ids of the pictures the live publication names.
- **Web:** the `/website` overview's publishing card (the state in words, "the draft has changes
  not yet published", the size, **Publish** and **Take offline** each with a confirm, the last few
  publications, and plainly: no public address yet, P2-8c.33); an ADMIN sees the state and "only
  the owner can publish", no buttons. The preview's draft/published switch (`?version=published`,
  the same renderer). The gallery's delete confirm when the picture is published. No sidebar
  entry, no shell change.
- **Tests:** db (isolation, UPDATE and DELETE denied, the CHECKs, the unique `seq`, schema-safety,
  exit tables); API e2e `website-publishing.e2e-spec.ts` (roles, STALE, NOTHING_TO_PUBLISH,
  `draftChanged`, offline then publish again, NOT_PUBLISHED, no phones or student data, the daily
  cap, audit rows, another institute's rows) and unit (the canonical hash, the size check); web
  unit (the state text, what the buttons allow); Playwright `website-publishing.spec.ts` (390 px).
- **Phase 3 reads** only the latest row by `seq`: PUBLISH, its snapshot; OFFLINE or none, "not
  available". Through its own role and definer functions (Tier C), none of them here.

## Phase 3 (Tier C, the owner): going public

The NOLOGIN role `jantrik_website` with `website_public(slug)` and `website_public_image(slug, id)`
(definer functions, policies `TO jantrik_website`); `GET /public/website/:slug[/images/:id]`;
hostnames, the wildcard certificate, Caddy, DNS and their `.env` lines (P2-8c.1, P2-8c.7); the
WEBSITE module key (P2-8c.11); docs/exit.md (a site goes offline when access ends, P2-8c.10).
Results by roll stay off (asked in phase2.md). The "students by class and gender" block comes
with this phase (the owner, 27 Dec 2026), and the phase waits for the domain.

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

Confirmed by the owner, 27 Dec 2026: P2-8c.21 to P2-8c.27 as built.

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

## Decisions added in phase 2b (defaults; the owner confirms them with the PR)

Confirmed by the owner, 27 Dec 2026: P2-8c.28 to P2-8c.34 as built, past publications staying
out of the export.

- **P2-8c.28 The publish state as append-only rows.** Default: `website_publications`, one row per
  publish (PUBLISH, with the snapshot) and per "take offline" (OFFLINE, no snapshot), numbered
  `seq` 1, 2, 3, … per institute. The state is the latest row: none, never published; PUBLISH,
  published with that snapshot; OFFLINE, offline. `SELECT, INSERT` only: no row is changed or
  deleted (P2-8c.2: past publications are kept; restoring one comes later). Both writes send the
  `seq` they saw (`expectedSeq`, 0 for none) and run under the site lock, so two owners pressing at
  once get one row and a 409 `STALE`. A publish also sends the draft's hash the owner's page showed
  (`expectedDraftHash`): a draft changed since (an ADMIN's edit) is 409 `STALE`, never published
  unseen.
- **P2-8c.29 What a publication holds, and the size cap.** Default: the version 2 snapshot exactly
  as `GET /website/preview` builds it (the same function), the SHA-256 of its canonical JSON (keys
  sorted; the snapshot carries no time of its own and every list in it ends its order with the
  id, so the same content always gives the same hash)
  and that JSON's size in bytes. The cap: 4 MB of snapshot JSON (`WEBSITE_LIMITS.publicationBytes`
  = 4 000 000 bytes, the CHECK the same; 422 `SITE_TOO_BIG` with the size). The worst case is
  about 18 MB: 17 full pages (7 fixed, 10 own) × 90 000 bytes = 1.5 MB; 500 posts with
  5000-character bodies in both languages ≈ 31 KB each = 15.5 MB; 200 people ≈ 0.3 MB; 300
  pictures' names and captions ≈ 0.5 MB. A usual site is under 1 MB (pages 100–300 KB, 200
  notices of about 600 Bangla characters ≈ 2 KB each). 4 MB holds every page full and still about
  1.7 MB of notices (some 850 usual ones). Kept at 4 MB because phase 3 reads the whole latest
  snapshot to draw a page. The overview shows the draft's size against the cap and, near or over
  it, says to delete old website notices (the largest part) or shorten long pages.
- **P2-8c.30 The daily cap.** Default: 30 rows (publish and take offline together) a day per
  institute, by its own calendar day (`tenants.timezone`); the 31st is 409 `PUBLISHES_TODAY_FULL`
  with `max`, as phase 1's caps. The rows are never deleted, so the cap also bounds the table.
- **P2-8c.31 Nothing to publish.** Default: when the latest row is a PUBLISH with the draft's own
  hash, 409 `NOTHING_TO_PUBLISH` and no row (the button is off and says why). After OFFLINE the same
  content may be published again: that puts the site back. "The draft has changes not yet
  published" (`draftChanged`) is the same comparison against the latest PUBLISH. "Take offline"
  only while published (409 `NOT_PUBLISHED`).
- **P2-8c.32 A picture deleted after publishing.** Default: a publication names its pictures by
  their gallery id only (it never copies bytes). A picture deleted from the gallery is gone from the
  published site at once (P2-8c.12: served only while the gallery has it and the latest publication
  names it), so a guardian's request to remove a child's photo never waits for the next publish. The
  gallery's delete confirm says so when the picture is in the live publication;
  `GET publications/latest` leaves such pictures out, as phase 3 will. A caption changed after
  publishing reaches the site with the next publish. The logo: a publication names the profile's
  logo by its file id; the preview's published view shows a logo when the publication names one,
  and draws the profile's current logo (the app's only logo route), so a logo changed or removed
  after publishing shows as the current one, or as none; how phase 3 serves it is phase 3's.
- **P2-8c.33 While there is no public address.** Default: the overview says plainly, in bn and en,
  that the website has no public address yet and that what is published now is what visitors will
  see once the address is turned on. The state in words: never published; published (version n,
  on a date, by whom); offline since a date, by whom. An ADMIN sees all of it and "only the owner
  can publish or take the site offline", with no buttons. The list of publications names who and
  when, never the snapshot.
- **P2-8c.34 The full export leaves the snapshots out.** Default: the institute's export
  (`EXIT_TABLES`) writes every `website_publications` row (number, action, size, hash, who, when)
  but excludes the `snapshot` column: each is up to 4 MB, republishing adds one a time (up to 30 a
  day), and the export writes 1000 rows to one string, so a site of about 1 MB published a few
  hundred times would make every export of that institute fail; a JSON cell of megabytes is no
  use in a spreadsheet either. The published copies are the website's own text and settings,
  already exported from the draft tables (`website_settings`, `website_pages`, `website_posts`,
  `website_people`, `website_own_pages`, `website_gallery_items`). The owner, 27 Dec 2026: the
  export does not carry past published versions. Left as is: republishing after
  taking the site offline stores the same snapshot again, within the daily cap.
