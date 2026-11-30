-- Madrasa pack 2a, money review round 1 of #54 (nit 6): no invisible name. A beneficiary named
-- U+200B (zero-width space) passed as "named". Every format character is refused now (as 1a's
-- Arabic-name rule), except Bangla's zero-width non-joiner and joiner (U+200C, U+200D), and a
-- name (of a fund, donor or beneficiary, or a purpose) needs a visible character: what is left
-- after removing spaces and punctuation must not be empty. The API refuses the same (shared
-- donations.ts: hasUnsafeText, hasLetterOrDigit).
--
-- The constraints are replaced NOT VALID: checked for every new or changed row; a scratch or test
-- database may hold older rows, and no real donation exists before this migration.

-- Controls, separators and format characters (Cf in the Basic Multilingual Plane) but U+200C and
-- U+200D. IMMUTABLE: used by CHECK constraints.
CREATE FUNCTION donation_text_hidden(t text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
AS $$
  SELECT t ~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
$$;

-- A name: 1..max characters, nothing hidden, and something left besides spaces and punctuation.
CREATE FUNCTION donation_name_ok(t text, max_length integer) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
AS $$
  SELECT char_length(t) BETWEEN 1 AND max_length
     AND NOT public.donation_text_hidden(t)
     AND regexp_replace(t, '[[:space:][:punct:]]', '', 'g') <> ''
$$;

-- A free text (reason, note, address): min..max characters (after trimming for reasons), nothing
-- hidden.
CREATE FUNCTION donation_text_ok(t text, min_length integer, max_length integer) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
AS $$
  SELECT char_length(btrim(t)) BETWEEN min_length AND max_length
     AND NOT public.donation_text_hidden(t)
$$;

REVOKE ALL ON FUNCTION donation_text_hidden(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION donation_name_ok(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION donation_text_ok(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION donation_text_hidden(text) TO jantrik_app;
GRANT EXECUTE ON FUNCTION donation_name_ok(text, integer) TO jantrik_app;
GRANT EXECUTE ON FUNCTION donation_text_ok(text, integer, integer) TO jantrik_app;

ALTER TABLE donation_funds
  DROP CONSTRAINT IF EXISTS donation_funds_names,
  ADD CONSTRAINT donation_funds_names CHECK (
    donation_name_ok(name_bn, 80) AND (name_en IS NULL OR donation_name_ok(name_en, 80))) NOT VALID;

ALTER TABLE donors
  DROP CONSTRAINT IF EXISTS donors_name,
  ADD CONSTRAINT donors_name CHECK (donation_name_ok(name, 120)) NOT VALID,
  DROP CONSTRAINT IF EXISTS donors_address,
  ADD CONSTRAINT donors_address CHECK (address IS NULL OR donation_text_ok(address, 1, 200)) NOT VALID,
  DROP CONSTRAINT IF EXISTS donors_note,
  ADD CONSTRAINT donors_note CHECK (note IS NULL OR donation_text_ok(note, 1, 300)) NOT VALID;

ALTER TABLE donations
  DROP CONSTRAINT IF EXISTS donations_note,
  ADD CONSTRAINT donations_note CHECK (note IS NULL OR donation_text_ok(note, 1, 300)) NOT VALID,
  DROP CONSTRAINT IF EXISTS donations_void,
  ADD CONSTRAINT donations_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND donation_text_ok(void_reason, 3, 500))) NOT VALID;

ALTER TABLE fund_disbursements
  DROP CONSTRAINT IF EXISTS fund_disbursements_purpose,
  ADD CONSTRAINT fund_disbursements_purpose CHECK (donation_name_ok(purpose, 200)) NOT VALID,
  DROP CONSTRAINT IF EXISTS fund_disbursements_beneficiary_name,
  ADD CONSTRAINT fund_disbursements_beneficiary_name CHECK (
    beneficiary_name IS NULL OR donation_name_ok(beneficiary_name, 120)) NOT VALID,
  DROP CONSTRAINT IF EXISTS fund_disbursements_note,
  ADD CONSTRAINT fund_disbursements_note CHECK (
    note IS NULL OR donation_text_ok(note, 1, 300)) NOT VALID,
  DROP CONSTRAINT IF EXISTS fund_disbursements_void,
  ADD CONSTRAINT fund_disbursements_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND donation_text_ok(void_reason, 3, 500))) NOT VALID;

ALTER TABLE fund_transfers
  DROP CONSTRAINT IF EXISTS fund_transfers_reason,
  ADD CONSTRAINT fund_transfers_reason CHECK (donation_text_ok(reason, 3, 500)) NOT VALID,
  DROP CONSTRAINT IF EXISTS fund_transfers_void,
  ADD CONSTRAINT fund_transfers_void CHECK (
    (status = 'ACTIVE' AND voided_at IS NULL AND voided_by_id IS NULL AND void_reason IS NULL)
    OR (status = 'VOID' AND voided_at IS NOT NULL AND voided_by_id IS NOT NULL
        AND void_reason IS NOT NULL AND donation_text_ok(void_reason, 3, 500))) NOT VALID;
