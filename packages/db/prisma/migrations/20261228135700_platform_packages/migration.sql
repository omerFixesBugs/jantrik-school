-- Packages (self-serve step 2c, docs/plans/self-serve-saas.md → "4a as built: packages (2c)",
-- SS-2c; the backlog's S3 item, Tier C): the platform functions. Every definer function is owned by
-- jantrik_platform, pins search_path with pg_temp last, names its tables with `public.` and needs a
-- live platform session; EXECUTE for jantrik_platform_app only, granted before OWNER TO
-- (docs/database.md → definer rules, docs/platform.md).
--   * package_input_ok() and package_modules_of() (SS-2c.2): what a package may be, and its modules
--     in module_key's order. Invoker helpers (no table read), EXECUTE for jantrik_platform only, as
--     module_needs().
--   * platform_list_packages, platform_create_package, platform_update_package and
--     platform_move_package (SS-2c.1 to SS-2c.3): the list, audited as PACKAGE_CREATE,
--     PACKAGE_UPDATE (the old and new values; nothing changed, nothing written) and PACKAGE_ORDER
--     (one place up or down).
--   * platform_set_plan and platform_register_institute (SS-2c.4): + the package (`p_package_id`,
--     `p_package_seen_at`). New signatures: the old overloads are dropped first, by their owner.
--     The package is copied in SQL from the list, never from the request.
--   * platform_check_package (the review of 2c): a new institute's package, checked and held
--     FOR SHARE in the request's transaction until platform_register_institute.
--   * platform_set_billing_models (SS-2c.7), audited as SETTINGS_BILLING_MODELS.
--   * platform_get_settings, platform_get_institute and platform_get_invoice: the billing models,
--     the institute's package, a PACKAGE line's package and band.
--   * platform_generate_invoices (SS-2c.6) from 2b's definition (20261228102300): only the PACKAGE
--     pricing is added (one PACKAGE line for the band of the active students, plus the MODULE lines
--     of the modules on outside the package; no minimum). PER_STUDENT, FLAT, the skips, the locks,
--     idempotency and the audit are word for word.

-- ─────────────────────────── The plan: new signatures ───────────────────────────
-- Dropped by their owner (only the owner may), so neither old overload nor its grant lingers.
SET ROLE jantrik_platform;
DROP FUNCTION platform_set_plan(uuid, text, text, jsonb, integer, integer, text, integer, integer,
                                date, date, text);
DROP FUNCTION platform_register_institute(uuid, text, text, jsonb, integer, integer, text, integer,
                                          integer, date, integer, integer, jsonb, text);
RESET ROLE;

-- ─────────────────────────── What a package may be ───────────────────────────
-- SS-2c.2: names 1 to 60 characters (trimmed); modules a JSON array of module_key names, never
-- CORE, no duplicates (none: CORE only); bands a JSON array of 1 to 20
-- {"upToStudents": n | null, "pricePaisa": n}: every count whole, 1 to 1,000,000 and strictly
-- rising, exactly one open band (null), the last; every price whole paisa from 0 to 100,000,000.
-- No other key. Invoker rights, no table read; only jantrik_platform (and the owner) may run it.
CREATE FUNCTION package_input_ok(p_name_bn text, p_name_en text, p_modules jsonb, p_bands jsonb)
RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  n int;
  i int;
  b jsonb;
  v_up numeric;
  v_price numeric;
  v_prev numeric := 0;
BEGIN
  IF p_name_bn IS NULL OR char_length(btrim(p_name_bn)) NOT BETWEEN 1 AND 60
     OR p_name_en IS NULL OR char_length(btrim(p_name_en)) NOT BETWEEN 1 AND 60 THEN
    RETURN false;
  END IF;
  IF p_modules IS NULL OR jsonb_typeof(p_modules) <> 'array'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_modules) e
                WHERE jsonb_typeof(e) <> 'string' OR e #>> '{}' = 'CORE'
                   OR e #>> '{}' <> ALL (enum_range(NULL::public.module_key)::text[]))
     OR (SELECT count(*) <> count(DISTINCT e #>> '{}') FROM jsonb_array_elements(p_modules) e) THEN
    RETURN false;
  END IF;
  IF p_bands IS NULL OR jsonb_typeof(p_bands) <> 'array' THEN RETURN false; END IF;
  n := jsonb_array_length(p_bands);
  IF n NOT BETWEEN 1 AND 20 THEN RETURN false; END IF;
  FOR i IN 0 .. n - 1 LOOP
    b := p_bands -> i;
    IF jsonb_typeof(b) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(b) k WHERE k NOT IN ('upToStudents', 'pricePaisa'))
       OR jsonb_typeof(b -> 'pricePaisa') IS DISTINCT FROM 'number' THEN
      RETURN false;
    END IF;
    v_price := (b ->> 'pricePaisa')::numeric;
    IF v_price NOT BETWEEN 0 AND 100000000 OR v_price <> trunc(v_price) THEN RETURN false; END IF;
    IF i = n - 1 THEN
      -- The last band is the open one: "and more".
      IF jsonb_typeof(b -> 'upToStudents') IS DISTINCT FROM 'null' THEN RETURN false; END IF;
    ELSE
      IF jsonb_typeof(b -> 'upToStudents') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
      v_up := (b ->> 'upToStudents')::numeric;
      IF v_up <> trunc(v_up) OR v_up NOT BETWEEN 1 AND 1000000 OR v_up <= v_prev THEN
        RETURN false;
      END IF;
      v_prev := v_up;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- A package's modules as stored: the keys named, in module_key's order (CORE first, then
-- PLATFORM_MODULES'), once each. Only for input package_input_ok accepted.
CREATE FUNCTION package_modules_of(p_modules jsonb) RETURNS public.module_key[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(array_agg(k.key ORDER BY k.key), '{}')
  FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
  WHERE k.key::text IN (SELECT jsonb_array_elements_text(p_modules))
$$;

REVOKE ALL ON FUNCTION package_input_ok(text, text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION package_modules_of(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION package_input_ok(text, text, jsonb, jsonb) TO jantrik_platform;
GRANT EXECUTE ON FUNCTION package_modules_of(jsonb) TO jantrik_platform;

-- ─────────────────────────── The list ───────────────────────────

-- Every package, on sale or not, in the list's order (sort order, then oldest first), with its
-- bands (the open one last), who changed it last and when, and how many institutes have it as
-- their package (a copy: the count only says where it came from).
-- plpgsql, so it needs a session even while the list is empty.
CREATE FUNCTION platform_list_packages() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'nameBn', p.name_bn, 'nameEn', p.name_en, 'modules', to_jsonb(p.modules),
           'onSale', p.on_sale, 'sortOrder', p.sort_order,
           'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object('upToStudents', b.up_to_students,
                                                                  'pricePaisa', b.price_paisa)
                                               ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                     FROM public.platform_package_bands b WHERE b.package_id = p.id),
           'institutes', (SELECT count(*) FROM public.tenant_subscriptions s
                          WHERE s.package_id = p.id),
           'createdAt', p.created_at, 'updatedAt', p.updated_at, 'updatedBy', a.name)
         ORDER BY p.sort_order, p.created_at, p.id), '[]'::jsonb)
  INTO v
  FROM public.platform_packages p
  LEFT JOIN public.platform_admins a ON a.id = p.updated_by_id
  WHERE v_admin IS NOT NULL;
  RETURN v;
END $$;

-- A package as its audit entries show it (names, modules, on sale, bands): read in the caller's
-- rights (jantrik_platform's functions). EXECUTE for jantrik_platform only.
CREATE FUNCTION package_snapshot(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'name_bn', p.name_bn, 'name_en', p.name_en, 'modules', to_jsonb(p.modules),
    'on_sale', p.on_sale,
    'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object('up_to_students', b.up_to_students,
                                                           'price_paisa', b.price_paisa)
                                        ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
              FROM public.platform_package_bands b WHERE b.package_id = p.id))
  FROM public.platform_packages p WHERE p.id = p_id
$$;
REVOKE ALL ON FUNCTION package_snapshot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION package_snapshot(uuid) TO jantrik_platform;

-- A new package (SS-2c.1, SS-2c.3): its names, modules, bands and whether it is on sale; it goes
-- last in the list. Audited as PACKAGE_CREATE with its values. Returns its id.
CREATE FUNCTION platform_create_package(
  p_name_bn text, p_name_en text, p_modules jsonb, p_bands jsonb, p_on_sale boolean, p_ip text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_id uuid := gen_random_uuid();
BEGIN
  IF p_on_sale IS NULL OR NOT public.package_input_ok(p_name_bn, p_name_en, p_modules, p_bands) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  INSERT INTO public.platform_packages (id, name_bn, name_en, modules, on_sale, sort_order,
                                        updated_at, updated_by_id)
  VALUES (v_id, btrim(p_name_bn), btrim(p_name_en), public.package_modules_of(p_modules),
          p_on_sale, (SELECT coalesce(max(sort_order) + 1, 0) FROM public.platform_packages),
          now(), v_admin);
  -- Through numeric: package_input_ok accepts a whole number written as 5.0, which int's input
  -- refuses (22P02, the review of 2c).
  INSERT INTO public.platform_package_bands (id, package_id, up_to_students, price_paisa)
  SELECT gen_random_uuid(), v_id, (b ->> 'upToStudents')::numeric::int,
         (b ->> 'pricePaisa')::numeric::int
  FROM jsonb_array_elements(p_bands) b;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'PACKAGE_CREATE', 'platform_package', v_id::text,
          jsonb_build_object('after', public.package_snapshot(v_id)), p_ip);
  RETURN v_id;
END $$;

-- A package changed (SS-2c.3): names, modules, bands, on sale. `p_seen_updated_at` is the
-- updatedAt the form loaded: a package changed meanwhile is PLATFORM_STALE, never overwritten.
-- Nothing changed: nothing written. Its bands are replaced whole when they change. Audited as
-- PACKAGE_UPDATE with the old and new values. An institute's copy is never touched (SS-2c.4).
CREATE FUNCTION platform_update_package(
  p_id uuid, p_name_bn text, p_name_en text, p_modules jsonb, p_bands jsonb, p_on_sale boolean,
  p_seen_updated_at timestamptz, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_at timestamptz;
  v_old jsonb;
  v_new jsonb;
BEGIN
  IF p_on_sale IS NULL OR NOT public.package_input_ok(p_name_bn, p_name_en, p_modules, p_bands) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  SELECT updated_at INTO v_at FROM public.platform_packages WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF p_seen_updated_at IS NULL OR v_at <> p_seen_updated_at THEN
    RAISE EXCEPTION 'PLATFORM_STALE';
  END IF;
  v_old := public.package_snapshot(p_id);
  v_new := jsonb_build_object(
    'name_bn', btrim(p_name_bn), 'name_en', btrim(p_name_en),
    'modules', to_jsonb(public.package_modules_of(p_modules)), 'on_sale', p_on_sale,
    'bands', (SELECT jsonb_agg(jsonb_build_object(
                                 'up_to_students', (b ->> 'upToStudents')::numeric::int,
                                 'price_paisa', (b ->> 'pricePaisa')::numeric::int)
                               ORDER BY n)
              FROM jsonb_array_elements(p_bands) WITH ORDINALITY AS x (b, n)));
  IF v_new = v_old THEN RETURN; END IF;
  UPDATE public.platform_packages
  SET name_bn = btrim(p_name_bn), name_en = btrim(p_name_en),
      modules = public.package_modules_of(p_modules), on_sale = p_on_sale,
      updated_at = now(), updated_by_id = v_admin
  WHERE id = p_id;
  IF v_new -> 'bands' <> v_old -> 'bands' THEN
    DELETE FROM public.platform_package_bands WHERE package_id = p_id;
    INSERT INTO public.platform_package_bands (id, package_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_id, (b ->> 'upToStudents')::numeric::int,
           (b ->> 'pricePaisa')::numeric::int
    FROM jsonb_array_elements(p_bands) b;
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'PACKAGE_UPDATE', 'platform_package', p_id::text,
          jsonb_build_object('before', v_old, 'after', v_new), p_ip);
END $$;

-- The list's order (SS-2c.3): a package moves one place up or down. The places are renumbered
-- 0, 1, 2… in the list's order (two packages made at once may share one). Audited as PACKAGE_ORDER
-- with its old and new place; at the top (up) or the bottom (down), nothing is written. A
-- package's updatedAt stays: an edit open meanwhile is not made stale by a move.
CREATE FUNCTION platform_move_package(p_id uuid, p_direction text, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_ids uuid[];
  v_from int;
  v_to int;
BEGIN
  IF p_direction IS NULL OR p_direction NOT IN ('UP', 'DOWN') THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  -- Every row locked, in id order: two admins' moves apply one after the other.
  PERFORM 1 FROM public.platform_packages ORDER BY id FOR UPDATE;
  SELECT array_agg(id ORDER BY sort_order, created_at, id) INTO v_ids
  FROM public.platform_packages;
  v_from := array_position(v_ids, p_id);
  IF v_from IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  v_to := v_from + CASE WHEN p_direction = 'UP' THEN -1 ELSE 1 END;
  IF v_to < 1 OR v_to > cardinality(v_ids) THEN RETURN; END IF;
  v_ids[v_from] := v_ids[v_to];
  v_ids[v_to] := p_id;
  UPDATE public.platform_packages p SET sort_order = o.n - 1
  FROM unnest(v_ids) WITH ORDINALITY AS o (id, n)
  WHERE p.id = o.id AND p.sort_order <> o.n - 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'PACKAGE_ORDER', 'platform_package', p_id::text,
          jsonb_build_object('from', v_from - 1, 'to', v_to - 1), p_ip);
END $$;

-- Which models an owner may choose on /billing (SS-2c.7): MODULES, PACKAGES or BOTH. Audited, as
-- the SMS rate is. Nothing reads it until step 4b. The settings row's "last changed" stays the SMS
-- rate's and the minimum's (the audit log has this one's).
CREATE FUNCTION platform_set_billing_models(p_models text, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old public.billing_models;
BEGIN
  IF p_models IS NULL OR p_models <> ALL (enum_range(NULL::public.billing_models)::text[]) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_BILLING_MODELS';
  END IF;
  SELECT billing_models INTO v_old FROM public.platform_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  UPDATE public.platform_settings SET billing_models = p_models::public.billing_models
  WHERE id = 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_BILLING_MODELS', 'platform_settings',
          '1', jsonb_build_object('from', v_old, 'to', p_models), p_ip);
END $$;

-- ─────────────────────────── The plan ───────────────────────────

-- The plan: pricing (a price for every module, CORE included, and the monthly minimum; a flat
-- price; or a package), cycle, days to pay, trial end and the first month invoiced (the limits are
-- separate). `p_module_prices`: {"CORE": 1000, "ATTENDANCE": 500, …}, every module_key, each whole
-- paisa from 0 to ৳10,00,000 (0: free). An institute without a plan row gets one; every module's
-- price row is written (a row changes only when its price does). Audited on both sides.
-- The package (SS-2c.4), copied here from the list, never from the request:
--   * PACKAGE pricing needs `p_package_id`;
--   * a package other than the institute's current one must be on sale, and `p_package_seen_at` is
--     the list package's updatedAt the form showed (changed meanwhile: PLATFORM_STALE); its names,
--     modules and bands are copied;
--   * the current package is kept as copied, unless `p_package_seen_at` is given ("Use the list
--     package", on sale or not), which copies the list again;
--   * `p_package_id` NULL keeps the copy as it is (none stays none).
CREATE FUNCTION platform_set_plan(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_package_id uuid, p_package_seen_at timestamptz, p_cycle text,
  p_yearly_discount_percent int, p_due_days int, p_trial_ends_on date, p_billing_starts_on date,
  p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_old jsonb;
  v_new jsonb;
  v_current uuid;
  v_copy boolean := false;
  -- The package the plan row ends with: the institute's copy as it is (all NULL without one), or
  -- the list package being copied. The row written carries it either way: a CHECK is tested on the
  -- row an upsert proposes, before ON CONFLICT turns it into an update.
  v_pkg_id uuid;
  v_pkg_name_bn text;
  v_pkg_name_en text;
  v_pkg_modules public.module_key[];
  v_pkg_on_sale boolean;
  v_pkg_at timestamptz;
BEGIN
  -- A price for every module and nothing else, each whole paisa in range; the minimum in range.
  IF p_module_prices IS NULL OR jsonb_typeof(p_module_prices) <> 'object'
     OR EXISTS (SELECT 1 FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                WHERE NOT p_module_prices ? k.key::text)
     OR EXISTS (SELECT 1 FROM jsonb_each(p_module_prices) e
                WHERE e.key <> ALL (enum_range(NULL::public.module_key)::text[])
                   OR CASE WHEN jsonb_typeof(e.value) = 'number'
                           THEN e.value::numeric NOT BETWEEN 0 AND 100000000
                                OR e.value::numeric <> trunc(e.value::numeric)
                           ELSE true END)
     OR p_minimum_paisa IS NULL OR p_minimum_paisa NOT BETWEEN 0 AND 100000000 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PRICES';
  END IF;
  IF (p_pricing = 'PACKAGE' AND p_package_id IS NULL)
     OR (p_package_id IS NULL AND p_package_seen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  SELECT to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
         - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa',
         s.package_id, s.package_id, s.package_name_bn, s.package_name_en, s.package_modules
  INTO v_old, v_current, v_pkg_id, v_pkg_name_bn, v_pkg_name_en, v_pkg_modules
  FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id
  FOR UPDATE;
  IF v_old IS NOT NULL THEN
    SELECT v_old || jsonb_build_object('module_prices',
                                       coalesce(jsonb_object_agg(p.module_key, p.unit_paisa),
                                                '{}'::jsonb))
    INTO v_old FROM public.tenant_module_prices p WHERE p.tenant_id = p_tenant_id;
    SELECT v_old || jsonb_build_object('package_bands',
                                       coalesce(jsonb_agg(jsonb_build_object(
                                                  'up_to_students', b.up_to_students,
                                                  'price_paisa', b.price_paisa)
                                                ORDER BY b.up_to_students NULLS LAST),
                                                '[]'::jsonb))
    INTO v_old FROM public.tenant_package_bands b WHERE b.tenant_id = p_tenant_id;
  END IF;
  -- The package: copied from the list when it is a new choice or "Use the list package".
  IF p_package_id IS NOT NULL
     AND (p_package_id IS DISTINCT FROM v_current OR p_package_seen_at IS NOT NULL) THEN
    SELECT p.id, p.name_bn, p.name_en, p.modules, p.on_sale, p.updated_at
    INTO v_pkg_id, v_pkg_name_bn, v_pkg_name_en, v_pkg_modules, v_pkg_on_sale, v_pkg_at
    FROM public.platform_packages p WHERE p.id = p_package_id FOR SHARE;
    IF NOT FOUND OR p_package_seen_at IS NULL
       OR (p_package_id IS DISTINCT FROM v_current AND NOT v_pkg_on_sale) THEN
      RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
    END IF;
    IF v_pkg_at <> p_package_seen_at THEN RAISE EXCEPTION 'PLATFORM_STALE'; END IF;
    v_copy := true;
  END IF;
  INSERT INTO public.tenant_subscriptions AS s (
    id, tenant_id, plan_name, pricing, minimum_paisa, flat_paisa, cycle, yearly_discount_percent,
    due_days, trial_ends_on, billing_starts_on, package_id, package_name_bn, package_name_en,
    package_modules)
  VALUES (
    gen_random_uuid(), p_tenant_id, p_plan_name, p_pricing::public.plan_pricing, p_minimum_paisa,
    p_flat_paisa, p_cycle::public.billing_cycle, p_yearly_discount_percent, p_due_days,
    p_trial_ends_on, p_billing_starts_on,
    v_pkg_id, v_pkg_name_bn, v_pkg_name_en, coalesce(v_pkg_modules, '{}'::public.module_key[]))
  ON CONFLICT (tenant_id) DO UPDATE SET
    plan_name = excluded.plan_name, pricing = excluded.pricing,
    minimum_paisa = excluded.minimum_paisa, flat_paisa = excluded.flat_paisa,
    cycle = excluded.cycle, yearly_discount_percent = excluded.yearly_discount_percent,
    due_days = excluded.due_days, trial_ends_on = excluded.trial_ends_on,
    billing_starts_on = excluded.billing_starts_on,
    package_id = excluded.package_id, package_name_bn = excluded.package_name_bn,
    package_name_en = excluded.package_name_en, package_modules = excluded.package_modules,
    updated_at = now();
  INSERT INTO public.tenant_module_prices AS p (id, tenant_id, module_key, unit_paisa)
  SELECT gen_random_uuid(), p_tenant_id, e.key::public.module_key, e.value::int
  FROM jsonb_each(p_module_prices) e
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now()
    WHERE p.unit_paisa <> excluded.unit_paisa;
  -- A new copy of the bands replaces the old one whole.
  IF v_copy THEN
    DELETE FROM public.tenant_package_bands WHERE tenant_id = p_tenant_id;
    INSERT INTO public.tenant_package_bands (id, tenant_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_tenant_id, b.up_to_students, b.price_paisa
    FROM public.platform_package_bands b WHERE b.package_id = p_package_id;
  END IF;
  SELECT (to_jsonb(s) - 'id' - 'tenant_id' - 'created_at' - 'updated_at' - 'student_limit'
          - 'sms_daily_cap' - 'core_paisa' - 'attendance_paisa' - 'fees_paisa' - 'exams_paisa')
         || jsonb_build_object('module_prices',
                               (SELECT jsonb_object_agg(p.module_key, p.unit_paisa)
                                FROM public.tenant_module_prices p
                                WHERE p.tenant_id = p_tenant_id),
                               'package_bands',
                               (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                         'up_to_students', b.up_to_students,
                                         'price_paisa', b.price_paisa)
                                       ORDER BY b.up_to_students NULLS LAST), '[]'::jsonb)
                                FROM public.tenant_package_bands b
                                WHERE b.tenant_id = p_tenant_id))
  INTO v_new FROM public.tenant_subscriptions s WHERE s.tenant_id = p_tenant_id;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_PLAN', p_tenant_id,
          'tenant_subscription', p_tenant_id::text,
          jsonb_build_object('before', v_old, 'after', v_new), p_ip);
  INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                 old_values, new_values)
  VALUES (gen_random_uuid(), p_tenant_id, NULL, 'tenant_subscription', p_tenant_id, 'UPDATE',
          v_old, v_new || jsonb_build_object('via', 'platform', 'platformAdminId', v_admin));
END $$;

-- The plan and limits of an institute just provisioned (part 2): the same prices and package as
-- platform_set_plan (every module, the minimum; a package must be on sale and is copied from the
-- list as the form showed it), plus the limits; the platform audit entry carries what the admin
-- typed (`p_details`). Once per institute.
CREATE FUNCTION platform_register_institute(
  p_tenant_id uuid, p_plan_name text, p_pricing text, p_module_prices jsonb, p_minimum_paisa int,
  p_flat_paisa int, p_package_id uuid, p_package_seen_at timestamptz, p_cycle text,
  p_yearly_discount_percent int, p_due_days int, p_trial_ends_on date, p_student_limit int,
  p_sms_daily_cap int, p_details jsonb, p_ip text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  -- The list package copied (all NULL without one).
  v_pkg_id uuid;
  v_pkg_name_bn text;
  v_pkg_name_en text;
  v_pkg_modules public.module_key[];
  v_pkg_on_sale boolean;
  v_pkg_at timestamptz;
BEGIN
  -- A price for every module and nothing else, each whole paisa in range; the minimum in range.
  IF p_module_prices IS NULL OR jsonb_typeof(p_module_prices) <> 'object'
     OR EXISTS (SELECT 1 FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                WHERE NOT p_module_prices ? k.key::text)
     OR EXISTS (SELECT 1 FROM jsonb_each(p_module_prices) e
                WHERE e.key <> ALL (enum_range(NULL::public.module_key)::text[])
                   OR CASE WHEN jsonb_typeof(e.value) = 'number'
                           THEN e.value::numeric NOT BETWEEN 0 AND 100000000
                                OR e.value::numeric <> trunc(e.value::numeric)
                           ELSE true END)
     OR p_minimum_paisa IS NULL OR p_minimum_paisa NOT BETWEEN 0 AND 100000000 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PRICES';
  END IF;
  IF (p_pricing = 'PACKAGE' AND p_package_id IS NULL)
     OR (p_package_id IS NULL AND p_package_seen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  -- The institute's row first: one platform change at a time per institute.
  PERFORM 1 FROM public.tenants WHERE id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  IF EXISTS (SELECT 1 FROM public.tenant_subscriptions WHERE tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'PLATFORM_ALREADY_REGISTERED';
  END IF;
  IF p_package_id IS NOT NULL THEN
    SELECT p.id, p.name_bn, p.name_en, p.modules, p.on_sale, p.updated_at
    INTO v_pkg_id, v_pkg_name_bn, v_pkg_name_en, v_pkg_modules, v_pkg_on_sale, v_pkg_at
    FROM public.platform_packages p WHERE p.id = p_package_id FOR SHARE;
    IF NOT FOUND OR p_package_seen_at IS NULL OR NOT v_pkg_on_sale THEN
      RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
    END IF;
    IF v_pkg_at <> p_package_seen_at THEN RAISE EXCEPTION 'PLATFORM_STALE'; END IF;
  END IF;
  INSERT INTO public.tenant_subscriptions (
    id, tenant_id, plan_name, pricing, minimum_paisa, flat_paisa, cycle, yearly_discount_percent,
    due_days, trial_ends_on, student_limit, sms_daily_cap, package_id, package_name_bn,
    package_name_en, package_modules)
  VALUES (
    gen_random_uuid(), p_tenant_id, p_plan_name, p_pricing::public.plan_pricing, p_minimum_paisa,
    p_flat_paisa, p_cycle::public.billing_cycle, p_yearly_discount_percent, p_due_days,
    p_trial_ends_on, p_student_limit, p_sms_daily_cap, v_pkg_id, v_pkg_name_bn, v_pkg_name_en,
    coalesce(v_pkg_modules, '{}'::public.module_key[]));
  INSERT INTO public.tenant_module_prices AS p (id, tenant_id, module_key, unit_paisa)
  SELECT gen_random_uuid(), p_tenant_id, e.key::public.module_key, e.value::int
  FROM jsonb_each(p_module_prices) e
  ON CONFLICT (tenant_id, module_key) DO UPDATE
    SET unit_paisa = excluded.unit_paisa, updated_at = now()
    WHERE p.unit_paisa <> excluded.unit_paisa;
  IF p_package_id IS NOT NULL THEN
    INSERT INTO public.tenant_package_bands (id, tenant_id, up_to_students, price_paisa)
    SELECT gen_random_uuid(), p_tenant_id, b.up_to_students, b.price_paisa
    FROM public.platform_package_bands b WHERE b.package_id = p_package_id;
  END IF;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                          entity_id, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INSTITUTE_CREATE', p_tenant_id, 'tenant',
          p_tenant_id::text, p_details, p_ip);
END $$;

-- A new institute's package, checked before the institute is made (the review of 2c): in the
-- list, on sale and as the form showed it (`p_seen_at`, its updatedAt; else PLATFORM_STALE), or
-- PLATFORM_BAD_PACKAGE: platform_register_institute's checks. The package's row is held FOR SHARE
-- until the caller's transaction ends. POST /platform/institutes calls it in its platform
-- transaction, which stays open while the institute is provisioned (on another connection, which
-- commits) until platform_register_institute: an edit of the package (platform_update_package's
-- FOR UPDATE) or a move waits meanwhile, so register's own check cannot then refuse it and leave
-- an institute without a plan. Plan saves take the same share lock and never wait for it. Nothing
-- is written.
CREATE FUNCTION platform_check_package(p_id uuid, p_seen_at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_on_sale boolean;
  v_at timestamptz;
BEGIN
  SELECT p.on_sale, p.updated_at INTO v_on_sale, v_at
  FROM public.platform_packages p WHERE p.id = p_id FOR SHARE;
  IF NOT FOUND OR p_seen_at IS NULL OR NOT v_on_sale THEN
    RAISE EXCEPTION 'PLATFORM_BAD_PACKAGE';
  END IF;
  IF v_at <> p_seen_at THEN RAISE EXCEPTION 'PLATFORM_STALE'; END IF;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'platform_check_package(uuid, timestamp with time zone)',
    'platform_set_plan(uuid, text, text, jsonb, integer, integer, uuid, timestamp with time zone, text, integer, integer, date, date, text)',
    'platform_register_institute(uuid, text, text, jsonb, integer, integer, uuid, timestamp with time zone, text, integer, integer, date, integer, integer, jsonb, text)',
    'platform_list_packages()',
    'platform_create_package(text, text, jsonb, jsonb, boolean, text)',
    'platform_update_package(uuid, text, text, jsonb, jsonb, boolean, timestamp with time zone, text)',
    'platform_move_package(uuid, text, text)',
    'platform_set_billing_models(text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO jantrik_platform_app', f);
    EXECUTE format('ALTER FUNCTION %s OWNER TO jantrik_platform', f);
  END LOOP;
END $$;

-- ─────────────────────────── Replaced in place by their owner ───────────────────────────
-- (grants and settings are kept)
SET ROLE jantrik_platform;

-- The settings: the SMS rate, the list's monthly minimum, which billing models an owner may choose
-- (2c), who changed the row last and when, and the list price of every module in module_key's
-- order (CORE first; a missing row: 0, never changed). A price no admin has changed has no time
-- either (the migration's own is not one).
CREATE OR REPLACE FUNCTION platform_get_settings() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'smsCostPerSegmentPaisa', s.sms_cost_per_segment_paisa,
    'monthlyMinimumPaisa', s.monthly_minimum_paisa,
    'billingModels', s.billing_models,
    'updatedAt', s.updated_at, 'updatedBy', a.name,
    'modulePrices', (SELECT jsonb_agg(jsonb_build_object('module', k.key,
                                                         'unitPaisa', coalesce(p.unit_paisa, 0),
                                                         'updatedAt',
                                                           CASE WHEN p.updated_by_id IS NULL
                                                                THEN NULL ELSE p.updated_at END,
                                                         'updatedBy', pa.name)
                                      ORDER BY k.key)
                     FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                     LEFT JOIN public.platform_module_prices p ON p.module_key = k.key
                     LEFT JOIN public.platform_admins pa ON pa.id = p.updated_by_id))
  FROM public.platform_settings s
  LEFT JOIN public.platform_admins a ON a.id = s.updated_by_id
  WHERE s.id = 1 AND public.app_current_platform_admin_id() IS NOT NULL
$$;

-- One institute: metadata, modules, plan and limits, billing, owners, counts. Raises
-- PLATFORM_NOT_FOUND. (Part 3: billing start, open and overdue invoices; part 4: SMS cost;
-- self-serve 2b: the price of every module and the minimum, in place of the four columns; 2c: the
-- institute's copy of its package, with its bands.)
CREATE OR REPLACE FUNCTION platform_get_institute(p_tenant_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  SELECT jsonb_build_object(
    'id', t.id, 'name', t.name, 'slug', t.slug, 'status', t.status,
    'suspendedFrom', t.suspended_from, 'suspendedAt', t.suspended_at,
    'timezone', t.timezone, 'defaultLocale', t.default_locale, 'createdAt', t.created_at,
    'type', jsonb_build_object('key', it.key, 'nameBn', it.name_bn, 'nameEn', it.name_en),
    'modules', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', m.module_key,
                                                           'enabled', m.enabled,
                                                           'enabledAt', m.enabled_at)
                                          ORDER BY m.module_key), '[]'::jsonb)
                FROM public.tenant_modules m WHERE m.tenant_id = t.id),
    'subscription', (SELECT jsonb_build_object(
                       'planName', s.plan_name, 'pricing', s.pricing,
                       'modulePrices', (SELECT jsonb_object_agg(k.key, coalesce(p.unit_paisa, 0))
                                        FROM unnest(enum_range(NULL::public.module_key)) AS k (key)
                                        LEFT JOIN public.tenant_module_prices p
                                          ON p.tenant_id = t.id AND p.module_key = k.key),
                       'minimumPaisa', s.minimum_paisa, 'flatPaisa', s.flat_paisa,
                       'package', CASE WHEN s.package_id IS NOT NULL THEN jsonb_build_object(
                                    'id', s.package_id, 'nameBn', s.package_name_bn,
                                    'nameEn', s.package_name_en,
                                    'modules', to_jsonb(s.package_modules),
                                    'bands', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                                       'upToStudents', b.up_to_students,
                                                       'pricePaisa', b.price_paisa)
                                                     ORDER BY b.up_to_students NULLS LAST),
                                                     '[]'::jsonb)
                                              FROM public.tenant_package_bands b
                                              WHERE b.tenant_id = t.id)) END,
                       'cycle', s.cycle,
                       'yearlyDiscountPercent', s.yearly_discount_percent, 'dueDays', s.due_days,
                       'trialEndsOn', s.trial_ends_on, 'studentLimit', s.student_limit,
                       'smsDailyCap', s.sms_daily_cap,
                       'billingStartsOn', s.billing_starts_on)
                     FROM public.tenant_subscriptions s WHERE s.tenant_id = t.id),
    'owners', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                       'userId', m.user_id, 'name', sp.name, 'nameBn', sp.name_bn,
                       'phone', sp.phone, 'status', m.status, 'invitedAt', m.invited_at)
                     ORDER BY (m.status = 'ACTIVE') DESC, m.invited_at DESC NULLS LAST,
                              m.created_at), '[]'::jsonb)
               FROM public.memberships m
               LEFT JOIN public.staff_profiles sp
                 ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
               WHERE m.tenant_id = t.id AND m.role = 'OWNER'),
    'billing', (SELECT jsonb_build_object(
                  'openCount', count(*),
                  'openPaisa', coalesce(sum(i.total_paisa - i.paid_paisa), 0),
                  'overdueCount', count(*) FILTER (WHERE i.due_on < (now() AT TIME ZONE t.timezone)::date),
                  'overduePaisa', coalesce(sum(i.total_paisa - i.paid_paisa)
                                    FILTER (WHERE i.due_on < (now() AT TIME ZONE t.timezone)::date), 0))
                FROM public.platform_invoices i
                WHERE i.tenant_id = t.id AND i.status = 'ISSUED'),
    'counts', jsonb_build_object(
      'activeStudents', (SELECT count(*) FROM public.students st
                         WHERE st.tenant_id = t.id AND st.status = 'ACTIVE'
                           AND st.deleted_at IS NULL),
      'activeStaff', (SELECT count(DISTINCT m.user_id) FROM public.memberships m
                      WHERE m.tenant_id = t.id AND m.status = 'ACTIVE'
                        AND m.role NOT IN ('GUARDIAN', 'STUDENT')),
      'smsThisMonth', (SELECT count(*) FROM public.sms_logs l
                       WHERE l.tenant_id = t.id AND l.status IN ('QUEUED', 'SENT')
                         AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'smsSegmentsThisMonth', (SELECT coalesce(sum(l.segments), 0) FROM public.sms_logs l
                               WHERE l.tenant_id = t.id AND l.status IN ('QUEUED', 'SENT')
                                 AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'smsCostThisMonth', (SELECT coalesce(sum(l.cost_paisa), 0) FROM public.sms_logs l
                           WHERE l.tenant_id = t.id AND l.status = 'SENT'
                             AND l.local_date >= date_trunc('month', now() AT TIME ZONE t.timezone)::date),
      'importsThisMonth', (SELECT count(*) FROM public.student_imports i
                           WHERE i.tenant_id = t.id
                             AND i.created_at >= date_trunc('month', now() AT TIME ZONE t.timezone)
                                                   AT TIME ZONE t.timezone),
      'importsTotal', (SELECT count(*) FROM public.student_imports i WHERE i.tenant_id = t.id),
      'lastActivityAt', greatest(
        (SELECT max(a.created_at) FROM public.audit_logs a WHERE a.tenant_id = t.id),
        (SELECT max(s.updated_at) FROM public.attendance_sessions s WHERE s.tenant_id = t.id),
        (SELECT max(l.created_at) FROM public.sms_logs l WHERE l.tenant_id = t.id),
        (SELECT max(i.created_at) FROM public.student_imports i WHERE i.tenant_id = t.id))))
  INTO v
  FROM public.tenants t
  JOIN public.institute_types it ON it.id = t.institute_type_id
  WHERE t.id = p_tenant_id AND v_admin IS NOT NULL;
  IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  RETURN v;
END $$;

-- One invoice with its lines (a MODULE line with its module; a PACKAGE line with its package and
-- band) and payments. Raises PLATFORM_NOT_FOUND.
CREATE OR REPLACE FUNCTION platform_get_invoice(p_invoice_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v jsonb;
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  SELECT jsonb_build_object(
    'id', i.id, 'tenant', jsonb_build_object('id', t.id, 'name', t.name, 'slug', t.slug),
    'periodStart', i.period_start, 'periodEnd', i.period_end, 'cycle', i.cycle,
    'issuedOn', i.issued_on, 'dueOn', i.due_on, 'status', i.status,
    'totalPaisa', i.total_paisa, 'paidPaisa', i.paid_paisa,
    'overdue', (i.status = 'ISSUED' AND i.due_on < (now() AT TIME ZONE t.timezone)::date),
    'voidReason', i.void_reason, 'voidedAt', i.voided_at,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'kind', l.kind, 'module', l.module_key, 'activeStudents', l.active_students,
                'unitPaisa', l.unit_paisa, 'months', l.months, 'amountPaisa', l.amount_paisa,
                'package', CASE WHEN l.kind = 'PACKAGE' THEN jsonb_build_object(
                             'nameBn', l.package_name_bn, 'nameEn', l.package_name_en,
                             'fromStudents', l.band_from_students,
                             'toStudents', l.band_to_students) END)
                ORDER BY l.sort_order), '[]'::jsonb)
              FROM public.platform_invoice_lines l WHERE l.invoice_id = i.id),
    'payments', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', p.id, 'amountPaisa', p.amount_paisa, 'method', p.method,
                   'reference', p.reference, 'paidOn', p.paid_on, 'recordedBy', a.name,
                   'createdAt', p.created_at) ORDER BY p.created_at), '[]'::jsonb)
                 FROM public.platform_payments p
                 LEFT JOIN public.platform_admins a ON a.id = p.recorded_by_id
                 WHERE p.invoice_id = i.id))
  INTO v
  FROM public.platform_invoices i
  JOIN public.tenants t ON t.id = i.tenant_id
  WHERE i.id = p_invoice_id AND v_admin IS NOT NULL;
  IF v IS NULL THEN RAISE EXCEPTION 'PLATFORM_NOT_FOUND'; END IF;
  RETURN v;
END $$;

-- Invoices for one month (`p_month`: any day of it, at most next month) for every institute that
-- is ACTIVE, has a plan, started billing by then, and has no live invoice overlapping the new
-- invoice's whole range (a month, or 12 on a yearly plan): those months are invoiced already.
-- A yearly invoice can start in any month that is not covered, so a skipped month (no students
-- yet, suspended) only moves the year, and a change of cycle never bills a month twice.
-- Idempotent. Only institutes that may be invoiced are locked, and re-read under the lock.
-- Per student (self-serve 2b): one MODULE line per enabled module (CORE always) whose price is
-- above 0, in module_key's order, but none for a module whose required module is off
-- (`module_needs()`, SS-2b.10); below the institute's monthly minimum, a MINIMUM line adds the
-- difference (each month of a year, before the discount). Flat: the flat price, no minimum.
-- Package (self-serve 2c, SS-2c.6): one PACKAGE line, the price of the band the active students
-- fall in (the first whose upper count reaches them, else the open band; ৳0 is written too), plus
-- a MODULE line for each module on outside the package as per student (CORE is always included;
-- SS-2b.10 holds); no minimum. An institute on PACKAGE without a band is skipped (noPackage).
CREATE OR REPLACE FUNCTION platform_generate_invoices(p_month date, p_issued_on date, p_ip text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_period date := date_trunc('month', p_month)::date;
  r record;
  c record;
  v_months int;
  v_end date;
  v_active bigint;
  v_lines jsonb;
  v_month_paisa bigint;
  v_band_to int;
  v_band_price int;
  v_band_from int;
  v_subtotal bigint;
  v_discount bigint;
  v_total bigint;
  v_issued date;
  v_invoice uuid;
  v_reason text;
  v_created int := 0;
  v_skipped jsonb := '{}'::jsonb;
BEGIN
  IF p_month IS NULL
     OR v_period > (date_trunc('month', now() AT TIME ZONE 'Asia/Dhaka') + interval '1 month')::date THEN
    RAISE EXCEPTION 'PLATFORM_BAD_MONTH';
  END IF;
  IF p_issued_on IS NOT NULL
     AND (p_issued_on > (now() AT TIME ZONE 'Asia/Dhaka')::date
          OR p_issued_on < (now() AT TIME ZONE 'Asia/Dhaka')::date - 400) THEN
    RAISE EXCEPTION 'PLATFORM_BAD_DATE';
  END IF;
  FOR r IN
    SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
           s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    ORDER BY t.created_at, t.id
  LOOP
    -- A quick look first (no lock): trial, suspended or without a plan is skipped at once.
    v_reason := CASE
      WHEN r.status = 'TRIAL' THEN 'trial'
      WHEN r.status <> 'ACTIVE' THEN 'suspended'
      WHEN r.plan_name IS NULL THEN 'noPlan'
    END;
    IF v_reason IS NULL THEN
      -- A candidate: lock it, then decide on its current state (a change committed meanwhile
      -- counts). The lock and the read are two statements: a plan save holds the institute's row
      -- without updating it, so a read in the locking statement would keep the snapshot taken
      -- before the wait and bill the old plan's pricing and minimum with the new module prices,
      -- which the next statements read (the review of 2c). For a package, the old package's names
      -- and modules with the new copy's bands.
      PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
      SELECT t.id, t.status, t.timezone, s.plan_name, s.pricing, s.minimum_paisa, s.flat_paisa,
             s.cycle, s.yearly_discount_percent, s.due_days, s.billing_starts_on,
             s.package_name_bn, s.package_name_en, s.package_modules
      INTO c
      FROM public.tenants t
      LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
      WHERE t.id = r.id;
      v_months := CASE WHEN c.cycle = 'YEARLY' THEN 12 ELSE 1 END;
      v_end := (v_period + make_interval(months => v_months) - interval '1 day')::date;
      v_reason := CASE
        WHEN c.status = 'TRIAL' THEN 'trial'
        WHEN c.status <> 'ACTIVE' THEN 'suspended'
        WHEN c.plan_name IS NULL THEN 'noPlan'
        WHEN c.billing_starts_on IS NULL OR c.billing_starts_on > v_period THEN 'notStarted'
        WHEN EXISTS (SELECT 1 FROM public.platform_invoices i
                     WHERE i.tenant_id = c.id AND i.status <> 'VOID'
                       AND i.period_start <= v_end AND i.period_end >= v_period) THEN 'exists'
      END;
    END IF;
    IF v_reason IS NULL THEN
      SELECT count(*) INTO v_active FROM public.students st
      WHERE st.tenant_id = c.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL;
      IF c.pricing = 'FLAT' THEN
        v_lines := jsonb_build_array(
          jsonb_build_object('kind', 'FLAT', 'active', NULL, 'unit', c.flat_paisa, 'sort', 0));
      ELSIF c.pricing = 'PACKAGE' THEN
        -- The band of the active students counted now (as the MODULE lines'): the first whose
        -- upper count reaches them, else the open band (NULL, the last).
        SELECT b.up_to_students, b.price_paisa INTO v_band_to, v_band_price
        FROM public.tenant_package_bands b
        WHERE b.tenant_id = c.id AND (b.up_to_students IS NULL OR b.up_to_students >= v_active)
        ORDER BY b.up_to_students NULLS LAST
        LIMIT 1;
        IF NOT FOUND THEN
          v_reason := 'noPackage'; -- not possible through the plan's functions
          v_lines := '[]'::jsonb;
        ELSE
          -- Its lowest count: the band below's upper count + 1, or 0 for the first band.
          SELECT coalesce(max(b.up_to_students) + 1, 0) INTO v_band_from
          FROM public.tenant_package_bands b
          WHERE b.tenant_id = c.id AND b.up_to_students < coalesce(v_band_to, 2147483647);
          -- One PACKAGE line, the band's price a month (৳0 is written too: it names the plan).
          -- `active` stays NULL (the amount is the price, not per student); `students` is the
          -- count that picked the band. Sort 0: CORE, always included, is never a line beside it.
          v_lines := jsonb_build_array(jsonb_build_object(
            'kind', 'PACKAGE', 'active', NULL, 'students', v_active, 'unit', v_band_price,
            'sort', 0, 'nameBn', c.package_name_bn, 'nameEn', c.package_name_en,
            'from', v_band_from, 'to', v_band_to));
          -- The modules on outside the package, per student as in 2b (CORE never: it is always
          -- included). A module whose required module is off is not billed (SS-2b.10); a
          -- required module inside the package counts as on only if it is on in tenant_modules.
          SELECT v_lines || coalesce(jsonb_agg(jsonb_build_object(
                                       'kind', 'MODULE', 'module', p.module_key,
                                       'active', v_active, 'unit', p.unit_paisa,
                                       'sort', array_position(enum_range(NULL::public.module_key),
                                                              p.module_key) - 1)
                                     ORDER BY p.module_key), '[]'::jsonb)
          INTO v_lines
          FROM public.tenant_module_prices p
          WHERE p.tenant_id = c.id AND p.unit_paisa > 0 AND p.module_key <> 'CORE'
            AND p.module_key <> ALL (c.package_modules)
            AND EXISTS (SELECT 1 FROM public.tenant_modules tm
                        WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key AND tm.enabled)
            AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                            WHERE n.module_key = p.module_key
                              AND NOT EXISTS (SELECT 1 FROM public.tenant_modules tm
                                              WHERE tm.tenant_id = c.id
                                                AND tm.module_key = n.needs AND tm.enabled));
        END IF;
      ELSE
        -- CORE always; the other modules while enabled. A price of 0 (or no row) is free: no line.
        -- A module whose required module is off does nothing and is not billed (the owner, 28 Dec
        -- 2026, SS-2b.10), so the minimum below is compared without it.
        -- In module_key's order (CORE first, then PLATFORM_MODULES'), sorted by the key's place.
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                          'kind', 'MODULE', 'module', p.module_key, 'active', v_active,
                          'unit', p.unit_paisa,
                          'sort', array_position(enum_range(NULL::public.module_key), p.module_key) - 1)
                        ORDER BY p.module_key), '[]'::jsonb)
        INTO v_lines
        FROM public.tenant_module_prices p
        WHERE p.tenant_id = c.id AND p.unit_paisa > 0
          AND (p.module_key = 'CORE'
               OR EXISTS (SELECT 1 FROM public.tenant_modules tm
                          WHERE tm.tenant_id = c.id AND tm.module_key = p.module_key
                            AND tm.enabled))
          AND NOT EXISTS (SELECT 1 FROM public.module_needs() n
                          WHERE n.module_key = p.module_key
                            AND NOT EXISTS (SELECT 1 FROM public.tenant_modules tm
                                            WHERE tm.tenant_id = c.id AND tm.module_key = n.needs
                                              AND tm.enabled));
        -- Below the monthly minimum, a MINIMUM line adds the difference (for each month).
        SELECT coalesce(sum((l->>'unit')::bigint * (l->>'active')::bigint), 0)
        INTO v_month_paisa FROM jsonb_array_elements(v_lines) l;
        IF v_month_paisa < c.minimum_paisa THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object(
            'kind', 'MINIMUM', 'active', NULL, 'unit', c.minimum_paisa - v_month_paisa,
            'sort', 900));
        END IF;
      END IF;
      SELECT coalesce(sum((l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months), 0)
      INTO v_subtotal FROM jsonb_array_elements(v_lines) l;
      v_discount := CASE WHEN v_months = 12
                         THEN round(v_subtotal * c.yearly_discount_percent / 100.0)::bigint
                         ELSE 0 END;
      v_total := v_subtotal - v_discount;
      IF v_reason IS NOT NULL THEN
        NULL; -- noPackage (2c): nothing to bill it by
      ELSIF v_total <= 0 THEN
        v_reason := 'free';
      ELSIF v_subtotal > 2147483647 THEN
        v_reason := 'tooLarge'; -- a mistyped price: skip it, the others still get theirs
      END IF;
    END IF;
    IF v_reason IS NOT NULL THEN
      v_skipped := jsonb_set(v_skipped, ARRAY[v_reason],
                             to_jsonb(coalesce((v_skipped->>v_reason)::int, 0) + 1));
      CONTINUE;
    END IF;

    v_issued := coalesce(p_issued_on, (now() AT TIME ZONE c.timezone)::date);
    v_invoice := NULL;
    INSERT INTO public.platform_invoices (id, tenant_id, period_start, period_end, cycle,
                                          issued_on, due_on, total_paisa)
    VALUES (gen_random_uuid(), c.id, v_period,
            v_end, c.cycle,
            v_issued, v_issued + c.due_days, v_total)
    ON CONFLICT (tenant_id, period_start) WHERE status <> 'VOID' DO NOTHING
    RETURNING id INTO v_invoice;
    IF v_invoice IS NULL THEN -- issued meanwhile by another admin
      v_skipped := jsonb_set(v_skipped, ARRAY['exists'],
                             to_jsonb(coalesce((v_skipped->>'exists')::int, 0) + 1));
      CONTINUE;
    END IF;
    -- A PACKAGE line keeps the count that picked its band (`students`) and names its package and
    -- band; every other line as in 2b.
    INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, module_key,
                                               active_students, unit_paisa, months, amount_paisa,
                                               sort_order, package_name_bn, package_name_en,
                                               band_from_students, band_to_students)
    SELECT gen_random_uuid(), c.id, v_invoice, (l->>'kind')::public.invoice_line_kind,
           (l->>'module')::public.module_key,
           coalesce((l->>'active')::int, (l->>'students')::int), (l->>'unit')::int, v_months,
           ((l->>'unit')::bigint * coalesce((l->>'active')::bigint, 1) * v_months)::int,
           (l->>'sort')::int, l->>'nameBn', l->>'nameEn', (l->>'from')::int, (l->>'to')::int
    FROM jsonb_array_elements(v_lines) l;
    IF v_discount > 0 THEN
      INSERT INTO public.platform_invoice_lines (id, tenant_id, invoice_id, kind, active_students,
                                                 unit_paisa, months, amount_paisa, sort_order)
      VALUES (gen_random_uuid(), c.id, v_invoice, 'DISCOUNT', NULL, 0, 12, -v_discount, 901);
    END IF;
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INVOICE_ISSUE', c.id, 'platform_invoice',
            v_invoice::text,
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'activeStudents', v_active), p_ip);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'platform_invoice', v_invoice, 'CREATE',
            jsonb_build_object('periodStart', v_period, 'totalPaisa', v_total,
                               'issuedOn', v_issued, 'via', 'platform',
                               'platformAdminId', v_admin));
    v_created := v_created + 1;
  END LOOP;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, details, ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'INVOICES_GENERATE', 'platform_invoice',
          jsonb_build_object('month', v_period, 'issuedOn', p_issued_on, 'created', v_created,
                             'skipped', v_skipped), p_ip);
  RETURN jsonb_build_object('created', v_created, 'skipped', v_skipped);
END $$;

RESET ROLE;
