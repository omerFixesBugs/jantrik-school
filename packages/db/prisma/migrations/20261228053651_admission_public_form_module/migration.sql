-- Self-serve step 2a (docs/plans/self-serve-saas.md → 4a as built, SS-2a.4, Tier C): with the
-- ADMISSION module off, the public apply form answers as a closed admission does, with no cycle.
-- The API then refuses a code for the form and a submission with ADMISSION_CLOSED, as it does
-- when no cycle is open (docs/admission.md → The public form); the status page keeps working, as
-- it does then (admission_lookup is unchanged). admission_submit refuses too, on its own
-- (20261228053700_admission_submit_module): a phone token issued before the switch still works.
--
-- The public routes never open an institute's transaction (P3-C), so the check is the function's
-- own: jantrik_admission, its owner, may now read three columns of tenant_modules, through a
-- `TO jantrik_admission` policy, as the device receiver's jantrik_ingest does
-- (20261029000000_devices). jantrik_app is not a member of jantrik_admission, so the policy never
-- widens what the API sees. The ADMISSION value itself is added by
-- 20261228053621_module_keys_self_serve, applied first.
--
-- The same function as in 20261117110100_admission_public_functions (its only definition), with
-- `v_admission` added: the cycles are listed only while ADMISSION is on. Nothing else in its body
-- changes. The same signature keeps the grants (EXECUTE to jantrik_app only). Only the owner can
-- replace it, and 20261117110100 revoked its CREATE on the schema: CREATE is granted back for
-- the replacement only (docs/admission.md → "Changing these functions later").

GRANT SELECT (tenant_id, module_key, enabled) ON tenant_modules TO jantrik_admission;
CREATE POLICY admission_read ON tenant_modules FOR SELECT TO jantrik_admission USING (true);

GRANT CREATE ON SCHEMA public TO jantrik_admission;
SET ROLE jantrik_admission;

-- NULL for an unknown slug or an institute that is not ACTIVE or TRIAL. Otherwise the institute's
-- id (for the API's own keys and jobs; the API never sends it to the browser), name and language,
-- and the cycles taking applications at p_now (OPEN, inside the window), each with its open
-- classes whose class (and group) is active; none while the institute's ADMISSION module is off.
-- No person's data, ever.
CREATE OR REPLACE FUNCTION public.admission_public_form(p_slug text, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  t record;
  v_admission boolean;
BEGIN
  SELECT tn.id, tn.name, tn.timezone, tn.default_locale, p.name_bn, p.name_en INTO t
  FROM public.tenants tn
  LEFT JOIN public.institute_profiles p ON p.tenant_id = tn.id
  WHERE tn.slug = p_slug AND tn.status IN ('ACTIVE', 'TRIAL');
  IF t.id IS NULL THEN
    RETURN NULL;
  END IF;
  v_admission := EXISTS (
    SELECT 1 FROM public.tenant_modules m
    WHERE m.tenant_id = t.id AND m.module_key = 'ADMISSION' AND m.enabled);
  RETURN jsonb_build_object(
    'tenantId', t.id,
    'timezone', t.timezone,
    'institute', jsonb_build_object(
      'name', t.name, 'nameBn', t.name_bn, 'nameEn', t.name_en, 'locale', t.default_locale),
    'cycles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'nameBn', c.name_bn, 'nameEn', c.name_en, 'closesAt', c.closes_at,
               'noteBn', c.public_note_bn, 'noteEn', c.public_note_en,
               'collectPhoto', c.collect_photo, 'fields', c.fields,
               'classes', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'cycleClassId', cc.id,
                          'classNameBn', cl.name_bn, 'classNameEn', cl.name_en,
                          'groupNameBn', g.name_bn, 'groupNameEn', g.name_en)
                        ORDER BY cl.sort_order, g.sort_order NULLS FIRST, cc.id)
                 FROM public.admission_cycle_classes cc
                 JOIN public.class_levels cl ON cl.tenant_id = cc.tenant_id AND cl.id = cc.class_level_id
                 LEFT JOIN public.study_groups g ON g.tenant_id = cc.tenant_id AND g.id = cc.study_group_id
                 WHERE cc.tenant_id = t.id AND cc.cycle_id = c.id AND cc.is_open
                   AND cl.is_active AND (cc.study_group_id IS NULL OR g.is_active)))
             ORDER BY c.closes_at, c.id)
      FROM public.admission_cycles c
      WHERE v_admission
        AND c.tenant_id = t.id AND c.status = 'OPEN' AND c.opens_at <= p_now AND p_now < c.closes_at
        AND EXISTS (
          SELECT 1 FROM public.admission_cycle_classes cc
          JOIN public.class_levels cl ON cl.tenant_id = cc.tenant_id AND cl.id = cc.class_level_id
          LEFT JOIN public.study_groups g ON g.tenant_id = cc.tenant_id AND g.id = cc.study_group_id
          WHERE cc.tenant_id = t.id AND cc.cycle_id = c.id AND cc.is_open
            AND cl.is_active AND (cc.study_group_id IS NULL OR g.is_active))), '[]'::jsonb)
  );
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM jantrik_admission;
