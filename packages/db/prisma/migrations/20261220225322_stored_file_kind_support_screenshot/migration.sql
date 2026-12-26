-- Phase 2 item 7b, support tickets (Tier C: the owner merges). The owner's decision of 20 Dec 2026
-- (docs/plans/phase2.md → The owner's decisions of 20 Dec 2026 → 7b): up to 3 screenshots a
-- ticket, images only, 5 MB each, in private storage. A screenshot is a stored file of its own
-- kind. Alone: a new enum value cannot be used in the transaction that adds it (the next migration
-- re-makes the kind CHECKs on stored_files and keys support_ticket_screenshots to it).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "stored_file_kind" ADD VALUE IF NOT EXISTS 'SUPPORT_SCREENSHOT';
