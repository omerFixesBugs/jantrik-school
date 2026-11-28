-- Madrasa pack 1a (decisions MP-6 and MP-8): band names as data (a Befaq division shows মুমতায /
-- Mumtaz / ممتاز; GPA bands keep none and show their letter), and the mode a new graded exam gets
-- from its scheme (DIVISION for a Qawmi madrasa). Existing rows stay NULL: nothing changes for
-- them, and there is no backfill.

-- AlterTable
ALTER TABLE "grade_band_templates" ADD COLUMN     "name_ar" TEXT,
ADD COLUMN     "name_bn" TEXT,
ADD COLUMN     "name_en" TEXT;

-- AlterTable
ALTER TABLE "grade_bands" ADD COLUMN     "name_ar" TEXT,
ADD COLUMN     "name_bn" TEXT,
ADD COLUMN     "name_en" TEXT;

-- AlterTable
ALTER TABLE "grading_scheme_templates" ADD COLUMN     "default_result_mode" "exam_result_mode";

-- AlterTable
ALTER TABLE "grading_schemes" ADD COLUMN     "default_result_mode" "exam_result_mode";

-- ───── Hand-written ─────
-- Names: NULL or 1–40 characters without controls or bidi formatting; an Arabic name holds an
-- Arabic letter. A default mode is GPA or DIVISION (MARKS has no grades to default to).
ALTER TABLE grade_band_templates ADD CONSTRAINT grade_band_templates_names CHECK (
  (name_bn IS NULL OR (char_length(name_bn) BETWEEN 1 AND 40
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
  AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 40
    AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
  AND (name_ar IS NULL OR (char_length(name_ar) BETWEEN 1 AND 40
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
);
ALTER TABLE grade_bands ADD CONSTRAINT grade_bands_names CHECK (
  (name_bn IS NULL OR (char_length(name_bn) BETWEEN 1 AND 40
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
  AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 40
    AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
  AND (name_ar IS NULL OR (char_length(name_ar) BETWEEN 1 AND 40
    AND name_ar ~ '[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]'))
);
ALTER TABLE grading_scheme_templates ADD CONSTRAINT grading_scheme_templates_default_result_mode
  CHECK (default_result_mode IS NULL OR default_result_mode IN ('GPA', 'DIVISION'));
ALTER TABLE grading_schemes ADD CONSTRAINT grading_schemes_default_result_mode
  CHECK (default_result_mode IS NULL OR default_result_mode IN ('GPA', 'DIVISION'));
