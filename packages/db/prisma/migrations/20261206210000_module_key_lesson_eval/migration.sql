-- Build program item 2 (docs/lesson-evaluation.md): the daily lesson evaluation module's key,
-- alone (a new enum value cannot be used in the transaction that adds it). No backfill: an
-- institute without a LESSON_EVAL row has the module off. provisionTenant() writes a row for every
-- key, so a new institute gets it when chosen. Free (the billing SQL prices only CORE, ATTENDANCE,
-- FEES and EXAMS). The platform's switch (platform_set_module, a definer function) is not changed
-- here: that is a Tier C follow-up (decision DL-1), so the platform refuses LESSON_EVAL until then.
ALTER TYPE "module_key" ADD VALUE 'LESSON_EVAL';
