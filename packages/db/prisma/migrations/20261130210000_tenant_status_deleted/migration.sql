-- Institute exit X2 (docs/exit.md → The exit lifecycle): the tombstone status after the purge
-- (X2b). Alone in its migration: a new enum value cannot be used in the transaction that adds it.
-- Nothing sets it yet.

-- AlterEnum
ALTER TYPE "tenant_status" ADD VALUE 'DELETED';
