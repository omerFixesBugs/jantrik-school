-- Item 8c, review round 1 of the website builder (docs/website.md, docs/database.md → "The
-- institute website"): two CHECKs of 20261224013244_website_builder made to match the shared
-- schemas exactly. The tables are new in this same change, so each is dropped and added again.

-- A page's blocks: at most 30, and at most 100 000 bytes as jsonb's text. The schema allows
-- 90 000 bytes of JSON (WEBSITE_LIMITS.pageBytes, under the API's 100 KB body: P8-x6); jsonb's
-- text adds a space after each ':' and ',' (a few thousand bytes at most for 30 blocks).
ALTER TABLE website_pages DROP CONSTRAINT website_pages_blocks;
ALTER TABLE website_pages
  ADD CONSTRAINT website_pages_blocks
    CHECK (jsonb_typeof(blocks) = 'array' AND jsonb_array_length(blocks) <= 30
      AND octet_length(blocks::text) <= 100000);

-- An e-mail: one word around an @, its "space" exactly JavaScript's \s (not [:space:], whose
-- members depend on the locale: U+0085 is one there, never in the schema's), and no control,
-- direction or zero-width character (the schema's isPlainText and ZERO_WIDTH).
ALTER TABLE website_settings DROP CONSTRAINT website_settings_contact_email;
ALTER TABLE website_settings
  ADD CONSTRAINT website_settings_contact_email
    CHECK (contact_email IS NULL OR (char_length(contact_email) <= 254
      AND contact_email ~ '^[^@ \t\n\v\f\r\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+@[^@ \t\n\v\f\r\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+\.[^@ \t\n\v\f\r\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$'
      AND contact_email !~ '[\u0001-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'));
