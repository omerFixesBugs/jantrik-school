-- CreateEnum
CREATE TYPE "kiosk_card_format" AS ENUM ('DECIMAL', 'HEX');

-- CreateEnum
CREATE TYPE "card_end_reason" AS ENUM ('LOST', 'REPLACED', 'RETURNED', 'MISTAKE', 'OTHER');

-- AlterTable
ALTER TABLE "attendance_settings" ADD COLUMN     "kiosk_card_format" "kiosk_card_format" NOT NULL DEFAULT 'DECIMAL',
ADD COLUMN     "kiosk_out_from" TIME(0) NOT NULL DEFAULT '12:00:00'::time without time zone,
ADD COLUMN     "kiosk_repeat_minutes" SMALLINT NOT NULL DEFAULT 5;

-- CreateTable
CREATE TABLE "person_cards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "student_id" UUID,
    "staff_user_id" UUID,
    "card_no" TEXT NOT NULL,
    "note" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(3),
    "ended_by_id" UUID,
    "end_reason" "card_end_reason",

    CONSTRAINT "person_cards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "person_cards_tenant_id_student_id_idx" ON "person_cards"("tenant_id", "student_id");

-- CreateIndex
CREATE INDEX "person_cards_tenant_id_staff_user_id_idx" ON "person_cards"("tenant_id", "staff_user_id");

-- CreateIndex
CREATE INDEX "person_cards_tenant_id_created_at_idx" ON "person_cards"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "person_cards_created_by_id_idx" ON "person_cards"("created_by_id");

-- CreateIndex
CREATE INDEX "person_cards_ended_by_id_idx" ON "person_cards"("ended_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "person_cards_tenant_id_id_key" ON "person_cards"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "person_cards_active_no" ON "person_cards"("tenant_id", "card_no") WHERE (ended_at IS NULL);

-- AddForeignKey
ALTER TABLE "person_cards" ADD CONSTRAINT "person_cards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "person_cards" ADD CONSTRAINT "person_cards_tenant_id_student_id_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "person_cards" ADD CONSTRAINT "person_cards_tenant_id_staff_user_id_fkey" FOREIGN KEY ("tenant_id", "staff_user_id") REFERENCES "staff_profiles"("tenant_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "person_cards" ADD CONSTRAINT "person_cards_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "person_cards" ADD CONSTRAINT "person_cards_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ───────────────────────────── attendance_settings ─────────────────────────────
-- The card kiosk's settings (phase 2 item 9, P2-9.3, P2-9.7, P2-9.8): plain columns on an existing
-- tenant table, as 20261215090000_attention_attendance_percent added one. Its RLS policy and its
-- grants are unchanged (jantrik_app's grant is on the whole table; the receiver's column SELECT
-- does not name these), and the exit export already covers attendance_settings.
ALTER TABLE attendance_settings
  ADD CONSTRAINT attendance_settings_kiosk_repeat_range
  CHECK (kiosk_repeat_minutes BETWEEN 1 AND 60);

-- ───────────────────────────── person_cards: Row-Level Security ─────────────────────────────
-- Forced RLS with the wrapped tenant_isolation policy, like every tenant table.
ALTER TABLE person_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE person_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON person_cards
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

-- ───────────────────────────── person_cards: grants ─────────────────────────────
-- A card is history: who held which number from when never changes, and the row is never deleted
-- (who held a card on a day stays answerable). Only the ending columns are written later (P2-9.2).
GRANT SELECT, INSERT ON person_cards TO jantrik_app;
GRANT UPDATE (ended_at, ended_by_id, end_reason, updated_at) ON person_cards TO jantrik_app;

-- ───────────────────────────── person_cards: CHECKs ─────────────────────────────
-- The number as normalizeCardNo leaves it (P2-9.3); exactly one holder; the note one plain line
-- (the API's zod schema says the same); ended: all three or none.
ALTER TABLE person_cards
  ADD CONSTRAINT person_cards_one_holder CHECK (num_nonnulls(student_id, staff_user_id) = 1),
  ADD CONSTRAINT person_cards_card_no CHECK (card_no ~ '^[1-9][0-9]{2,19}$'),
  ADD CONSTRAINT person_cards_note
    CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note)
      AND note ~ '\S'
      AND note !~ '[\u0001-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]')),
  ADD CONSTRAINT person_cards_ended
    CHECK ((ended_at IS NULL) = (ended_by_id IS NULL)
      AND (ended_at IS NULL) = (end_reason IS NULL));
