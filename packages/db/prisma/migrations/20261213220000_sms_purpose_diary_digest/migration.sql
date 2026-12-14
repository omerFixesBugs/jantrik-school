-- Diary item 11, DI-3b (docs/plans/diary-item-11.md): the evening SMS's purpose, alone (a new
-- enum value cannot be used in the transaction that adds it).
ALTER TYPE "sms_purpose" ADD VALUE IF NOT EXISTS 'DIARY_DIGEST';
