-- Madrasa pack 2a, money review round 2 of #54 (nit 3): more characters that show nothing.
--
-- * Letters that render as blank: the Hangul fillers (U+115F, U+1160, U+3164, U+FFA0) and the
--   blank Braille pattern (U+2800). They are letters (Lo, So), so "a letter" did not catch them.
-- * Format characters outside the Basic Multilingual Plane, so the database refuses every format
--   character as MD-30 says (the API's \p{Cf} already did): U+110BD, U+110CD, the Egyptian
--   hieroglyph format controls U+13430–U+1343F, the shorthand format controls U+1BCA0–U+1BCA3,
--   the musical symbol formatting U+1D173–U+1D17A, and the tag characters U+E0001 and
--   U+E0020–U+E007F.
--
-- Same signature, so every CHECK that uses it (20261129130600) refuses them from now on; existing
-- rows are not re-checked (those constraints are NOT VALID).
CREATE OR REPLACE FUNCTION donation_text_hidden(t text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog
AS $$
  SELECT t ~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u115F\u1160\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]'
$$;
