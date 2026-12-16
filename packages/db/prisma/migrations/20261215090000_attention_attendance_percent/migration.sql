-- Students needing attention (workload item d): the institute's low-attendance threshold, set on
-- the attendance settings page. A plain column on an existing tenant table: its RLS policy and
-- grants are unchanged, and the exit export already covers attendance_settings.
ALTER TABLE "attendance_settings" ADD COLUMN "attention_attendance_percent" SMALLINT NOT NULL DEFAULT 75;

ALTER TABLE attendance_settings
  ADD CONSTRAINT attendance_settings_attention_percent_range
  CHECK (attention_attendance_percent BETWEEN 1 AND 100);
