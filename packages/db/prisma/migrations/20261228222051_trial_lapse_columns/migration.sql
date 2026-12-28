-- The trial lapse (self-serve step 4a, docs/plans/self-serve-saas.md → "Part 3 as built: the
-- trial lapse (4a)", SS-4a.1 to SS-4a.3; Tier C). The columns, enums, CHECKs and grants; the
-- functions that use them are 20261228222100_platform_system_lapse.
--   * tenants.origin (SS-4a.1): PLATFORM (the default: every existing row, every institute the
--     platform creates) or SELF_SERVE (step 6's sign-up). On tenants, not on the plan row: a
--     sign-up that stopped part-way has no tenant_subscriptions row and is still self-serve.
--     No login role can set it here: jantrik_app had UPDATE on tenants revoked already
--     (20261022000000), and its INSERT becomes a column grant of the eleven existing columns
--     (it creates institutes, always PLATFORM); jantrik_platform gets no UPDATE of it. Step 6's
--     platform_system_register_institute sets it, with the grant it needs, in its own migration.
--   * platform_settings.trial_days (15, from 7 to 60: SS-7) and trial_sms_daily_cap (30, from 0 to
--     100: SS-8) (SS-4a.2). Nothing reads them until step 6.
--   * tenant_exits.kind (SS-4a.3): ADMIN (the default, every existing row), TRIAL_LAPSED (the
--     system, platform_system_lapse) or UNPAID (step 5's, added now so step 5 adds no enum value).
--     requested_by may be NULL: exactly for a system exit (CHECK tenant_exits_requester).
--     jantrik_auth reads the kind for the owners' notice (auth_my_institute_exit).
-- All three tables are JANTRIK in the exit classification: nothing here is exported.

-- CreateEnum
CREATE TYPE "tenant_origin" AS ENUM ('PLATFORM', 'SELF_SERVE');

-- CreateEnum
CREATE TYPE "exit_kind" AS ENUM ('ADMIN', 'TRIAL_LAPSED', 'UNPAID');

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "trial_days" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "trial_sms_daily_cap" INTEGER NOT NULL DEFAULT 30;

-- AlterTable
ALTER TABLE "tenant_exits" ADD COLUMN     "kind" "exit_kind" NOT NULL DEFAULT 'ADMIN',
ALTER COLUMN "requested_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "origin" "tenant_origin" NOT NULL DEFAULT 'PLATFORM';

-- ─────────────────────────── Constraints ───────────────────────────
-- An admin's exit names its admin; a system exit never names one (SS-4a.3). Stricter than "NULL
-- only for a system exit", in the safe direction: a system exit cannot pass for an admin's.
ALTER TABLE "tenant_exits"
  ADD CONSTRAINT tenant_exits_requester CHECK ((kind = 'ADMIN') = (requested_by IS NOT NULL));

-- SS-7: a trial of 7 to 60 days. SS-8, SS-4a.2: at most 100 SMS a day during a trial (0: none).
ALTER TABLE "platform_settings"
  ADD CONSTRAINT platform_settings_trial_days CHECK (trial_days BETWEEN 7 AND 60),
  ADD CONSTRAINT platform_settings_trial_sms_daily_cap
    CHECK (trial_sms_daily_cap BETWEEN 0 AND 100);

-- ─────────────────────────── Grants ───────────────────────────
-- jantrik_app creates institutes (InstituteProvisioning, the seed) with the columns it had, and
-- never names origin (SS-4a.1). A later column of tenants must be added here to be insertable:
-- the provisioning tests fail until it is (fails closed).
REVOKE INSERT ON "tenants" FROM jantrik_app;
GRANT INSERT (id, slug, name, institute_type_id, status, timezone, default_locale,
              suspended_from, suspended_at, created_at, updated_at)
  ON "tenants" TO jantrik_app;

-- The owners' notice and strip say who closed the institute (SS-4a.3): the kind, never the
-- requester or the reason.
GRANT SELECT (kind) ON "tenant_exits" TO jantrik_auth;
