-- Build program item 3 (docs/accounts.md, Tier C): the platform may switch ACCOUNTS (the books)
-- on or off. The same function as in 20261206210200_platform_module_lesson_eval (#77, which this
-- branch stacks on) with ACCOUNTS added to its list; nothing else in its body changes. CREATE OR
-- REPLACE as the owner (jantrik_platform) keeps its grants (EXECUTE for jantrik_platform_app only).
-- An institute made before item 3 has no ACCOUNTS row: the upsert creates it (no backfill).
-- ACCOUNTS itself is added to module_key by 20261206220000_module_key_accounts, applied first.
--
-- This is the last definition of platform_set_module in the chain, so its list names every
-- switchable module: ATTENDANCE, FEES, EXAMS, HIFZ (1b), DONATIONS (2a), BOARDING (2b),
-- LESSON_EVAL (item 2) and ACCOUNTS (item 3). Merge order: #77 first (its migration sorts before
-- this one; deployed after it, it would drop ACCOUNTS from the list). A later migration that
-- redefines this function must keep every name.
--
-- Billing is unchanged: platform_generate_invoices prices only CORE, ATTENDANCE, FEES and EXAMS,
-- so ACCOUNTS is free (UNPRICED_MODULES, AC-2) until the S3 billing change gives it a price.

SET ROLE jantrik_platform;

-- Turn ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS, BOARDING, LESSON_EVAL or ACCOUNTS on or off (CORE
-- is always on). Returns false when nothing changed (no audit entry then). The API drops the institute's
-- modules cache after commit.
CREATE OR REPLACE FUNCTION platform_set_module(p_tenant_id uuid, p_module text, p_enabled boolean, p_ip text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old boolean;
BEGIN
  IF p_module = 'CORE' THEN RAISE EXCEPTION 'PLATFORM_CORE_REQUIRED'; END IF;
  IF p_module IS NULL OR p_enabled IS NULL
     OR p_module NOT IN ('ATTENDANCE', 'FEES', 'EXAMS', 'HIFZ', 'DONATIONS', 'BOARDING',
                         'LESSON_EVAL', 'ACCOUNTS')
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
