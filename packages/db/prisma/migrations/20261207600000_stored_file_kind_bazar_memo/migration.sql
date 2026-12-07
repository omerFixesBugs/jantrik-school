-- Build program item 8 (docs/plans/bazar-ledger.md, BZ-10): a photo of a shop's memo is a stored
-- file of its own kind. Alone: a new enum value cannot be used in the transaction that adds it
-- (the next migration re-makes the kind CHECKs on stored_files and keys bazar_entry_photos to it).
ALTER TYPE "stored_file_kind" ADD VALUE 'BAZAR_MEMO';
