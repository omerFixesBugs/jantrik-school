-- Self-serve step 2a (docs/plans/self-serve-saas.md → 4a as built, SS-2a.4, Tier C; the security
-- review of 20261228053651_admission_public_form_module): with the ADMISSION module off,
-- admission_submit answers CLOSED, as for a class that is not taking applications, and writes
-- nothing. The form leaves the cycles out then (20261228053651), but a phone token issued while
-- the module was on stays valid for 30 minutes: the submit itself must refuse.
--
-- The same function as in 20261117110100_admission_public_functions (its only definition), with
-- the module check added after the institute is resolved; nothing else in its body changes. It
-- reads tenant_modules through the grant and `admission_read` policy of 20261228053651. The same
-- signature keeps the grants (EXECUTE to jantrik_app only) and its pinned search_path is part of
-- the definition. Only the owner can replace it: CREATE is granted back for the replacement only
-- (docs/admission.md → "Changing these functions later").
--
-- admission_lookup (the status page) is unchanged: an applicant keeps seeing the status of an
-- application already made while the module is off (SS-2a.4).

GRANT CREATE ON SCHEMA public TO jantrik_admission;
SET ROLE jantrik_admission;

-- One row, always: outcome CREATED (with the new number), UNKNOWN (slug), CLOSED (the institute's
-- ADMISSION module is off, or the class is not this institute's, not open, or its cycle is not
-- taking applications at p_now: one answer for all, so another institute's class id tells
-- nothing), INVALID (a key outside the list, a required field missing, a hidden field or photo
-- given, a value the table refuses), PHONE_CAP (a fourth live application of the phone in the
-- cycle) or DUPLICATE (with the earlier number only when it has this same phone: decision P3-S as
-- changed after the review, S1). The rules match the staff entry's
-- (apps/api/src/admission/applications.service.ts).
CREATE OR REPLACE FUNCTION public.admission_submit(
  p_slug text,
  p_cycle_class_id uuid,
  p_phone text,
  p_payload jsonb,
  p_name_key text,
  p_photo bytea,
  p_photo_width integer,
  p_photo_height integer,
  p_now timestamptz
)
RETURNS TABLE (outcome text, application_no text, tenant_id uuid, application_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
-- The result columns (tenant_id, application_no) are also table columns: names in the queries
-- below always mean the columns.
#variable_conflict use_column
DECLARE
  v_tenant uuid;
  v_cycle record;
  v_settings jsonb;
  v_given jsonb;
  v_field text;
  v_setting text;
  v_name_key text;
  v_dob date;
  v_birth_reg text;
  v_cycle_id uuid;
  v_dup text;
  v_dup_phone text;
  v_live integer;
  v_year integer;
  v_no integer;
  v_number text;
  v_id uuid;
  c_keys CONSTANT text[] := ARRAY['nameBn', 'nameEn', 'dateOfBirth', 'gender', 'religion',
    'bloodGroup', 'birthRegistrationNo', 'previousInstitute', 'presentAddress',
    'permanentAddress', 'fatherNameBn', 'fatherNameEn', 'motherNameBn', 'motherNameEn',
    'guardianNameBn', 'guardianNameEn', 'guardianRelation', 'guardianOccupation'];
  c_defaults CONSTANT jsonb := '{"photo": "OPTIONAL", "religion": "OPTIONAL",
    "blood_group": "HIDDEN", "birth_registration_no": "OPTIONAL",
    "previous_institute": "OPTIONAL", "present_address": "OPTIONAL",
    "permanent_address": "OPTIONAL", "father_name": "OPTIONAL", "mother_name": "OPTIONAL",
    "guardian_occupation": "OPTIONAL"}';
  c_null CONSTANT uuid := NULL;
BEGIN
  SELECT tn.id INTO v_tenant FROM public.tenants tn
  WHERE tn.slug = p_slug AND tn.status IN ('ACTIVE', 'TRIAL');
  IF v_tenant IS NULL THEN
    RETURN QUERY SELECT 'UNKNOWN'::text, NULL::text, c_null, c_null;
    RETURN;
  END IF;
  -- The institute's ADMISSION module off (self-serve 2a, SS-2a.4): closed, whatever the cycle.
  IF NOT EXISTS (SELECT 1 FROM public.tenant_modules m
                 WHERE m.tenant_id = v_tenant AND m.module_key = 'ADMISSION' AND m.enabled) THEN
    RETURN QUERY SELECT 'CLOSED'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;

  -- The class's cycle, then the cycle's lock (shared; an edit of the cycle takes it exclusively),
  -- and only then the cycle itself: an edit that committed while this waited is seen (review
  -- round 2, NIT 2: a cycle closed meanwhile used to still take this application).
  SELECT cc.cycle_id INTO v_cycle_id
  FROM public.admission_cycle_classes cc
  WHERE cc.tenant_id = v_tenant AND cc.id = p_cycle_class_id;
  IF v_cycle_id IS NULL THEN
    RETURN QUERY SELECT 'CLOSED'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('admission-cycle:' || v_cycle_id::text, 0));

  SELECT c.id, c.fields, c.collect_photo, ay.start_date INTO v_cycle
  FROM public.admission_cycle_classes cc
  JOIN public.admission_cycles c ON c.tenant_id = cc.tenant_id AND c.id = cc.cycle_id
  JOIN public.academic_years ay ON ay.tenant_id = c.tenant_id AND ay.id = c.academic_year_id
  JOIN public.class_levels cl ON cl.tenant_id = cc.tenant_id AND cl.id = cc.class_level_id
  LEFT JOIN public.study_groups g ON g.tenant_id = cc.tenant_id AND g.id = cc.study_group_id
  WHERE cc.tenant_id = v_tenant AND cc.id = p_cycle_class_id AND cc.is_open
    AND c.status = 'OPEN' AND c.opens_at <= p_now AND p_now < c.closes_at
    AND cl.is_active AND (cc.study_group_id IS NULL OR g.is_active);
  IF v_cycle.id IS NULL THEN
    RETURN QUERY SELECT 'CLOSED'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;

  -- Shape: an object of known keys only, a valid phone.
  IF p_phone IS NULL OR p_phone !~ '^\+8801[3-9][0-9]{8}$'
     OR p_name_key IS NULL OR char_length(p_name_key) NOT BETWEEN 1 AND 240
     OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k <> ALL (c_keys)) THEN
    RETURN QUERY SELECT 'INVALID'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;

  -- Always required: a name, the date of birth, the gender, the guardian's name and relation.
  IF COALESCE(NULLIF(p_payload->>'nameBn', ''), NULLIF(p_payload->>'nameEn', '')) IS NULL
     OR NULLIF(p_payload->>'dateOfBirth', '') IS NULL
     OR NULLIF(p_payload->>'gender', '') IS NULL
     OR COALESCE(NULLIF(p_payload->>'guardianNameBn', ''), NULLIF(p_payload->>'guardianNameEn', '')) IS NULL
     OR NULLIF(p_payload->>'guardianRelation', '') IS NULL THEN
    RETURN QUERY SELECT 'INVALID'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;

  -- The cycle's optional fields (packages/shared/src/admission.ts → effectiveAdmissionFields):
  -- REQUIRED ones given, HIDDEN ones not; the photo only when the cycle collects photos.
  v_settings := c_defaults || COALESCE(v_cycle.fields, '{}'::jsonb);
  v_settings := jsonb_set(v_settings, '{photo}', to_jsonb(CASE
    WHEN NOT v_cycle.collect_photo THEN 'HIDDEN'
    WHEN v_settings->>'photo' = 'REQUIRED' THEN 'REQUIRED'
    ELSE 'OPTIONAL' END));
  v_given := jsonb_build_object(
    'photo', p_photo IS NOT NULL,
    'religion', NULLIF(p_payload->>'religion', '') IS NOT NULL,
    'blood_group', NULLIF(p_payload->>'bloodGroup', '') IS NOT NULL,
    'birth_registration_no', NULLIF(p_payload->>'birthRegistrationNo', '') IS NOT NULL,
    'previous_institute', NULLIF(p_payload->>'previousInstitute', '') IS NOT NULL,
    'present_address', NULLIF(p_payload->>'presentAddress', '') IS NOT NULL,
    'permanent_address', NULLIF(p_payload->>'permanentAddress', '') IS NOT NULL,
    'father_name', COALESCE(NULLIF(p_payload->>'fatherNameBn', ''), NULLIF(p_payload->>'fatherNameEn', '')) IS NOT NULL,
    'mother_name', COALESCE(NULLIF(p_payload->>'motherNameBn', ''), NULLIF(p_payload->>'motherNameEn', '')) IS NOT NULL,
    'guardian_occupation', NULLIF(p_payload->>'guardianOccupation', '') IS NOT NULL);
  FOR v_field, v_setting IN SELECT key, value FROM jsonb_each_text(v_settings) LOOP
    IF (v_setting = 'REQUIRED' AND NOT (v_given->>v_field)::boolean)
       OR (v_setting = 'HIDDEN' AND (v_given->>v_field)::boolean) THEN
      RETURN QUERY SELECT 'INVALID'::text, NULL::text, v_tenant, c_null;
      RETURN;
    END IF;
  END LOOP;

  BEGIN
    v_dob := (p_payload->>'dateOfBirth')::date;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
    RETURN QUERY SELECT 'INVALID'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END;
  v_birth_reg := NULLIF(p_payload->>'birthRegistrationNo', '');
  -- The duplicate key comes from the API: applicationNameKey in packages/shared/src/admission.ts,
  -- the same function as staff entries use (PostgreSQL's lower() and \s could differ, review N8).
  v_name_key := p_name_key;

  -- The same locks, keys and order as the staff entry (applications.service.ts): the cycle's,
  -- shared (taken above, before the cycle was read); one application of this phone at a time;
  -- then one per birth registration number in the cycle (two phones, one child, at once).
  PERFORM pg_advisory_xact_lock(hashtextextended('admission:' || v_tenant::text || ':' || p_phone, 0));
  IF v_birth_reg IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'admission-breg:' || v_tenant::text || ':' || v_cycle.id::text || ':' || v_birth_reg, 0));
  END IF;

  -- The phone's cap first, so a phone at its cap learns nothing from the duplicate check.
  SELECT count(*) INTO v_live
  FROM public.admission_applications a
  WHERE a.tenant_id = v_tenant AND a.cycle_id = v_cycle.id AND a.phone = p_phone
    AND a.status NOT IN ('WITHDRAWN', 'REJECTED');
  IF v_live >= 3 THEN
    RETURN QUERY SELECT 'PHONE_CAP'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END IF;

  -- A duplicate: its number only when it has this same phone (review of P3b, S1): a stranger who
  -- types another family's birth registration number learns no application number.
  SELECT a.application_no, a.phone INTO v_dup, v_dup_phone
  FROM public.admission_applications a
  WHERE a.tenant_id = v_tenant AND a.cycle_id = v_cycle.id AND a.status <> 'WITHDRAWN'
    AND ((v_birth_reg IS NOT NULL AND a.birth_registration_no = v_birth_reg)
         OR (a.phone = p_phone AND a.name_key = v_name_key AND a.date_of_birth = v_dob))
  ORDER BY (a.phone = p_phone) DESC, a.submitted_at, a.id
  LIMIT 1;
  IF v_dup IS NOT NULL THEN
    RETURN QUERY SELECT 'DUPLICATE'::text,
      CASE WHEN v_dup_phone = p_phone THEN v_dup END, v_tenant, c_null;
    RETURN;
  END IF;

  BEGIN
    v_year := EXTRACT(YEAR FROM v_cycle.start_date)::integer;
    INSERT INTO public.admission_counters AS ac (tenant_id, year, last_no, created_at, updated_at)
    VALUES (v_tenant, v_year, 1, now(), now())
    ON CONFLICT (tenant_id, year)
    DO UPDATE SET last_no = ac.last_no + 1, updated_at = now()
    RETURNING ac.last_no INTO v_no;
    v_number := v_year::text || '-' || lpad(v_no::text, 4, '0');
    v_id := gen_random_uuid();

    INSERT INTO public.admission_applications (
      id, tenant_id, cycle_id, cycle_class_id, application_no, source, name_bn, name_en,
      name_key, date_of_birth, gender, religion, blood_group, birth_registration_no,
      previous_institute, present_address, permanent_address, father_name_bn, father_name_en,
      mother_name_bn, mother_name_en, guardian_name_bn, guardian_name_en, guardian_relation,
      guardian_occupation, phone, submitted_at, created_at, updated_at)
    VALUES (
      v_id, v_tenant, v_cycle.id, p_cycle_class_id, v_number, 'ONLINE',
      NULLIF(p_payload->>'nameBn', ''), NULLIF(p_payload->>'nameEn', ''), v_name_key, v_dob,
      (p_payload->>'gender')::gender, (NULLIF(p_payload->>'religion', ''))::religion,
      (NULLIF(p_payload->>'bloodGroup', ''))::blood_group, v_birth_reg,
      NULLIF(p_payload->>'previousInstitute', ''), NULLIF(p_payload->>'presentAddress', ''),
      NULLIF(p_payload->>'permanentAddress', ''), NULLIF(p_payload->>'fatherNameBn', ''),
      NULLIF(p_payload->>'fatherNameEn', ''), NULLIF(p_payload->>'motherNameBn', ''),
      NULLIF(p_payload->>'motherNameEn', ''), NULLIF(p_payload->>'guardianNameBn', ''),
      NULLIF(p_payload->>'guardianNameEn', ''), (p_payload->>'guardianRelation')::guardian_relation,
      NULLIF(p_payload->>'guardianOccupation', ''), p_phone, p_now, now(), now());

    IF p_photo IS NOT NULL THEN
      INSERT INTO public.admission_application_photos (
        tenant_id, application_id, mime, bytes, sha256, width, height, created_at)
      VALUES (v_tenant, v_id, 'image/jpeg', p_photo, encode(sha256(p_photo), 'hex'),
              p_photo_width, p_photo_height, now());
    END IF;
  EXCEPTION WHEN unique_violation THEN
    -- The index admission_applications_birth_reg_live (the locks above make this rare): the
    -- earlier application's number, as for any duplicate.
    SELECT a.application_no, a.phone INTO v_dup, v_dup_phone
    FROM public.admission_applications a
    WHERE a.tenant_id = v_tenant AND a.cycle_id = v_cycle.id AND a.status <> 'WITHDRAWN'
      AND a.birth_registration_no = v_birth_reg
    ORDER BY a.submitted_at, a.id
    LIMIT 1;
    RETURN QUERY SELECT 'DUPLICATE'::text,
      CASE WHEN v_dup_phone = p_phone THEN v_dup END, v_tenant, c_null;
    RETURN;
  WHEN check_violation OR invalid_text_representation OR not_null_violation
                 OR string_data_right_truncation OR numeric_value_out_of_range THEN
    -- A value the table refuses (the API validated it already; a direct call may not have).
    RETURN QUERY SELECT 'INVALID'::text, NULL::text, v_tenant, c_null;
    RETURN;
  END;

  RETURN QUERY SELECT 'CREATED'::text, v_number, v_tenant, v_id;
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM jantrik_admission;
