-- Phase 2 item 10a, Hikvision terminals (Tier C: the owner merges; docs/plans/phase2.md → Item 10).
-- A Hikvision terminal is a device of brand HIKVISION. Alone: a new enum value cannot be used in
-- the transaction that adds it (the next migration's CHECKs name it).
-- IF NOT EXISTS: a database that once had it (a test database a branch migrated) applies cleanly.
ALTER TYPE "device_brand" ADD VALUE IF NOT EXISTS 'HIKVISION';
