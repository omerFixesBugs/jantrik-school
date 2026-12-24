-- Item 8c, the website builder (docs/plans/website-builder.md, P2-8c.12): a picture on the
-- institute's website is a stored file of its own kind. Alone: a new enum value cannot be used in
-- the transaction that adds it (the next migration re-makes the kind CHECKs on stored_files and
-- keys website_gallery_items to it).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "stored_file_kind" ADD VALUE IF NOT EXISTS 'WEBSITE_IMAGE';
