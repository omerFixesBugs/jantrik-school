-- Trial reminders and switching modules in the trial (self-serve step 4b,
-- docs/plans/self-serve-saas.md → "Part 3 as built: reminders and switching modules (4b)",
-- SS-4b.1 to SS-4b.11; Tier C). The enum value TRIAL_REMINDER is
-- 20261229011955_trial_reminder_sms_purpose, applied first.
--   * platform_trial_reminders (SS-4b.3): one claim row per institute, trial end and days left,
--     written before a reminder's SMS go, so a second run, a retry or a second instance sends
--     nothing. A platform table, Jantrik's own record (institute_id, like tenant_exits; no RLS;
--     grants only: jantrik_platform SELECT and INSERT; nobody updates or deletes a row). No
--     foreign key: its check would lock each institute's row (FOR KEY SHARE) while the claims are
--     made; the function inserts only institutes it has just read, and an institute's row is never
--     deleted (the purge keeps a tombstone). Exit class JANTRIK.
--   * platform_system_trial_reminders() (SS-4b.1, SS-4b.3): new. No parameters and no session;
--     claims the day's reminders and returns those it claimed, with the owners' phones. A definer
--     owned by jantrik_platform, EXECUTE for jantrik_platform_app only, granted before OWNER TO,
--     pinned; READ COMMITTED only; in SYSTEM_PLATFORM (schema-safety.test.ts).
--   * trial_set_module(p_module, p_enabled) (SS-4b.6): new. The owner of a self-serve institute
--     in its trial switches one module on or off, in the institute's signed context. A definer
--     owned by jantrik_auth, EXECUTE for jantrik_app only, granted before OWNER TO, pinned, scoped
--     by the context (no tenant or uuid parameter); READ COMMITTED only. jantrik_auth gets only
--     what it needs, held by a restrictive policy as the archive's are
--     (20261130210300_exit_read_only). jantrik_app still has no UPDATE on tenant_modules.
--   * trial_module_platform_audit(p_module, p_enabled) (SS-4b.6): new. The platform's audit row
--     of that switch, written as jantrik_platform: jantrik_auth has no right on
--     platform_audit_logs. The one jantrik_platform function jantrik_auth may run (EXECUTE for
--     jantrik_auth only), and trial_set_module is its only caller (schema-safety.test.ts). It
--     audits only a module switched to that state in the same transaction.

-- ─────────────────────────── The claims (SS-4b.3) ───────────────────────────
-- CreateTable
CREATE TABLE "platform_trial_reminders" (
    "id" UUID NOT NULL,
    "institute_id" UUID NOT NULL,
    "trial_ends_on" DATE NOT NULL,
    "days_left" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_trial_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_trial_reminders_once" ON "platform_trial_reminders"("institute_id", "trial_ends_on", "days_left");

-- A trial lasts at most 60 days (SS-7); the reminders go at 7, 3, 1 and 0 days left (SS-4b.1).
ALTER TABLE "platform_trial_reminders"
  ADD CONSTRAINT platform_trial_reminders_days_left CHECK (days_left BETWEEN 0 AND 60);

REVOKE ALL ON "platform_trial_reminders" FROM PUBLIC;
GRANT SELECT, INSERT ON "platform_trial_reminders" TO jantrik_platform;

-- ─────────────────────────── The reminders' claim (SS-4b.1, SS-4b.3) ───────────────────────────
-- Takes nothing from the caller. Due today: a self-serve institute in TRIAL with no open exit
-- whose trial_ends_on is 7, 3, 1 or 0 days after its own today (its time zone, as the lapse counts
-- it). Each due institute's claim (institute, trial_ends_on, days left) is inserted with
-- ON CONFLICT DO NOTHING, and only the claims inserted now are returned: a second run, a retry or
-- a stalled job's re-run the same day returns none, and a moved trial_ends_on is a new key (its
-- reminders go). A second instance's insert waits for the first's uncommitted claim and then does
-- nothing; that holds at READ COMMITTED (at a stricter level it would raise instead), so the
-- function refuses any other level. The claims are inserted in one fixed order (the institute's
-- creation, then its id), so two runs at once wait for each other, never deadlock. It locks no
-- institute (a plain read, and no foreign key): nothing to deadlock with the lapse, the billing run
-- or a plan save; a plan saved meanwhile can at worst remind of the old date once. No audit row:
-- the claims are the record; the job logs the counts.
-- The phones: every ACTIVE OWNER's, as their staff profile holds it (the number the platform's
-- institute page shows), a Bangladeshi mobile only (platform_sms_logs' CHECK); an owner without
-- one gets none. The name and the language (bn or en) are the institute's.
-- Returns {"reminders": [{"tenantId", "name", "locale", "trialEndsOn", "daysLeft", "phones"}]}.
CREATE FUNCTION platform_system_trial_reminders() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
BEGIN
  -- READ COMMITTED only, as the system functions that lock (SS-3.2): the claim relies on it.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: trial reminders are claimed under READ COMMITTED only';
  END IF;
  WITH due AS (
    SELECT t.id, t.name, t.default_locale::text AS locale, t.created_at, s.trial_ends_on,
           (s.trial_ends_on - (now() AT TIME ZONE t.timezone)::date) AS days_left
    FROM public.tenants t
    JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE t.origin = 'SELF_SERVE' AND t.status = 'TRIAL'
      AND (s.trial_ends_on - (now() AT TIME ZONE t.timezone)::date) IN (7, 3, 1, 0)
      AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)
  ), claimed AS (
    INSERT INTO public.platform_trial_reminders (id, institute_id, trial_ends_on, days_left)
    SELECT gen_random_uuid(), d.id, d.trial_ends_on, d.days_left
    FROM due d
    ORDER BY d.created_at, d.id
    ON CONFLICT (institute_id, trial_ends_on, days_left) DO NOTHING
    RETURNING institute_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'tenantId', d.id, 'name', d.name, 'locale', d.locale,
           'trialEndsOn', d.trial_ends_on, 'daysLeft', d.days_left,
           'phones', (SELECT coalesce(jsonb_agg(DISTINCT sp.phone ORDER BY sp.phone), '[]'::jsonb)
                      FROM public.memberships m
                      JOIN public.staff_profiles sp
                        ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
                      WHERE m.tenant_id = d.id AND m.role = 'OWNER' AND m.status = 'ACTIVE'
                        AND sp.phone ~ '^\+8801[3-9][0-9]{8}$'))
         ORDER BY d.created_at, d.id), '[]'::jsonb)
  INTO v
  FROM claimed c
  JOIN due d ON d.id = c.institute_id;
  RETURN jsonb_build_object('reminders', v);
END $$;

REVOKE ALL ON FUNCTION platform_system_trial_reminders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_trial_reminders() TO jantrik_platform_app;
ALTER FUNCTION platform_system_trial_reminders() OWNER TO jantrik_platform;

-- ─────────────────────────── Switching modules in the trial (SS-4b.6) ───────────────────────────
-- jantrik_auth (owner of the auth definer functions; it already moves an institute to read-only in
-- its own signed context) gets just what trial_set_module needs. tenant_isolation is permissive
-- for every role, so each grant reaches the signed institute's rows only.
-- Its module rows: read, and switched (never CORE, and only while the institute is a self-serve
-- TRIAL with no open exit whose trial has not ended by its own today): a restrictive policy, so no
-- other policy can widen it, as the archive's. The open exit as the lapse and the reminders test
-- it (not cancelled), through the columns jantrik_auth already reads for the owners' notice.
GRANT SELECT (tenant_id, module_key, enabled) ON tenant_modules TO jantrik_auth;
GRANT UPDATE (enabled, enabled_at, updated_at) ON tenant_modules TO jantrik_auth;
CREATE POLICY auth_trial_modules_only ON tenant_modules AS RESTRICTIVE FOR UPDATE TO jantrik_auth
  USING (module_key <> 'CORE'
         AND EXISTS (SELECT 1
                     FROM public.tenants t
                     JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
                     WHERE t.id = tenant_modules.tenant_id
                       AND t.origin = 'SELF_SERVE' AND t.status = 'TRIAL'
                       AND s.trial_ends_on >= (now() AT TIME ZONE t.timezone)::date
                       AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                                       WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)))
  WITH CHECK (module_key <> 'CORE');
-- The trial's end (the policy above and the function read it).
GRANT SELECT (tenant_id, trial_ends_on) ON tenant_subscriptions TO jantrik_auth;
-- The institute's audit log, through tenant_isolation. Nothing on platform_audit_logs (no RLS):
-- a column grant there would let any jantrik_auth function write any row (actor ADMIN or CLI
-- included) for any institute. The platform's row goes through trial_module_platform_audit below.
GRANT INSERT (id, tenant_id, actor_user_id, entity, entity_id, action, old_values, new_values)
  ON audit_logs TO jantrik_auth;

-- The platform's audit row of an owner's switch in the trial (SS-4b.6): the one jantrik_platform
-- function jantrik_auth may run, so the platform's log is written by its own role and the row is
-- this function's, not its caller's: actor SYSTEM (no admin, no ip), cause TRIAL_MODULES, the
-- action from p_enabled, and the institute and the person from the signed context only, as
-- (SELECT app_current_tenant_id()) and (SELECT app_current_user_id()) verify it (jantrik_platform
-- may run app_verified_context: a forged or stale app.context raises). Refuses
-- TRIAL_AUDIT_NO_CONTEXT (no institute or no person), TRIAL_BAD_MODULE (NULL, or CORE),
-- TRIAL_AUDIT_NOT_SELF_SERVE (the institute did not sign itself up) and TRIAL_AUDIT_NOT_SWITCHED:
-- it trusts no caller that a switch happened (review of #214, round 2, N2), so the institute's row
-- of the module must be in that state and written in this transaction (updated_at is now(), to
-- the column's milliseconds as the write rounded it). trial_set_module calls it after its UPDATE,
-- so that holds there; jantrik_platform already reads every column of tenant_modules. The owner
-- and the trial are its caller's to check. Its name does not start with platform_, as
-- generate_invoices': it needs no platform session, and it stays on the context-scoped definers'
-- checks (schema-safety.test.ts).
-- A definer owned by jantrik_platform, EXECUTE for jantrik_auth only (no login runs it), granted
-- before OWNER TO, pinned; trial_set_module is its only caller (pinned in schema-safety.test.ts).
CREATE FUNCTION trial_module_platform_audit(p_module public.module_key, p_enabled boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'TRIAL_AUDIT_NO_CONTEXT: a trial switch is audited in an owner''s signed context only';
  END IF;
  IF p_module IS NULL OR p_enabled IS NULL OR p_module = 'CORE' THEN
    RAISE EXCEPTION 'TRIAL_BAD_MODULE';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants t
                 WHERE t.id = v_tenant AND t.origin = 'SELF_SERVE') THEN
    RAISE EXCEPTION 'TRIAL_AUDIT_NOT_SELF_SERVE: only a self-serve institute''s switch is audited here';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenant_modules m
                 WHERE m.tenant_id = v_tenant AND m.module_key = p_module
                   AND m.enabled = p_enabled AND m.updated_at = now()::timestamptz(3)) THEN
    RAISE EXCEPTION 'TRIAL_AUDIT_NOT_SWITCHED: only a module switched to that state in this transaction is audited here';
  END IF;
  INSERT INTO public.platform_audit_logs (id, actor, action, target_tenant_id, entity, entity_id,
                                          details)
  VALUES (gen_random_uuid(), 'SYSTEM',
          CASE WHEN p_enabled THEN 'INSTITUTE_MODULE_ON' ELSE 'INSTITUTE_MODULE_OFF' END,
          v_tenant, 'tenant_module', p_module::text,
          jsonb_build_object('module', p_module, 'cause', 'TRIAL_MODULES', 'userId', v_user));
END $$;

REVOKE ALL ON FUNCTION trial_module_platform_audit(public.module_key, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trial_module_platform_audit(public.module_key, boolean) TO jantrik_auth;
ALTER FUNCTION trial_module_platform_audit(public.module_key, boolean) OWNER TO jantrik_platform;

-- The owner of a self-serve institute in its trial switches one module on or off (SS-18,
-- SS-4b.6): one module per call, so two owners, or an owner and a platform admin's
-- platform_set_module, never undo each other's switch of another module. Takes the institute and
-- the person from the signed context only, never a parameter. Refuses (before writing anything):
--   * TRIAL_READ_COMMITTED: a transaction not READ COMMITTED (it locks, then reads);
--   * TRIAL_NOT_OWNER: no person in the context (a job's, a kiosk's, none), or one who is not an
--     ACTIVE OWNER of the institute;
--   * TRIAL_BAD_MODULE: a NULL module or state, CORE (always on), or a key not in module_key;
--   * TRIAL_CLOSED: the institute is not self-serve, not in TRIAL (read-only included), has no
--     trial end, its trial ended before its own today, or it has an open exit (an admin's exit in
--     its notice period leaves it in TRIAL; the lapse and the reminders skip it too);
--   * TRIAL_MODULE_MISSING: the module has no row (provisioning writes every row, and a new
--     module_key's migration writes them for every institute, so this is a fault).
-- Lock, then read (step 3's lesson): the institute's row FOR NO KEY UPDATE first, as
-- platform_set_module, platform_record_exit, a plan save and the lapse take it, then its status,
-- trial end and open exit in a separate statement, so a lapse, exit, plan save or switch committed
-- meanwhile counts; then the module's row FOR UPDATE. Only a real switch writes: a call that
-- matches the row writes nothing (changed false). A real switch sets the row's updated_at
-- (module_trial_requests.module_off_since relies on that, P2-1.7). A module on without the module
-- it needs is allowed, as on the platform: not billed, and /plan warns (SS-2b.10, SS-4b.7).
-- Audited on both sides, as platform_set_module: the institute's audit_logs (tenant_module,
-- UPDATE, the owner as actor, via 'trial') and the platform's, through
-- trial_module_platform_audit (INSTITUTE_MODULE_ON or _OFF; actor SYSTEM with cause TRIAL_MODULES
-- and the owner's user id: no admin took it), called after the UPDATE, as the helper requires
-- (review of #214, round 2, N2). Returns {"module", "enabled", "changed"}: the
-- module, its state now, and whether this call switched it. The API drops the institute's modules
-- cache after a commit that changed it.
CREATE FUNCTION trial_set_module(p_module text, p_enabled boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_tenant uuid := (SELECT public.app_current_tenant_id());
  v_user uuid := (SELECT public.app_current_user_id());
  v_key public.module_key;
  v_was boolean;
  c record;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'TRIAL_READ_COMMITTED: modules are switched under READ COMMITTED only';
  END IF;
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'TRIAL_NOT_OWNER';
  END IF;
  IF p_module IS NULL OR p_enabled IS NULL OR p_module = 'CORE'
     OR NOT (p_module = ANY (enum_range(NULL::public.module_key)::text[])) THEN
    RAISE EXCEPTION 'TRIAL_BAD_MODULE';
  END IF;
  v_key := p_module::public.module_key;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m
                 WHERE m.tenant_id = v_tenant AND m.user_id = v_user
                   AND m.role = 'OWNER' AND m.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'TRIAL_NOT_OWNER';
  END IF;
  PERFORM 1 FROM public.tenants t WHERE t.id = v_tenant FOR NO KEY UPDATE;
  SELECT t.origin, t.status, t.timezone, s.trial_ends_on,
         EXISTS (SELECT 1 FROM public.tenant_exits e
                 WHERE e.institute_id = t.id AND e.cancelled_at IS NULL) AS open_exit
  INTO c
  FROM public.tenants t
  LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
  WHERE t.id = v_tenant;
  IF NOT FOUND OR c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.status IS DISTINCT FROM 'TRIAL'
     OR c.trial_ends_on IS NULL OR c.trial_ends_on < (now() AT TIME ZONE c.timezone)::date
     OR c.open_exit THEN
    RAISE EXCEPTION 'TRIAL_CLOSED';
  END IF;
  SELECT m.enabled INTO v_was
  FROM public.tenant_modules m
  WHERE m.tenant_id = v_tenant AND m.module_key = v_key
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TRIAL_MODULE_MISSING';
  END IF;
  IF v_was = p_enabled THEN
    RETURN jsonb_build_object('module', v_key, 'enabled', p_enabled, 'changed', false);
  END IF;
  UPDATE public.tenant_modules
  SET enabled = p_enabled, enabled_at = CASE WHEN p_enabled THEN now() END, updated_at = now()
  WHERE tenant_id = v_tenant AND module_key = v_key;
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), v_tenant, v_user, 'tenant_module', v_tenant, 'UPDATE',
          jsonb_build_object('module', v_key, 'enabled', v_was),
          jsonb_build_object('module', v_key, 'enabled', p_enabled, 'via', 'trial'));
  PERFORM public.trial_module_platform_audit(v_key, p_enabled);
  RETURN jsonb_build_object('module', v_key, 'enabled', p_enabled, 'changed', true);
END $$;

REVOKE ALL ON FUNCTION trial_set_module(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION trial_set_module(text, boolean) TO jantrik_app;
ALTER FUNCTION trial_set_module(text, boolean) OWNER TO jantrik_auth;
