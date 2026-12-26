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

## Phase 2 (Tier B, later): more content and publishing

`website_people` (teachers, staff, committee: name, designation, photo, order, "add from staff");
own pages (`/p/<page>`, up to 10, kind OWN with a path; DELETE for them only); publish, take
offline and `website_publications` (append-only snapshots, the OWNER only, P2-8c.2, P2-8c.9); the
opt-in "students by class and gender" block (counts made at publish, P2-8c.3).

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
- **P2-8c.17 Copy from a notice.** Default (changed in review): only a notice that is already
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
