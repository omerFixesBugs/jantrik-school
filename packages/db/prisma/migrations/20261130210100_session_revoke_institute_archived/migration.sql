-- Institute exit X2a: an institute that becomes read-only (ARCHIVED) signs everyone but its
-- owners out of it (docs/exit.md). Alone in its migration, like every new enum value.

-- AlterEnum
ALTER TYPE "session_revoke_reason" ADD VALUE 'INSTITUTE_ARCHIVED';
