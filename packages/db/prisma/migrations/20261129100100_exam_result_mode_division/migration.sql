-- Madrasa pack 1a (decision MP-5): Befaq-style results. Alone in its migration: a new enum value
-- cannot be used in the transaction that adds it.

-- AlterEnum
ALTER TYPE "exam_result_mode" ADD VALUE 'DIVISION';
