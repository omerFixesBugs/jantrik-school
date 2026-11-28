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
-- NULL, or 1–120 characters with at least one Arabic letter, and none of the C0/C1 controls, DEL
-- or the bidi embeddings, overrides and isolates (U+202A–202E, U+2066–2069), which only hide
-- text. Grants are unchanged: the tables' grants cover the new column; jantrik_admission's column
-- grants on class_levels do not include it, so the public admission form never reads it.
ALTER TABLE class_levels ADD CONSTRAINT class_levels_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
  )
);
ALTER TABLE subjects ADD CONSTRAINT subjects_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
  )
);
ALTER TABLE template_class_levels ADD CONSTRAINT template_class_levels_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
  )
);
ALTER TABLE template_subjects ADD CONSTRAINT template_subjects_name_ar CHECK (
  name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 120
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'
  )
);
