-- Madrasa pack 2a, money review round 1 of #54 (should-fix 4, MD-26): a bKash or Nagad TrxID on
-- a donation has the fees module's form (fee_payments_trx_id, fee_mobile_submissions_trx_id),
-- so the same transaction compares equal in both modules. The API checks the fees module (its
-- FeeTrxIds service, under the fees module's per-TrxID lock) before it records a donation; the
-- reverse direction (fees refusing a TrxID a live donation uses) waits for the owner (MD-26).
-- NOT VALID: checked for every new row; no real donation exists before this migration, and a
-- scratch or test database may hold rows written before it (a hyphenated TrxID).
ALTER TABLE donations
  ADD CONSTRAINT donations_trx_id CHECK (
    method NOT IN ('BKASH', 'NAGAD') OR (reference IS NOT NULL AND reference ~ '^[A-Z0-9]{6,20}$'))
  NOT VALID;
