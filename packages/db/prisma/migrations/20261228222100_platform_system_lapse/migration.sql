-- The trial lapse (self-serve step 4a, docs/plans/self-serve-saas.md → "Part 3 as built: the
-- trial lapse (4a)", SS-4a.1 to SS-4a.8; Tier C). The functions; the columns are
-- 20261228222051_trial_lapse_columns.
--   * platform_system_lapse() (SS-4a.4): new. No parameters and no session: every self-serve
--     institute in TRIAL whose trial_ends_on is before its own today and that has no open exit
--     gets a TRIAL_LAPSED exit (no requester; access ends on the run's day, which is the day
--     after the trial's end, or later after a missed run; export 30 days after; deletable from
--     that day), audited as SYSTEM with cause TRIAL_LAPSED in the platform log and in the
--     institute's own. A definer owned by jantrik_platform, EXECUTE for jantrik_platform_app
--     only, granted before OWNER TO, pinned; READ COMMITTED only. The move to read-only is the
--     API's existing one: the job makes it for every open TRIAL_LAPSED exit not yet read-only
--     that the function returns (`pending`: those lapsed now and any whose move an earlier run
--     did not make).
--   * platform_set_trial_settings(p_days, p_cap, p_ip) (SS-4a.2): new, audited SETTINGS_TRIAL.
--   * platform_get_settings: + trialDays, trialSmsDailyCap. platform_get_institute: + origin
--     (word for word 20261228135700's otherwise; diff them as the header of 20261228164400 shows).
--   * platform_list_institutes (SS-4a.8): + p_self_serve (ALL, TRIAL, LAPSED, PAST_DELETE) as a
--     last parameter with a default, so the previous release's eight-argument call still resolves;
--     + origin and the open exit's kind and delete date in each row. Otherwise word for word
--     20261023000000's.
--   * platform_institute_exits (SS-4a.3): the requester by a LEFT JOIN (a system exit has none) and
--     the kind. auth_my_institute_exit: + kind (the owners' notice and strip), same rows.

-- ─────────────────────────── The lapse (SS-4a.4) ───────────────────────────
-- Takes nothing from the caller: which institutes, the dates, the reason and the audit are all
-- read or fixed here. A quick look first, with no lock: only a self-serve TRIAL institute past
-- its trial with no open exit is a candidate, so no other institute is ever locked (a
-- platform-created one, any other status, no trial end, an open exit). Each candidate's row is
-- locked as platform_record_exit and a plan save lock it, then read again in a separate
-- statement: at READ COMMITTED that read sees what was committed while it waited (a moved trial
-- end, an exit, a status change), which a read in the locking statement would not (step 3's
-- lesson). "Today" is the institute's own day (its time zone), as the exit dates count it.
-- The exit meets platform_record_exit's rules: TRIAL only; one open exit (the partial unique
-- index; the lock keeps another from being recorded meanwhile); access ends today, the run's day
-- (the day after the trial's end, or later after a missed run: never in the past); export 30
-- days after access (SS-10, tenant_exits_export_window); delete_after the same day
-- (tenant_exits_delete_after, as platform_record_exit defaults it). Idempotent: the exit is open,
-- so a second run lapses nothing new.
-- Then every open TRIAL_LAPSED exit whose move to read-only has not happened, those lapsed now
-- among them (the review of #213, SF1): the move is the API's, after this commits, so a worker
-- that stops after the commit, or a move that fails, would otherwise leave the institute in
-- TRIAL with its access ended until a member's next sign-in (a later run does not lapse it
-- again: its exit is open). It is read as the move decides (auth_archive_due_exit, InstituteExitService.archiveIfDue): the exit
-- open (not cancelled, not purged) and archived_at not set, the institute in TRIAL, ACTIVE or
-- SUSPENDED, its access ended by its own today. A plain read with no lock: the move locks the
-- institute and checks it all again.
-- Returns {"lapsed": [{"tenantId", "accessEndsOn"}], "pending": [{"tenantId", "accessEndsOn"}]}.
CREATE FUNCTION platform_system_lapse() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  c record;
  v_today date;
  v_access date;
  v_export date;
  v_reason text;
  v_id uuid;
  v_lapsed jsonb := '[]'::jsonb;
  v_pending jsonb;
BEGIN
  -- READ COMMITTED only, as the billing helper (SS-3.2): it locks, then reads. The API's
  -- transactions are READ COMMITTED and check it first.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'PLATFORM_READ_COMMITTED: trials are lapsed under READ COMMITTED only';
  END IF;
  FOR r IN
    SELECT t.id
    FROM public.tenants t
    JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE t.origin = 'SELF_SERVE' AND t.status = 'TRIAL'
      AND s.trial_ends_on < (now() AT TIME ZONE t.timezone)::date
      AND NOT EXISTS (SELECT 1 FROM public.tenant_exits e
                      WHERE e.institute_id = t.id AND e.cancelled_at IS NULL)
    ORDER BY t.created_at, t.id
  LOOP
    PERFORM 1 FROM public.tenants t WHERE t.id = r.id FOR NO KEY UPDATE;
    SELECT t.id, t.origin, t.status, t.timezone, s.trial_ends_on
    INTO c
    FROM public.tenants t
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    WHERE t.id = r.id;
    v_today := (now() AT TIME ZONE c.timezone)::date;
    IF c.origin IS DISTINCT FROM 'SELF_SERVE' OR c.status IS DISTINCT FROM 'TRIAL'
       OR c.trial_ends_on IS NULL OR c.trial_ends_on >= v_today
       OR EXISTS (SELECT 1 FROM public.tenant_exits e
                  WHERE e.institute_id = c.id AND e.cancelled_at IS NULL) THEN
      CONTINUE; -- changed while it waited for the lock
    END IF;
    v_access := v_today; -- the run's day, after trial_ends_on (checked above)
    v_export := v_access + 30;
    v_reason := format('The free trial ended on %s.', to_char(c.trial_ends_on, 'YYYY-MM-DD'));
    v_id := gen_random_uuid();
    INSERT INTO public.tenant_exits (id, institute_id, requested_at, requested_by, kind, reason,
                                     access_ends_on, export_until, delete_after, created_at,
                                     updated_at)
    VALUES (v_id, c.id, now(), NULL, 'TRIAL_LAPSED', v_reason, v_access, v_export, v_export,
            now(), now());
    -- As an admin's exit (platform_record_exit), with the actor SYSTEM and its cause.
    INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, target_tenant_id, entity,
                                            entity_id, details, ip)
    VALUES (gen_random_uuid(), NULL, 'SYSTEM', 'INSTITUTE_EXIT_RECORDED', c.id, 'tenant_exit',
            v_id::text,
            jsonb_build_object('cause', 'TRIAL_LAPSED', 'kind', 'TRIAL_LAPSED',
                               'reason', v_reason, 'status', c.status,
                               'trialEndsOn', c.trial_ends_on, 'accessEndsOn', v_access,
                               'exportUntil', v_export, 'deleteAfter', v_export), NULL);
    INSERT INTO public.audit_logs (id, tenant_id, actor_user_id, entity, entity_id, action,
                                   old_values, new_values)
    VALUES (gen_random_uuid(), c.id, NULL, 'tenant_exit', v_id, 'CREATE', NULL,
            jsonb_build_object('kind', 'TRIAL_LAPSED', 'trialEndsOn', c.trial_ends_on,
                               'accessEndsOn', v_access, 'exportUntil', v_export,
                               'deleteAfter', v_export, 'reason', v_reason, 'via', 'system'));
    v_lapsed := v_lapsed || jsonb_build_array(jsonb_build_object('tenantId', c.id,
                                                                 'accessEndsOn', v_access));
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('tenantId', t.id, 'accessEndsOn', e.access_ends_on)
                            ORDER BY t.created_at, t.id), '[]'::jsonb)
  INTO v_pending
  FROM public.tenant_exits e
  JOIN public.tenants t ON t.id = e.institute_id
  WHERE e.kind = 'TRIAL_LAPSED' AND e.cancelled_at IS NULL AND e.deleted_at IS NULL
    AND e.archived_at IS NULL AND t.status IN ('TRIAL', 'ACTIVE', 'SUSPENDED')
    AND e.access_ends_on <= (now() AT TIME ZONE t.timezone)::date;
  RETURN jsonb_build_object('lapsed', v_lapsed, 'pending', v_pending);
END $$;

REVOKE ALL ON FUNCTION platform_system_lapse() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_system_lapse() TO jantrik_platform_app;
ALTER FUNCTION platform_system_lapse() OWNER TO jantrik_platform;

-- ─────────────────────────── The trial settings (SS-4a.2) ───────────────────────────
-- A self-serve trial's length (7 to 60 days, SS-7) and its SMS a day (0 to 100, SS-8), set
-- together, audited as the other settings (both before and after). Nothing reads them until
-- step 6's sign-up. The settings row's "last changed" stays the SMS rate's and the minimum's (the
-- audit log has this one's), as for the billing models.
CREATE FUNCTION platform_set_trial_settings(p_days int, p_cap int, p_ip text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
  v_days int;
  v_cap int;
BEGIN
  IF p_days IS NULL OR p_days < 7 OR p_days > 60 OR p_cap IS NULL OR p_cap < 0 OR p_cap > 100 THEN
    RAISE EXCEPTION 'PLATFORM_BAD_TRIAL_SETTINGS';
  END IF;
  SELECT trial_days, trial_sms_daily_cap INTO v_days, v_cap
  FROM public.platform_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLATFORM_SETTINGS_MISSING'; END IF;
  UPDATE public.platform_settings SET trial_days = p_days, trial_sms_daily_cap = p_cap
  WHERE id = 1;
  INSERT INTO public.platform_audit_logs (id, admin_id, actor, action, entity, entity_id, details,
                                          ip)
  VALUES (gen_random_uuid(), v_admin, 'ADMIN', 'SETTINGS_TRIAL', 'platform_settings', '1',
          jsonb_build_object('from', jsonb_build_object('trialDays', v_days,
                                                        'trialSmsDailyCap', v_cap),
                             'to', jsonb_build_object('trialDays', p_days,
                                                      'trialSmsDailyCap', p_cap)), p_ip);
END $$;

REVOKE ALL ON FUNCTION platform_set_trial_settings(int, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_set_trial_settings(int, int, text) TO jantrik_platform_app;
ALTER FUNCTION platform_set_trial_settings(int, int, text) OWNER TO jantrik_platform;

-- ─────────────────────────── The institute list (SS-4a.8) ───────────────────────────
-- A new signature: dropped by its owner, made again with p_self_serve last and a default (an
-- eight-argument call, the previous release's, resolves to it).
SET ROLE jantrik_platform;
DROP FUNCTION platform_list_institutes(text, text, text, text, boolean, boolean, integer, integer);
RESET ROLE;

-- One page of institutes, newest first, with the owner, two counts, what is overdue, how it came
-- to Jantrik and its open exit. `p_search` matches the name or slug (LIKE wildcards in it are
-- literal). `p_self_serve` (SS-4a.8): ALL, self-serve institutes; TRIAL, those in trial; LAPSED,
-- those with an open TRIAL_LAPSED exit; PAST_DELETE, those whose lapse's delete_after is before
-- their today (the purge may run, by an admin's command only: X-F); any other value, none.
-- `total` is the count before paging.
CREATE FUNCTION platform_list_institutes(p_search text, p_type text, p_status text, p_plan text,
                                         p_trial_ended boolean, p_overdue boolean, p_offset int,
                                         p_limit int, p_self_serve text DEFAULT NULL)
RETURNS TABLE (id uuid, name text, slug text, type_key text, type_name_bn text, type_name_en text,
               status text, plan_name text, trial_ends_on date, created_at timestamptz,
               owner_name text, owner_name_bn text, owner_phone text, owner_status text,
               owner_invited_at timestamptz, active_students bigint, sms_this_month bigint,
               overdue_count bigint, overdue_paisa bigint, total bigint, origin text,
               exit_kind text, exit_delete_after date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH q AS (
    SELECT CASE WHEN nullif(btrim(p_search), '') IS NULL THEN NULL
                ELSE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%'
           END AS pattern
  ), page AS (
    SELECT t.id, t.name, t.slug, it.key AS type_key, it.name_bn AS type_name_bn,
           it.name_en AS type_name_en, t.status::text AS status, s.plan_name, s.trial_ends_on,
           t.created_at, t.timezone, t.origin::text AS origin, x.kind::text AS exit_kind,
           x.delete_after AS exit_delete_after, count(*) OVER () AS total
    FROM public.tenants t
    JOIN public.institute_types it ON it.id = t.institute_type_id
    LEFT JOIN public.tenant_subscriptions s ON s.tenant_id = t.id
    -- The open exit (at most one: tenant_exits_one_open), not purged.
    LEFT JOIN public.tenant_exits x
      ON x.institute_id = t.id AND x.cancelled_at IS NULL AND x.deleted_at IS NULL
    CROSS JOIN q
    WHERE public.app_current_platform_admin_id() IS NOT NULL
      AND (q.pattern IS NULL OR t.name ILIKE q.pattern OR t.slug ILIKE q.pattern)
      AND (p_type IS NULL OR it.key = p_type)
      AND (p_status IS NULL OR t.status::text = p_status)
      AND (p_plan IS NULL OR s.plan_name = p_plan)
      AND (NOT coalesce(p_trial_ended, false)
           OR (t.status = 'TRIAL' AND s.trial_ends_on < (now() AT TIME ZONE t.timezone)::date))
      AND (NOT coalesce(p_overdue, false)
           OR EXISTS (SELECT 1 FROM public.platform_invoices i
                      WHERE i.tenant_id = t.id AND i.status = 'ISSUED'
                        AND i.due_on < (now() AT TIME ZONE t.timezone)::date))
      AND (p_self_serve IS NULL
           OR (t.origin = 'SELF_SERVE'
               AND CASE p_self_serve
                     WHEN 'ALL' THEN true
                     WHEN 'TRIAL' THEN t.status = 'TRIAL'
                     WHEN 'LAPSED' THEN x.kind IS NOT DISTINCT FROM 'TRIAL_LAPSED'
                     WHEN 'PAST_DELETE' THEN x.kind IS NOT DISTINCT FROM 'TRIAL_LAPSED'
                       AND x.delete_after < (now() AT TIME ZONE t.timezone)::date
                     ELSE false
                   END))
    ORDER BY t.created_at DESC, t.id DESC
    OFFSET greatest(coalesce(p_offset, 0), 0)
    LIMIT least(greatest(coalesce(p_limit, 25), 1), 100)
  )
  SELECT p.id, p.name, p.slug, p.type_key, p.type_name_bn, p.type_name_en, p.status, p.plan_name,
         p.trial_ends_on, p.created_at, o.name, o.name_bn, o.phone, o.status, o.invited_at,
         (SELECT count(*) FROM public.students st
          WHERE st.tenant_id = p.id AND st.status = 'ACTIVE' AND st.deleted_at IS NULL),
         (SELECT count(*) FROM public.sms_logs l
          WHERE l.tenant_id = p.id AND l.status IN ('QUEUED', 'SENT')
            AND l.local_date >= date_trunc('month', now() AT TIME ZONE p.timezone)::date),
         b.overdue_count, b.overdue_paisa,
         p.total, p.origin, p.exit_kind, p.exit_delete_after
  FROM page p
  LEFT JOIN LATERAL (
    -- The owner shown: an active one first, else the latest invitation.
    SELECT sp.name, sp.name_bn, sp.phone, m.status::text AS status, m.invited_at
    FROM public.memberships m
    LEFT JOIN public.staff_profiles sp ON sp.tenant_id = m.tenant_id AND sp.user_id = m.user_id
    WHERE m.tenant_id = p.id AND m.role = 'OWNER'
    ORDER BY (m.status = 'ACTIVE') DESC, m.invited_at DESC NULLS LAST, m.created_at
    LIMIT 1
  ) o ON true
  CROSS JOIN LATERAL (
    SELECT count(*) AS overdue_count, coalesce(sum(i.total_paisa - i.paid_paisa), 0) AS overdue_paisa
    FROM public.platform_invoices i
    WHERE i.tenant_id = p.id AND i.status = 'ISSUED'
      AND i.due_on < (now() AT TIME ZONE p.timezone)::date
  ) b
  ORDER BY p.created_at DESC, p.id DESC
$$;

REVOKE ALL ON FUNCTION platform_list_institutes(text, text, text, text, boolean, boolean, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_list_institutes(text, text, text, text, boolean, boolean, integer, integer, text)
  TO jantrik_platform_app;
ALTER FUNCTION platform_list_institutes(text, text, text, text, boolean, boolean, integer, integer, text)
  OWNER TO jantrik_platform;

-- ─────────────────────────── The owners' notice (SS-4a.3) ───────────────────────────
-- + the kind (a system exit's wording on the owners' notice and strip); the same rows and dates,
-- never the reason or who recorded it. A new result: dropped by its owner, made again with the
-- same grant and owner (as 20261130210200 made it). The API names the columns it reads, so a
-- caller of the previous release reads the same four.
SET ROLE jantrik_auth;
DROP FUNCTION auth_my_institute_exit();
RESET ROLE;
CREATE FUNCTION auth_my_institute_exit()
  RETURNS TABLE (access_ends_on date, export_until date, delete_after date,
                 archived_at timestamptz, kind text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT e.access_ends_on, e.export_until, e.delete_after, e.archived_at, e.kind::text
    FROM public.tenant_exits e
    WHERE e.institute_id = (SELECT public.app_current_tenant_id())
      AND e.cancelled_at IS NULL AND e.deleted_at IS NULL
  $$;
REVOKE ALL ON FUNCTION auth_my_institute_exit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_my_institute_exit() TO jantrik_app;
ALTER FUNCTION auth_my_institute_exit() OWNER TO jantrik_auth;

-- ─────────────────────────── Replaced in place by their owner ───────────────────────────
-- (grants and settings are kept)
SET ROLE jantrik_platform;

-- The institute's exits, newest first (at most 10): dates, state, who and why. A system exit
-- (SS-4a.3) has no requester (`requestedBy` null) and says its kind.
CREATE OR REPLACE FUNCTION platform_institute_exits(p_tenant_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin uuid := public.app_current_platform_admin_id();
BEGIN
  PERFORM v_admin;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', e.id, 'kind', e.kind, 'requestedAt', e.requested_at,
             'requestedBy', e.requested_by_name,
             'reason', e.reason, 'accessEndsOn', e.access_ends_on,
             'exportUntil', e.export_until, 'deleteAfter', e.delete_after,
             'archivedAt', e.archived_at, 'previousStatus', e.previous_status,
             'cancelledAt', e.cancelled_at, 'cancelledBy', e.cancelled_by_name,
             'cancelReason', e.cancel_reason, 'deletedAt', e.deleted_at)
           ORDER BY e.requested_at DESC)
    FROM (SELECT x.*, r.name AS requested_by_name, c.name AS cancelled_by_name
          FROM public.tenant_exits x
          LEFT JOIN public.platform_admins r ON r.id = x.requested_by
          LEFT JOIN public.platform_admins c ON c.id = x.cancelled_by
          WHERE x.institute_id = p_tenant_id
          ORDER BY x.requested_at DESC LIMIT 10) e), '[]'::jsonb);
END $$;

-- The settings: the SMS rate, the list's monthly minimum, which billing models an owner may choose
-- (2c), the trial's length and SMS a day (4a), who changed the row last and when, and the list
-- price of every module in module_key's order (CORE first; a missing row: 0, never changed). A
-- price no admin has changed has no time either (the migration's own is not one).
CREATE OR REPLACE FUNCTION platform_get_settings() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'smsCostPerSegmentPaisa', s.sms_cost_per_segment_paisa,
    'monthlyMinimumPaisa', s.monthly_minimum_paisa,
    'billingModels', s.billing_models,
    'trialDays', s.trial_days,
    'trialSmsDailyCap', s.trial_sms_daily_cap,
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

-- One institute: metadata (+ how it came to Jantrik, SS-4a.1), modules, plan and limits, billing,
-- owners, counts. Raises PLATFORM_NOT_FOUND. Word for word 20261228135700's but `origin`.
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
    'origin', t.origin,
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

RESET ROLE;
