-- Module keys for admission, notices, documents and online payments (self-serve step 2a,
-- docs/plans/self-serve-saas.md → 4a as built, SS-2a, Tier C): the platform may switch ADMISSION,
-- NOTICES, DOCUMENTS and ONLINE_PAYMENTS on or off. The same function as in
-- 20261220124930_platform_module_keys_phase2, its latest definition, with the four added to its
-- list; nothing else in its body changes. CREATE OR REPLACE as the owner (jantrik_platform) keeps
-- its grants (EXECUTE for jantrik_platform_app only). The values themselves are added to
-- module_key by 20261228053621_module_keys_self_serve, applied first; existing institutes get the
-- four on from 20261228053641_module_keys_self_serve_on_for_existing.
--
-- This is the last definition of platform_set_module, so its list names every switchable module:
-- ATTENDANCE, FEES, EXAMS, HIFZ (1b), DONATIONS (2a), BOARDING (2b), LESSON_EVAL (item 2),
-- ACCOUNTS (item 3), PAYROLL (item 4), DIARY (item 10b), ADMISSION_CRM, LIBRARY, TRANSPORT and
-- ASSETS (phase 2), and ADMISSION, NOTICES, DOCUMENTS and ONLINE_PAYMENTS (self-serve 2a). No open
-- branch redefines it (checked against the open PRs when this was written). A later migration
-- that redefines this function must keep every name, and an open branch that redefines it must be
-- stacked on this one.
--
-- ONLINE_PAYMENTS without FEES is allowed and does nothing: its routes require both (SS-2a.5).
-- Billing is unchanged: platform_generate_invoices prices only CORE, ATTENDANCE, FEES and EXAMS,
-- so the four are free (UNPRICED_MODULES, SS-2a.7) until step 2b gives them a price.

SET ROLE jantrik_platform;

-- Turn ATTENDANCE, FEES, EXAMS, HIFZ, DONATIONS, BOARDING, LESSON_EVAL, ACCOUNTS, PAYROLL, DIARY,
-- ADMISSION_CRM, LIBRARY, TRANSPORT, ASSETS, ADMISSION, NOTICES, DOCUMENTS or ONLINE_PAYMENTS on or
-- off (CORE is always on). Returns false when nothing changed (no audit entry then). The API drops
-- the institute's modules cache after commit.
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
                         'LESSON_EVAL', 'ACCOUNTS', 'PAYROLL', 'DIARY',
                         'ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS',
                         'ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS')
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
