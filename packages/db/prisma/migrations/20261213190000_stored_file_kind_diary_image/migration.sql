-- Diary item 11, DI-1 (docs/plans/diary-item-11.md, HW-8): a photo on a diary entry is a stored
-- file of its own kind. Alone: a new enum value cannot be used in the transaction that adds it
-- (the next migration re-makes the kind CHECKs on stored_files and keys diary_entry_images to it).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "stored_file_kind" ADD VALUE IF NOT EXISTS 'DIARY_IMAGE';
