-- Madrasa pack 1a (docs/plans/sprint-2-madrasa-phase-1.md, decision MP-11): an optional Arabic
-- name for class levels (a Qawmi jamaat: الميزان) and subjects (a kitab: ميزان الصرف), in the
-- templates and in each institute's copies. Display only: never an identifier, never searched.

-- AlterTable
ALTER TABLE "class_levels" ADD COLUMN     "name_ar" TEXT;

-- AlterTable
ALTER TABLE "subjects" ADD COLUMN     "name_ar" TEXT;

-- AlterTable
ALTER TABLE "template_class_levels" ADD COLUMN     "name_ar" TEXT;

-- AlterTable
ALTER TABLE "template_subjects" ADD COLUMN     "name_ar" TEXT;

-- ───── Hand-written: what an Arabic name may hold ─────
-- NULL, or 1–120 characters with at least one Arabic letter (the letters of the Arabic blocks, not
-- digits, punctuation, tatweel or the Arabic letter mark), and none of the controls (Cc), format
-- characters (Cf: bidi marks and controls, zero-width spaces and joiners, the byte order mark),
-- or line and paragraph separators (Zl, Zp), which only hide or reorder text. The letter ranges
-- match ARABIC_LETTER in packages/shared/src/setup.ts; the API also refuses Cf outside the BMP.
-- Grants are unchanged: the tables' grants cover the new column; jantrik_admission's column
-- grants on class_levels do not include it, so the public admission form never reads it.
ALTER TABLE class_levels ADD CONSTRAINT class_levels_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);
ALTER TABLE subjects ADD CONSTRAINT subjects_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);
ALTER TABLE template_class_levels ADD CONSTRAINT template_class_levels_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);
ALTER TABLE template_subjects ADD CONSTRAINT template_subjects_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  )
);
