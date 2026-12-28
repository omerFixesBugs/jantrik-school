-- The system actor (self-serve step 3, docs/plans/self-serve-saas.md → "Shared as built: the
-- system actor (3)", SS-3.1; Tier C). The enum value alone: a new enum value cannot be used in the
-- transaction that adds it, so the CHECK that names it and the functions that write it
-- (20261228164400_platform_system_actor) come after.
--
-- platform_actor SYSTEM: a system function acting for no admin (no admin, no ip, details.cause
-- says why), beside ADMIN and CLI.
-- AlterEnum
ALTER TYPE "platform_actor" ADD VALUE 'SYSTEM';
