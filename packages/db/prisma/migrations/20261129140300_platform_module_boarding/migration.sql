-- Madrasa pack 2b: the platform may switch BOARDING on or off (MB-2). The same function as in
-- 20261129130200_platform_module_donations (2a) with BOARDING added to its list; CREATE OR REPLACE
-- as the owner (jantrik_platform) keeps its grants (EXECUTE for jantrik_platform_app only). An
-- institute made before 2b has no BOARDING row: the upsert creates it (no backfill).
--
-- This is the last definition of platform_set_module in the chain (1b's 20261129110200 and 2a's
-- 20261129130200 sort before it), so its list names every switchable module: ATTENDANCE, FEES,
-- EXAMS, HIFZ (1b), DONATIONS (2a) and BOARDING (2b). A value the module_key type does not have
-- (HIFZ before 1b is merged in) is refused as PLATFORM_BAD_MODULE, never as a cast error, as 2a's.
--
-- Merge order (review round 1 of #55): 1b (#53), then 2a (#54), then 2b. Prisma applies a
-- migration it has not applied yet even when it sorts before applied ones, so 1b's
-- 20261129110200 merged after this one would run last on an existing database and leave its own
-- shorter list (no DONATIONS, no BOARDING). 1b's 20261129110200 must therefore be deployed before
-- this migration; if it ever runs after it, apply this function again.
--
-- Billing is unchanged: platform_generate_invoices prices only CORE, ATTENDANCE, FEES and EXAMS,
-- so BOARDING is free until the S3 billing change adds its price column and invoice line (MB-2).

SET ROLE jantrik_platform;

-- Turn ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS or BOARDING on or off (CORE is always on). Returns false when
-- nothing changed (no audit entry then). The API drops the institute's modules cache after commit.
CREATE OR REPLACE FUNCTION platform_set_module(p_tenant_id uuid, p_module text, p_enabled boolean, p_ip text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old boolean;
BEGIN
  IF p_module = 'CORE' THEN RAISE EXCEPTION 'PLATFORM_CORE_REQUIRED'; END IF;
  IF p_module IS NULL OR p_enabled IS NULL
     OR p_module NOT IN ('ATTENDANCE', 'FEES', 'EXAMS', 'HIFZ', 'DONATIONS', 'BOARDING')
     OR NOT (p_module = ANY (enum_range(NULL::public.module_key)::text[])) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MODULE';
  END IF;
  -- The institute's row first: one platform change at a time per institute.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT enabled INTO v_old FROM public.tenant_modules
  WHERE tenant_id = p_tenant_id AND module_key = p_module::public.module_key FOR UPDATE;
  IF coalesce(v_old, false) = p_enabled THEN RETURN false; END IF;
  INSERT INTO public.tenant_modules (id, tenant_id, module_key, enabled, enabled_at)
  VALUES (gen_random_uuid(), p_tenant_id, p_module::public.module_key, p_enabled,
          CASE WHEN p_enabled THEN now() END)
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET enabled = excluded.enabled, enabled_at = excluded.enabled_at, updated_at = now();
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN',
          CASE WHEN p_enabled THEN 'INSTITUTE_MODULE_ON' ELSE 'INSTITUTE_MODULE_OFF' END,
          p_tenant_id, 'tenant_module', p_module, jsonb_build_object('module', p_module), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_module', p_tenant_id, 'UPDATE',
          jsonb_build_object('module', p_module, 'enabled', coalesce(v_old, false)),
          jsonb_build_object('module', p_module, 'enabled', p_enabled, 'via', 'platform',
                             'platformAdminId', v_admin));
  RETURN true;
END $$;

RESET ROLE;
