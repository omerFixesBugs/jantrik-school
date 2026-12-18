-- Phase 2 item 2a (docs/plans/phase2.md → Item 2, P2-2.3): a question's picture is a stored file of
-- its own kind. Alone: a new enum value cannot be used in the transaction that adds it (the next
-- migration re-makes the kind CHECKs on stored_files and keys questions to it).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "stored_file_kind" ADD VALUE IF NOT EXISTS 'QUESTION_IMAGE';
