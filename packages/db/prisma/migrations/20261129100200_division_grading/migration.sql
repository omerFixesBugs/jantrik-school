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
-- Names: NULL or 1–40 characters. Bangla and English names refuse controls, the bidi marks and
-- controls, the separators and the byte order mark (Bangla keeps its zero-width joiners); an
-- Arabic name follows the class and subject rule (an Arabic letter; no Cc, Cf, Zl or Zp). A default
-- mode is GPA or DIVISION (MARKS has no grades to default to).
ALTER TABLE grade_band_templates ADD CONSTRAINT grade_band_templates_names CHECK (
  (name_bn IS NULL OR (char_length(name_bn) BETWEEN 1 AND 40
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'))
  AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 40
    AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'))
  AND (name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 40
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  ))
);
ALTER TABLE grade_bands ADD CONSTRAINT grade_bands_names CHECK (
  (name_bn IS NULL OR (char_length(name_bn) BETWEEN 1 AND 40
    AND name_bn !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'))
  AND (name_en IS NULL OR (char_length(name_en) BETWEEN 1 AND 40
    AND name_en !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2028\u2029\u2066-\u2069\uFEFF]'))
  AND (name_ar IS NULL OR (
    char_length(name_ar) BETWEEN 1 AND 40
    AND name_ar ~ '[\u0620-\u063F\u0641-\u064A\u066E\u066F\u0671-\u06D3\u06D5\u06EE\u06EF\u06FA-\u06FC\u06FF\u0750-\u077F\u08A0-\u08C8\uFB50-\uFBB1\uFBD3-\uFD3D\uFD50-\uFD8F\uFD92-\uFDC7\uFDF0-\uFDFB\uFE70-\uFE74\uFE76-\uFEFC]'
    AND name_ar !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2028\u2029\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]'
  ))
);
ALTER TABLE grading_scheme_templates ADD CONSTRAINT grading_scheme_templates_default_result_mode
  CHECK (default_result_mode IS NULL OR default_result_mode IN ('GPA', 'DIVISION'));
ALTER TABLE grading_schemes ADD CONSTRAINT grading_schemes_default_result_mode
  CHECK (default_result_mode IS NULL OR default_result_mode IN ('GPA', 'DIVISION'));
