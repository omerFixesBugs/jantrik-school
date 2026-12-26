-- Item 8c, the website builder, phase 2a (docs/plans/website-builder.md): the people page is a
-- fixed page like the other six. Alone: a new enum value cannot be used in the transaction that
-- adds it (20261226214903_website_people_and_own_pages follows; the page's row is made on the
-- first read, by INSERT, never a backfill).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "website_page_kind" ADD VALUE IF NOT EXISTS 'PEOPLE';
