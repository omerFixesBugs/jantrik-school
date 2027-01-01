import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/index.js';
import { appClient, ownerClient, tenantTableNames } from './helpers.js';

// Guards against a future table being added without RLS. See docs/database.md.
describe('schema safety net', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it('finds all Phase 1 tenant tables', async () => {
    const tables = await tenantTableNames(app);
    expect(tables).toEqual(
      expect.arrayContaining([
        'tenants',
        'students',
        'shifts',
        'enrolments',
        'audit_logs',
        'student_settings',
        'student_code_counters',
        'retired_student_codes',
        'student_imports',
        'staff_profiles',
        'tenant_subscriptions',
        // Self-serve step 2b (SS-2b.3): the institute's own price of each module.
        'tenant_module_prices',
        // Self-serve step 2c (SS-2c.4): the institute's copy of its package's bands.
        'tenant_package_bands',
        // Self-serve step 5a (SS-5a.14): the history of its priced setting (charging by days),
        // and its billing ledger (the security review of #215).
        'tenant_billing_settings',
        'tenant_billing_periods',
        // Self-serve step 5a-2 (SS-5a2.1): each day's active students (the daily average).
        'tenant_student_days',
        // Self-serve step 5a-3 (SS-5a3.4): a yearly plan's months, each topped up once.
        'tenant_billing_year_months',
        'platform_invoices',
        'platform_invoice_lines',
        'platform_payments',
        // Self-serve step 5b (SS-5b.2): an owner's bKash payment claim, checked by hand.
        'platform_payment_claims',
        'onboarding_progress',
        // Phase 2 item 1: the setup checklist's hidden flag and the module trial requests.
        'setup_checklist_states',
        'module_trial_requests',
        // Phase 2 item 3: the admission CRM.
        'admission_lead_sources',
        'admission_leads',
        'admission_lead_activities',
        // Phase 2 item 4: the library.
        'library_settings',
        'library_categories',
        'library_keepers',
        'library_titles',
        'library_copies',
        'library_loans',
        // Phase 2 item 5: transport.
        'transport_vehicles',
        'transport_routes',
        'transport_stops',
        'transport_assignments',
        // Phase 2 item 6: the asset register.
        'asset_settings',
        'asset_categories',
        'asset_locations',
        'assets',
        'asset_log_entries',
        // Phase 2 item 7b: support tickets (Tier C).
        'support_tickets',
        'support_ticket_messages',
        // The owner's decision of 20 Dec 2026: screenshots on a ticket (Tier C).
        'support_ticket_screenshots',
        // Phase 2 item 7a: the recycle bin.
        'recycle_bin_items',
        'appearance_settings',
        'fee_settings',
        'fee_heads',
        'fee_terms',
        'fee_amounts',
        'fee_concessions',
        'fee_sibling_groups',
        'fee_sibling_members',
        'fee_dues',
        'fee_fine_waivers',
        'fee_receipt_counters',
        'fee_payments',
        'fee_payment_allocations',
        'fee_mobile_accounts',
        'fee_mobile_submissions',
        'fee_mobile_submission_dues',
        'subject_components',
        'subject_pass_groups',
        'section_subject_teachers',
        'student_subject_choices',
        'exam_rooms',
        // Workload item 10a: the report card comment bank.
        'exam_remark_snippets',
        // Phase 2 item 2a: the question bank.
        'question_chapters',
        'questions',
        // Phase 2 item 2b: question papers.
        'question_papers',
        'question_paper_items',
        'question_paper_sets',
        // Exam tools part 3a: OMR keys and the answers confirmed into the marks.
        'omr_keys',
        'omr_scans',
        'exams',
        'exam_classes',
        'exam_subjects',
        'exam_subject_components',
        'exam_subject_pass_groups',
        'exam_candidates',
        // Workload item 9: the invigilation roster.
        'exam_invigilations',
        'exam_mark_sheets',
        'exam_marks',
        'exam_results',
        'attendance_devices',
        'device_people',
        'device_commands',
        'device_punches',
        'device_source_ips',
        'device_log_imports',
        // Phase 2 item 9b-1: RFID cards.
        'person_cards',
        // Phase 2 item 9c: a kiosk's own login (a tablet without a person).
        'kiosk_credentials',
        // Item 8c: the institute website.
        'website_settings',
        'website_pages',
        'website_posts',
        'website_gallery_items',
        'website_people',
        'website_own_pages',
        'website_publications',
        'staff_attendance_days',
        'stored_files',
        'stored_file_usage',
        'institute_profiles',
        'admission_cycles',
        'admission_cycle_classes',
        'admission_applications',
        'admission_application_photos',
        'admission_counters',
        'promotion_runs',
        'promotion_run_students',
        'notices',
        'notice_targets',
        'notice_reads',
        'sms_broadcasts',
        'sms_broadcast_targets',
        'payment_gateway_accounts',
        'payment_intents',
        'payment_intent_dues',
        'payment_gateway_events',
        'payment_signal_reviews',
        'document_templates',
        'document_template_versions',
        'document_template_assets',
        'hifz_lessons',
        'hifz_para_status',
        // Madrasa pack 1c (docs/calendar.md).
        'calendar_settings',
        // Build program item 1 (docs/plans/qawmi-structure.md).
        'departments',
        'academic_year_settings',
        // Build program item 2 (docs/lesson-evaluation.md).
        'subject_books',
        'lesson_evaluations',
        // Build program item 3 (docs/accounts.md).
        'accounts_settings',
        'account_groups',
        'accounts',
        'account_funds',
        'voucher_counters',
        'vouchers',
        'voucher_lines',
        // Build program item 4 (docs/payroll.md).
        'payroll_settings',
        'payroll_components',
        'payroll_employees',
        'payroll_structures',
        'payroll_structure_lines',
        'payroll_runs',
        'payroll_payslips',
        'payroll_payslip_lines',
        'payroll_number_counters',
        'payroll_advances',
        'payroll_payouts',
        'payroll_advance_repayments',
        'accounts_postings',
        'accounts_posting_maps',
        // Build program item 5 (docs/plans/hifz-register.md).
        'hifz_lesson_prompts',
        'hifz_tilawat_records',
        'hifz_shabina_weeks',
        'hifz_settings',
        // Build program item 7 (docs/plans/board-registration.md).
        'exam_boards',
        'exam_board_marhalas',
        'board_exam_years',
        'board_registration_lists',
        'board_candidates',
        // Build program item 8 (docs/plans/bazar-ledger.md).
        'bazar_entries',
        'bazar_entry_photos',
        // Build program item 9 (docs/plans/class-routine.md).
        'class_rooms',
        'routine_versions',
        'routine_periods',
        'routine_entries',
        // Workload item 8: substitute teachers.
        'routine_substitutions',
        // Build program item 10a (docs/plans/staff-leave.md).
        'staff_leave_types',
        'staff_leave_applications',
        // Build program item 10b (docs/plans/homework-diary-hw1.md).
        'diary_entries',
        // Diary item 11, DI-1 (docs/plans/diary-item-11.md).
        'diary_entry_images',
        'diary_check_sheets',
        'diary_checks',
        // DI-3a: the evening SMS setting.
        'diary_settings',
        // DI-3b: the evening SMS runs.
        'diary_digest_runs',
        // DI-3c: who has seen which entry (the unread count).
        'diary_reads',
        // Flexible assessment FA1b, FA2a, FA3a and FA3b (docs/plans/flexible-assessment.md).
        'assessment_schemes',
        'assessment_scheme_assignments',
        'assessments',
        'assessment_marks',
        'assessment_scheme_uses',
        'assessment_scheme_overrides',
        // Madrasa pack 2a (docs/donations.md).
        'donation_funds',
        'donors',
        'donation_receipt_counters',
        'donations',
        'fund_disbursements',
        'fund_transfers',
        // Build program item 6 (docs/donations.md → Monthly chanda).
        'donation_collectors',
        'donor_pledges',
        'donor_pledge_terms',
        'donor_pledge_allocations',
        'donation_receipt_books',
        'donation_book_issues',
        'donation_book_leaves',
        'donation_chanda_requests',
        // Madrasa pack 2b (docs/boarding.md).
        'boarding_rooms',
        'boarding_allotments',
        'meal_plans',
        'meal_plan_members',
        'meal_absences',
        'issued_documents',
        'document_requests',
        'document_request_fees',
        'document_serial_counters',
        'institute_exports',
      ]),
    );
    expect(tables.length).toBeGreaterThanOrEqual(18);
  });

  it('every tenant table has RLS enabled + forced and a tenant_isolation policy', async () => {
    const rows = await app.$queryRaw<
      { table: string; enabled: boolean; forced: boolean; policy: boolean }[]
    >`
      SELECT c.relname AS table,
             c.relrowsecurity AS enabled,
             c.relforcerowsecurity AS forced,
             EXISTS (SELECT 1 FROM pg_policy p
                     WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS policy
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relname = ANY(${await tenantTableNames(app)})`;

    const bad = rows.filter((r) => !r.enabled || !r.forced || !r.policy);
    expect(bad).toEqual([]);
  });

  it('every tenant_id column is NOT NULL and leads an index', async () => {
    const rows = await app.$queryRaw<{ table: string; not_null: boolean; indexed: boolean }[]>`
      SELECT c.relname AS table,
             a.attnotnull AS not_null,
             EXISTS (SELECT 1 FROM pg_index i
                     WHERE i.indrelid = c.oid AND i.indkey[0] = a.attnum) AS indexed
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`;

    expect(rows.length).toBeGreaterThanOrEqual(17);
    expect(rows.filter((r) => !r.not_null || !r.indexed)).toEqual([]);
  });

  it('the app role cannot bypass RLS and owns nothing', async () => {
    const [role] = await app.$queryRaw<
      { name: string; superuser: boolean; bypassrls: boolean; owned: bigint }[]
    >`
      SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid) AS owned
      FROM pg_roles r WHERE r.rolname = current_user`;

    expect(role).toEqual({ name: 'jantrik_app', superuser: false, bypassrls: false, owned: 0n });
  });

  it('the app role cannot write global templates or rewrite the audit log', async () => {
    await expect(app.$executeRaw`UPDATE institute_types SET name_en = 'x'`).rejects.toThrow(
      /permission denied/i,
    );
    // Document presets (sprint 1 P8): global, seeded by Jantrik, read by every institute.
    await expect(
      app.$executeRaw`UPDATE document_template_presets SET name_en = 'x'`,
    ).rejects.toThrow(/permission denied/i);
    await expect(app.$executeRaw`DELETE FROM document_template_presets`).rejects.toThrow(
      /permission denied/i,
    );
    await expect(app.$executeRaw`DELETE FROM audit_logs`).rejects.toThrow(/permission denied/i);
    await expect(app.$executeRaw`UPDATE audit_logs SET entity = 'x'`).rejects.toThrow(
      /permission denied/i,
    );
  });

  // P1-J: every definer function a runtime login may run whose owner can read
  // users.password_hash ("login: function"). Each was checked to return nothing of the hash.
  const PASSWORD_READING_OWNER_FUNCTIONS = [
    'jantrik_app: app_context_key_id', // a one-way fingerprint of the context key (P1-J8)
    'jantrik_app: app_find_or_create_user', // the id only
    'jantrik_app: app_verified_context', // the caller's own verified institute and person (P1-J8)
    // The move to read-only (X2.2): a flag and the revoked sessions' ids.
    'jantrik_app: auth_archive_due_exit',
    'jantrik_app: auth_find_refresh_token', // the token's session and user ids
    'jantrik_app: auth_find_user_for_login', // id, name, locale
    'jantrik_app: auth_list_my_memberships', // memberships of the verified person
    'jantrik_app: auth_my_institute_exit', // the context institute's open exit: its dates (X2.1)
    'jantrik_app: auth_my_password_is_set', // a boolean for the verified person (P1-J2)
    // The verified person's institutes with an exit not yet read-only: ids, a date, a zone (X2.2).
    'jantrik_app: auth_my_pending_exits',
    'jantrik_app: auth_resolve_tenant', // the institute of a slug
    // Self-serve step 5a (SS-5a.10): the subscription's state, billing start and two flags, of the
    // context's institute (the writes are billing_apply_subscription's, jantrik_platform's).
    'jantrik_app: billing_subscribe',
    // Log retention (X3): counts of rows removed, and the institutes' ids (outside any context).
    'jantrik_app: retention_audit_delete',
    'jantrik_app: retention_institutes',
    'jantrik_app: retention_sms_delete',
    'jantrik_app: retention_sms_redact',
    // Self-serve step 4b (SS-4b.6): the module switched, of the context's institute.
    'jantrik_app: trial_set_module',
    'jantrik_login_app: auth_context_key', // the request context key (P1-J8), not the hash
    'jantrik_login_app: auth_find_user_for_password_login', // the hash: the password login only
  ];
  // Whole-row patterns of a users row (u.*, to_jsonb(u), row_to_json(u), ...) in a function body.
  const WHOLE_ROW_SQL = String.raw`\mu\.\*|\m(to_jsonb|to_json|row_to_json|jsonb_build_object|json_build_object|hstore)\s*\(\s*u\M`;

  // SECURITY DEFINER functions see past RLS, so they must never trust a caller-supplied
  // tenant: scope comes only from app_current_tenant_id() / app_current_user_id().
  // Exceptions: lookups that by design run before any tenant or user is known (login).
  const PRE_CONTEXT_AUTH_LOOKUPS = [
    'auth_find_user_for_login',
    'auth_find_user_for_password_login',
    'auth_resolve_tenant',
    'auth_find_refresh_token',
  ];

  // A SECURITY DEFINER function runs with its owner's rights. Without an explicit search_path, or
  // with pg_temp not last, a caller's temporary table (or function) named like a real one would be
  // found first and could feed it fake rows (e.g. a fake session). Every one must pin exactly this.
  it('every SECURITY DEFINER function pins search_path with pg_temp last, and PUBLIC cannot run it', async () => {
    const rows = await app.$queryRaw<
      { fn: string; config: string[] | null; public_exec: boolean }[]
    >`
      SELECT p.oid::regprocedure::text AS fn, p.proconfig AS config,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef`;
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const unsafe = rows.filter(
      (r) => !(r.config ?? []).includes('search_path=pg_catalog, public, pg_temp'),
    );
    expect(unsafe.map((r) => r.fn)).toEqual([]);
    expect(rows.filter((r) => r.public_exec).map((r) => r.fn)).toEqual([]);
  });

  // Platform functions (Jantrik's own admins) are checked separately below: they may take an
  // institute id, because they only ever run for a live platform session.
  const isPlatform = (fn: string) =>
    fn.startsWith('platform_') || fn === 'app_current_platform_admin_id';
  // So are the device receiver's: no context at all, scoped by the device's serial number.
  const isIngest = (fn: string) => fn.startsWith('ingest_');
  // And the request context itself (P1-J8): the one reader of app.context, and the key's reader
  // for the password-login login.
  const isContext = (fn: string) =>
    ['app_verified_context', 'auth_context_key', 'app_context_key_id'].includes(fn);
  // And the public admission form's (sprint 1 P3b): no context at all, scoped by the slug.
  const isAdmission = (fn: string) => fn.startsWith('admission_');
  // And the gateway signals' (sprint 1 P7a2): before any context, the institute comes from the
  // slug and the intent from its own tran_id inside that institute.
  const isPayments = (fn: string) => fn.startsWith('payment_signal_');
  // And the public document verification (sprint 1 P9a): no context at all; one document by the
  // hash of its unguessable code.
  const isVerify = (fn: string) => fn === 'document_verify';
  // And the log retention's list of institutes (X3): every institute's id but the deleted ones,
  // for the daily job, which then signs each one. It refuses a signed context, but a request can
  // set its own context to the empty one first, so any request could list the ids: accepted, ids
  // only (X3-c, log-retention.test.ts pins it).
  const isRetentionList = (fn: string) => fn === 'retention_institutes';
  // And the student-days trigger's function (self-serve 5a-2, SS-5a2.10; the fourth security scan
  // of 30 Dec 2026): run by students' statement triggers alone (no login may run it), it takes
  // each institute from the statement's rows, which RLS (or a trusted definer) checked as they
  // were written, never from the context, which a writer need not have set. Pinned below. Since
  // 5a-5 (the owner, 31 Dec 2026) the statement triggers add each change to the transaction's
  // tally, and a second, its commit's (billing_student_days_commit, a deferred constraint trigger
  // on the tally), records the count: it takes the institutes from the tally's rows, which only
  // the first wrote. Since the review of #222, round 1 (S1), a third marks in the tally an
  // institute whose origin the transaction changes (billing_tenants_origin_changed, on tenants):
  // its commit records only the level it makes.
  const TRIGGER_DEFINERS = [
    'billing_student_days_commit',
    'billing_students_changed',
    'billing_tenants_origin_changed',
  ];
  const isTriggerDefiner = (fn: string) => TRIGGER_DEFINERS.includes(fn);
  // admission_submit takes a cycle class id: it is checked against the slug's institute inside
  // (another institute's class is CLOSED, admission-functions.test.ts).
  const ADMISSION_UUID_ARGS = ['admission_submit'];
  // The device log import (Tier C, 12 Dec 2026): it takes a device id, checked inside against the
  // signed context's institute (another institute's device is refused, device-log-import.test.ts);
  // the institute and the person come from the context only.
  const IMPORT_UUID_ARGS = ['import_store_punches'];
  // The card-punch kiosk (phase 2 item 9a, Tier C): a kiosk device id, checked inside the same
  // way (an active KIOSK device of the signed context's institute; another institute's is refused,
  // kiosk-punches.test.ts); the institute and the person, or the institute and the kiosk login
  // (9c), come from the context only.
  const KIOSK_UUID_ARGS = ['kiosk_seen', 'kiosk_store_punches'];

  it('no SECURITY DEFINER function takes a tenant id parameter', async () => {
    // Parameters it takes: OUT parameters are results (app_verified_context() returns an
    // institute and a person, it takes none).
    const all = await app.$queryRaw<{ fn: string; args: string }[]>`
      SELECT p.proname AS fn, pg_get_function_arguments(p.oid) AS args
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef`;
    const rows = all
      .filter(
        (r) =>
          !isPlatform(r.fn) &&
          !ADMISSION_UUID_ARGS.includes(r.fn) &&
          !IMPORT_UUID_ARGS.includes(r.fn) &&
          !KIOSK_UUID_ARGS.includes(r.fn),
      )
      .map((r) => ({
        fn: r.fn,
        args: r.args
          .split(',')
          .filter((a) => !/^\s*OUT\s/i.test(a))
          .join(','),
      }));
    expect(rows.length).toBeGreaterThan(0);
    const offenders = rows.filter((r) => /tenant/i.test(r.args) || /\buuid\b/i.test(r.args));
    expect(offenders).toEqual([]);
  });

  it('every SECURITY DEFINER function (except pre-context auth lookups) is scoped by context', async () => {
    const rows = await app.$queryRaw<{ fn: string; scoped: boolean }[]>`
      SELECT p.proname AS fn,
             (p.prosrc LIKE '%app_current_tenant_id()%' OR p.prosrc LIKE '%app_current_user_id()%') AS scoped
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND p.proname <> ALL(${PRE_CONTEXT_AUTH_LOOKUPS})`;
    const scoped = rows.filter(
      (r) =>
        !isPlatform(r.fn) &&
        !isIngest(r.fn) &&
        !isContext(r.fn) &&
        !isAdmission(r.fn) &&
        !isPayments(r.fn) &&
        !isVerify(r.fn) &&
        !isRetentionList(r.fn) &&
        !isTriggerDefiner(r.fn),
    );
    expect(scoped.map((r) => r.fn).sort()).toEqual([
      'app_find_or_create_user',
      'auth_archive_due_exit',
      'auth_list_my_memberships',
      'auth_my_institute_exit',
      'auth_my_password_is_set',
      'auth_my_pending_exits',
      // Self-serve step 5a (SS-5a.10): an owner's subscription (owned by jantrik_auth) and its
      // writes (owned by jantrik_platform, run by billing_subscribe alone): the context's
      // institute and person only.
      'billing_apply_subscription',
      'billing_subscribe',
      // The device log import: the context's institute and person only.
      'import_store_punches',
      // The card-punch kiosk (9a): the context's institute and person only.
      'kiosk_seen',
      'kiosk_store_punches',
      // Log retention (X3): the context's institute only.
      'retention_audit_delete',
      'retention_sms_delete',
      'retention_sms_redact',
      'search_student_ids',
      // Self-serve step 6a (SS-6a.7): the link name a sign-up planned for the context's institute
      // (owned by jantrik_platform, read by the tenants insert policy alone).
      'signup_planned_slug',
      // Self-serve step 4b (SS-4b.6): the platform's audit row of a trial switch (owned by
      // jantrik_platform, run by trial_set_module alone), and the switch: the context's
      // institute and person only.
      'trial_module_platform_audit',
      'trial_set_module',
    ]);
    expect(scoped.filter((r) => !r.scoped)).toEqual([]);
  });

  // P1-J8: the context functions check a signature, so every policy, function and view calls them
  // as a scalar subquery, `(SELECT app_current_tenant_id())`: PostgreSQL then runs them once per
  // statement (an InitPlan) instead of once per row a scan looks at. Column defaults and CHECKs
  // (which cannot hold a subquery) must not call them at all, and nothing but the two functions
  // calls app_verified_context() itself. Spaces, quoted names and a schema prefix are caught too.
  const UNWRAPPED_CONTEXT_CALLS = `
    SELECT 'policy ' || c.relname || '.' || p.polname AS what
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE regexp_replace(coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' ||
                         coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                         $1, '', 'gi') ~* $2
    UNION ALL
    SELECT 'function ' || p.proname
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname NOT IN ('app_current_tenant_id', 'app_current_user_id', 'app_verified_context',
                            'app_current_is_job', 'app_current_kiosk_credential_id')
      AND regexp_replace(p.prosrc, $1, '', 'gi') ~* $2
    UNION ALL
    SELECT 'view ' || v.viewname FROM pg_views v
    WHERE v.schemaname = 'public' AND regexp_replace(v.definition, $1, '', 'gi') ~* $2
    UNION ALL
    SELECT 'default ' || c.relname || '.' || a.attname
    FROM pg_attrdef d JOIN pg_class c ON c.oid = d.adrelid
    JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
    WHERE c.relnamespace = 'public'::regnamespace AND pg_get_expr(d.adbin, d.adrelid) ~* $3
    UNION ALL
    SELECT 'constraint ' || c.relname || '.' || k.conname
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
    WHERE c.relnamespace = 'public'::regnamespace AND k.contype = 'c'
      AND pg_get_constraintdef(k.oid) ~* $3
    ORDER BY 1`;
  // 9c, review of #185: the kind's two accessors too.
  const NAME = String.raw`"?app_current_(tenant_id|user_id|kiosk_credential_id|is_job)"?\s*\(\s*\)`;
  const WRAPPED_CALL = String.raw`\(\s*SELECT\s+("?public"?\.)?${NAME}(\s+AS\s+"?\w+"?)?\s*\)`;
  const BARE_CALL = String.raw`${NAME}|"?app_verified_context"?\s*\(`;
  const ANY_CALL = String.raw`app_current_(tenant_id|user_id|kiosk_credential_id|is_job)|app_verified_context`;
  const unwrappedCalls = (client: PrismaClient) =>
    client.$queryRawUnsafe<{ what: string }[]>(
      UNWRAPPED_CONTEXT_CALLS,
      WRAPPED_CALL,
      BARE_CALL,
      ANY_CALL,
    );

  it('every policy, function and view calls the context functions wrapped, once per statement', async () => {
    expect(await unwrappedCalls(app)).toEqual([]);
  });

  it('the wrapped-call check finds an unwrapped call, in every form and place', async () => {
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: unknown;
    try {
      await owner.$transaction(async (tx) => {
        // Its own table, never a real one: a policy or ALTER TABLE on a real table takes ACCESS
        // EXCLUSIVE on it, queues behind a parallel file's open writer and holds that writer's
        // next statement past its lock_timeout (student-days' twoWriters, review of #218, round 2).
        for (const sql of [
          'CREATE TABLE p1j8_probe_t (tenant_id uuid)',
          `CREATE FUNCTION p1j8_probe() RETURNS uuid LANGUAGE sql AS 'SELECT app_current_tenant_id()'`,
          'CREATE POLICY p1j8_probe ON p1j8_probe_t FOR SELECT USING (tenant_id = app_current_tenant_id())',
          `CREATE FUNCTION p1j8_probe_space() RETURNS uuid LANGUAGE sql AS 'SELECT "app_current_user_id" ( )'`,
          `CREATE FUNCTION p1j8_probe_direct() RETURNS uuid LANGUAGE sql AS 'SELECT (public.app_verified_context()).tenant_id'`,
          'CREATE VIEW p1j8_probe_view AS SELECT tenant_id FROM p1j8_probe_t WHERE tenant_id = app_current_tenant_id()',
          'ALTER TABLE p1j8_probe_t ADD COLUMN p1j8_probe uuid DEFAULT app_current_tenant_id()',
          'ALTER TABLE p1j8_probe_t ADD CONSTRAINT p1j8_probe CHECK (tenant_id = app_current_tenant_id()) NOT VALID',
        ]) {
          await tx.$executeRawUnsafe(sql);
        }
        found = await unwrappedCalls(tx as unknown as PrismaClient);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found).toEqual([
      { what: 'constraint p1j8_probe_t.p1j8_probe' },
      { what: 'default p1j8_probe_t.p1j8_probe' },
      { what: 'function p1j8_probe' },
      { what: 'function p1j8_probe_direct' },
      { what: 'function p1j8_probe_space' },
      { what: 'policy p1j8_probe_t.p1j8_probe' },
      { what: 'view p1j8_probe_view' },
    ]);
  });

  // P1-J: only the password login's own login reads a password hash. jantrik_app may read every
  // other users column, granted one by one: a new column without its GRANT fails here (whole-row
  // reads of users, e.g. the refresh and /me, would otherwise fail at runtime).
  it('the app login reads every users column but password_hash, with no table-level SELECT', async () => {
    const [table] = await app.$queryRaw<{ table_select: boolean }[]>`
      SELECT has_table_privilege('jantrik_app', 'users', 'SELECT') AS table_select`;
    expect(table).toEqual({ table_select: false });
    const columns = await app.$queryRaw<{ col: string; readable: boolean }[]>`
      SELECT a.attname::text AS col,
             has_column_privilege('jantrik_app', 'users', a.attname, 'SELECT') AS readable
      FROM pg_attribute a
      WHERE a.attrelid = 'users'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attname`;
    expect(columns.length).toBeGreaterThanOrEqual(10);
    expect(columns.filter((c) => c.readable !== (c.col !== 'password_hash'))).toEqual([]);
  });

  it('no login role but the owner, and not PUBLIC, may read users.password_hash', async () => {
    const readers = await app.$queryRaw<{ name: string }[]>`
      SELECT r.rolname::text AS name
      FROM pg_roles r
      WHERE r.rolcanlogin AND NOT r.rolsuper
        AND r.oid <> (SELECT relowner FROM pg_class WHERE oid = 'users'::regclass)
        AND has_column_privilege(r.oid, 'users'::regclass, 'password_hash', 'SELECT')
      UNION ALL
      SELECT 'PUBLIC' WHERE has_column_privilege('public', 'users', 'password_hash', 'SELECT')`;
    expect(readers).toEqual([]);
  });

  // Nor through a view: a view runs with its owner's rights (and a whole-row `u.*` view
  // depends on every column), so no view or materialised view may read the hash.
  const VIEWS_READING_HASH = `
    SELECT DISTINCT r.ev_class::regclass::text AS view
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid
    WHERE d.classid = 'pg_rewrite'::regclass
      AND d.refclassid = 'pg_class'::regclass
      AND d.refobjid = 'users'::regclass
      AND d.refobjsubid = (SELECT attnum FROM pg_attribute
                           WHERE attrelid = 'users'::regclass AND attname = 'password_hash')`;

  it('no view or materialised view reads users.password_hash', async () => {
    expect(await app.$queryRawUnsafe(VIEWS_READING_HASH)).toEqual([]);
  });

  it('the view check finds a whole-row view of users', async () => {
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: unknown;
    try {
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('CREATE VIEW p1j_probe AS SELECT u.* FROM users u');
        found = await tx.$queryRawUnsafe(VIEWS_READING_HASH);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found).toEqual([{ view: 'p1j_probe' }]);
  });

  // The hash must not come back through a definer function either. Every function a runtime login
  // may run whose owner can read password_hash is pinned by name: adding one is a deliberate change
  // here, after checking that it returns nothing of the hash.
  const RUNTIME_LOGINS = [
    'jantrik_app',
    'jantrik_platform_app',
    'jantrik_ingest_app',
    'jantrik_login_app',
  ];

  it('the definer functions a runtime login may run, whose owner can read password_hash, are pinned', async () => {
    const rows = await app.$queryRaw<{ entry: string }[]>`
      SELECT r.login || ': ' || p.proname AS entry
      FROM pg_proc p
      CROSS JOIN unnest(${RUNTIME_LOGINS}::text[]) AS r(login)
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND has_function_privilege(r.login, p.oid, 'EXECUTE')
        AND has_column_privilege(p.proowner, 'users'::regclass, 'password_hash', 'SELECT')
      ORDER BY 1`;
    expect(rows.map((r) => r.entry)).toEqual(PASSWORD_READING_OWNER_FUNCTIONS);
  });

  it('only the password lookup returns password_hash (or a whole users row), and only the login login may run it', async () => {
    const rows = await app.$queryRaw<{ fn: string; result: string; runners: string[] }[]>`
      SELECT p.proname::text AS fn, pg_get_function_result(p.oid) AS result,
             ARRAY(SELECT r FROM unnest(${RUNTIME_LOGINS}::text[]) AS r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE') ORDER BY 1) AS runners
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND (pg_get_function_result(p.oid) ILIKE '%password_hash%'
             OR p.prorettype = 'users'::regtype
             OR p.prosrc ~* ${WHOLE_ROW_SQL})
      ORDER BY 1`;
    expect(rows).toEqual([
      {
        fn: 'auth_find_user_for_password_login',
        result: 'TABLE(id uuid, name text, locale locale, password_hash text)',
        runners: ['jantrik_login_app'],
      },
      // The platform admins' own login (platform_admins.password_hash, not users'; P1-J6): only
      // the platform module's login may run it.
      {
        fn: 'platform_find_admin_for_login',
        result:
          'TABLE(id uuid, name text, password_hash text, is_active boolean, totp_secret text, totp_enrol_by timestamp with time zone)',
        runners: ['jantrik_platform_app'],
      },
    ]);
  });

  // The password login's own login: like the receiver's, it reaches the database only through its
  // two functions (the hash lookup, and since P1-J8 the request context key), never a table, and
  // is a member of no role.
  it('jantrik_login_app may run only the password lookup and the context key, and holds no other privilege', async () => {
    const granted = await app.$queryRaw<{ name: string }[]>`
      SELECT c.relname::text AS name
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND CASE WHEN c.relkind = 'S'
                 THEN has_sequence_privilege('jantrik_login_app', c.oid, 'USAGE, SELECT, UPDATE')
                 ELSE has_table_privilege('jantrik_login_app', c.oid,
                        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   OR has_any_column_privilege('jantrik_login_app', c.oid,
                        'SELECT, INSERT, UPDATE, REFERENCES')
            END
      UNION ALL
      SELECT p.proname::text
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname <> ALL (ARRAY['auth_find_user_for_password_login', 'auth_context_key'])
        AND has_function_privilege('jantrik_login_app', p.oid, 'EXECUTE')
        AND NOT has_function_privilege('public', p.oid, 'EXECUTE')`;
    expect(granted).toEqual([]);
    const [role] = await app.$queryRaw<
      { superuser: boolean; bypassrls: boolean; roles: string[]; owned: bigint }[]
    >`
      SELECT r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             ARRAY(SELECT m.roleid::regrole::text FROM pg_auth_members m
                   WHERE m.member = r.oid) AS roles,
             (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid) AS owned
      FROM pg_roles r WHERE r.rolname = 'jantrik_login_app'`;
    expect(role).toEqual({ superuser: false, bypassrls: false, roles: [], owned: 0n });
  });

  // Phase 2 item 10a: a Hikvision terminal's key hash and digest HA1 (HA1 answers any challenge as
  // the password would) are guarded as users.password_hash is, four ways: the app login reads every
  // other attendance_devices column; no other login and not PUBLIC may read them; no view reads
  // them; and the definer functions a runtime login may run whose owner can read them are pinned,
  // with only the receiver's helper naming them and no function returning them.
  const HIK_SECRETS = ['hik_key_hash', 'hik_digest_ha1'];

  it('the app login reads every attendance_devices column but the Hikvision secrets, with no table-level SELECT', async () => {
    const [table] = await app.$queryRaw<{ table_select: boolean }[]>`
      SELECT has_table_privilege('jantrik_app', 'attendance_devices', 'SELECT') AS table_select`;
    expect(table).toEqual({ table_select: false });
    const columns = await app.$queryRaw<{ col: string; readable: boolean }[]>`
      SELECT a.attname::text AS col,
             has_column_privilege('jantrik_app', 'attendance_devices', a.attname, 'SELECT')
               AS readable
      FROM pg_attribute a
      WHERE a.attrelid = 'attendance_devices'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attname`;
    expect(columns.length).toBeGreaterThanOrEqual(20);
    expect(columns.filter((c) => c.readable === HIK_SECRETS.includes(c.col))).toEqual([]);
  });

  it('no login role but the owner, and not PUBLIC, may read the Hikvision secrets', async () => {
    const readers = await app.$queryRaw<{ name: string; col: string }[]>`
      SELECT r.rolname::text AS name, c.col
      FROM pg_roles r CROSS JOIN unnest(${HIK_SECRETS}::text[]) AS c(col)
      WHERE r.rolcanlogin AND NOT r.rolsuper
        AND r.oid <> (SELECT relowner FROM pg_class WHERE oid = 'attendance_devices'::regclass)
        AND has_column_privilege(r.oid, 'attendance_devices'::regclass, c.col, 'SELECT')
      UNION ALL
      SELECT 'PUBLIC', c.col FROM unnest(${HIK_SECRETS}::text[]) AS c(col)
      WHERE has_column_privilege('public', 'attendance_devices', c.col, 'SELECT')`;
    expect(readers).toEqual([]);
  });

  const VIEWS_READING_HIK_SECRETS = `
    SELECT DISTINCT r.ev_class::regclass::text AS view
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid
    WHERE d.classid = 'pg_rewrite'::regclass
      AND d.refclassid = 'pg_class'::regclass
      AND d.refobjid = 'attendance_devices'::regclass
      AND d.refobjsubid IN (SELECT attnum FROM pg_attribute
                            WHERE attrelid = 'attendance_devices'::regclass
                              AND attname IN ('hik_key_hash', 'hik_digest_ha1'))`;

  it('no view or materialised view reads the Hikvision secrets, and the check finds one that does', async () => {
    expect(await app.$queryRawUnsafe(VIEWS_READING_HIK_SECRETS)).toEqual([]);
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: unknown;
    try {
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('CREATE VIEW hik_probe AS SELECT d.* FROM attendance_devices d');
        found = await tx.$queryRawUnsafe(VIEWS_READING_HIK_SECRETS);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found).toEqual([{ view: 'hik_probe' }]);
  });

  // Every definer function a runtime login may run whose owner (jantrik_ingest) can read the
  // secrets; each was checked to return nothing of them. Adding one is a deliberate change here.
  const HIK_SECRET_READING_OWNER_FUNCTIONS = [
    'jantrik_app: import_store_punches', // an uploaded log's counts
    'jantrik_app: kiosk_seen', // nothing
    'jantrik_app: kiosk_store_punches', // each tap's ID, time, stored and flags
    'jantrik_ingest_app: ingest_command_results', // a count
    'jantrik_ingest_app: ingest_hik_resolve', // the device's settings; the digest checked inside
    'jantrik_ingest_app: ingest_hik_store_events', // counts and the institute
    'jantrik_ingest_app: ingest_resolve', // a ZKTeco device's settings
    'jantrik_ingest_app: ingest_store_punches', // counts and the institute
    'jantrik_ingest_app: ingest_take_commands', // queued commands
  ];

  it('the definer functions a runtime login may run, whose owner can read the Hikvision secrets, are pinned', async () => {
    const rows = await app.$queryRaw<{ entry: string }[]>`
      SELECT DISTINCT r.login || ': ' || p.proname AS entry
      FROM pg_proc p
      CROSS JOIN unnest(${RUNTIME_LOGINS}::text[]) AS r(login)
      CROSS JOIN unnest(${HIK_SECRETS}::text[]) AS c(col)
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND has_function_privilege(r.login, p.oid, 'EXECUTE')
        AND has_column_privilege(p.proowner, 'attendance_devices'::regclass, c.col, 'SELECT')
      ORDER BY 1`;
    expect(rows.map((r) => r.entry)).toEqual(HIK_SECRET_READING_OWNER_FUNCTIONS);
  });

  // The receiver's own lookup is the only body that names the secrets: it is no definer, no
  // runtime login may run it, and it returns only a refusal and the device's ids. No function
  // returns a column named like them, or a whole attendance_devices row.
  it('only the receiver helper names the Hikvision secrets, and no function returns them', async () => {
    const naming = await app.$queryRaw<
      { fn: string; definer: boolean; result: string; runners: string[] }[]
    >`
      SELECT p.proname::text AS fn, p.prosecdef AS definer,
             pg_get_function_result(p.oid) AS result,
             ARRAY(SELECT r FROM unnest(${RUNTIME_LOGINS}::text[]) AS r
                   WHERE has_function_privilege(r, p.oid, 'EXECUTE') ORDER BY 1) AS runners
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.prosrc ~* '\\mhik_(key_hash|digest_ha1)\\M'
      ORDER BY 1`;
    expect(naming).toEqual([
      {
        fn: 'ingest_hik_find_device',
        definer: false,
        result: 'TABLE(refusal text, device_id uuid, tenant_id uuid)',
        runners: [],
      },
    ]);
    const returning = await app.$queryRaw<{ fn: string }[]>`
      SELECT p.proname::text AS fn
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND (pg_get_function_result(p.oid) ~* '\\mhik_(key_hash|digest_ha1)\\M'
             OR p.prorettype = 'attendance_devices'::regtype)
      ORDER BY 1`;
    expect(returning).toEqual([]);
  });

  // The login steps run before a platform session exists (the API has checked the password and
  // the second factor). Everything else needs a live session of an active admin.
  const PRE_SESSION_PLATFORM = [
    'platform_find_admin_for_login',
    'platform_complete_login',
    'platform_audit_login_failure',
    'platform_session_admin',
  ];
  // Self-serve step 3 (SS-3.4): the system functions act for no admin (sign-up, the trial and
  // invoice jobs), so they need no session either. Each does one fixed thing and takes no price,
  // status or module list from its caller; each is pinned here with its parameters, as
  // pg_get_function_arguments prints them. A later step adds its own (SS-3.7).
  // The billing SQL the system runs and the button share (SS-3.2), with the first invoices since
  // self-serve step 5a (SS-5a.7).
  // The review of #215, round 1 (SF7): and one institute's first invoice, in an owner's choice.
  const BILLING_HELPER =
    'generate_invoices(date, date, text, uuid, platform_actor, text, boolean, uuid)';
  const SYSTEM_PLATFORM: Record<string, string> = {
    platform_system_generate_invoices: '',
    // Self-serve step 4a (SS-4a.4): the trial lapse, for the daily trial job.
    platform_system_lapse: '',
    // Self-serve step 4b (SS-4b.3): the day's trial reminders, claimed for the same job.
    platform_system_trial_reminders: '',
    // Self-serve step 5a (SS-5a.7): the first invoices by days, for the same job and after a
    // subscription; (SS-5a.10) the offer an owner may choose from, for GET /billing (no write).
    platform_system_first_invoices: '',
    platform_system_billing_offer: '',
    // Self-serve step 5a-2 (SS-5a2.2): the day's active students, for the daily student-days job.
    platform_system_record_student_days: '',
    // Self-serve step 5b (SS-5b.11): the lift of a paid lapsed trial, for the daily trial job
    // (a safety net: a payment lifts it at once).
    platform_system_lift: '',
    // Self-serve step 5c (SS-5c.1, SS-5c.9): the unpaid lapse and the day's invoice SMS, claimed
    // for the same job.
    platform_system_unpaid_lapse: '',
    platform_system_invoice_reminders: '',
    // Self-serve step 6a (SS-6a.4 to SS-6a.15): sign-up. The mode; a proven request written (the
    // form's values, recorded in the request only: no price, status or module of any institute);
    // how far it got; the trial registered (the request alone: the institute from the request,
    // its modules from the institute, the trial from the settings); a failed try; the nightly
    // sweep.
    platform_system_signup_mode: '',
    platform_system_signup_open:
      'p_phone text, p_phone_hash text, p_ip text, p_locale text, p_owner_name text, ' +
      'p_institute_name_bn text, p_institute_name_en text, p_institute_type_key text, ' +
      'p_slug text, p_modules text[], p_student_count integer, p_terms_version text',
    platform_system_signup_user: 'p_request_id uuid, p_user_id uuid, p_user_created boolean',
    platform_system_signup_institute: 'p_request_id uuid',
    platform_system_register_institute: 'p_request_id uuid',
    platform_system_signup_failed: 'p_request_id uuid, p_error text',
    platform_system_signup_sweep: '',
    // Review round 1 of 6a: the phone's unfinished request's institute (its owner check passes
    // over it, A4; it writes nothing). Round 2 (A): a self-serve institute's admission code,
    // logged as it is issued while the day's SMS have room under its plan's ceiling (it writes
    // only that code's sms_logs row).
    platform_system_signup_resumable: 'p_phone_hash text',
    platform_system_admission_code:
      'p_tenant_id uuid, p_day date, p_phone text, p_body text, p_segments integer',
    // Step 6c (SS-6c.7): the institutes of the phone's requests a platform admin released (the
    // public sign-up's owner check passes over them; it writes nothing).
    platform_system_signup_released: 'p_phone_hash text',
  };

  it('every platform function is owned by jantrik_platform and (after login) needs a session', async () => {
    const rows = await app.$queryRaw<
      { fn: string; owner: string; scoped: boolean; temp_last: boolean }[]
    >`
      SELECT p.proname AS fn, r.rolname AS owner,
             p.prosrc LIKE '%app_current_platform_admin_id()%' AS scoped,
             -- pg_temp searched last: a temp table cannot shadow a platform table.
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND (p.proname LIKE 'platform\_%' OR p.proname = 'app_current_platform_admin_id')`;
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(rows.filter((r) => r.owner !== 'jantrik_platform')).toEqual([]);
    expect(rows.filter((r) => !r.temp_last)).toEqual([]);
    const needSession = rows.filter(
      (r) =>
        r.fn !== 'app_current_platform_admin_id' &&
        !PRE_SESSION_PLATFORM.includes(r.fn) &&
        !(r.fn in SYSTEM_PLATFORM),
    );
    expect(needSession.filter((r) => !r.scoped)).toEqual([]);
  });

  // By name, so a platform_system_* function cannot slip past "needs a session" unlisted, and the
  // list holds nothing else; and by what each is: a definer owned by jantrik_platform, pinned, run
  // by the platform login only, never asking for a session, with exactly its parameters.
  it('the system functions are exactly SYSTEM_PLATFORM: definers of jantrik_platform, for the platform login only, with no session', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        definer: boolean;
        owner: string;
        temp_last: boolean;
        args: string;
        runners: string[];
        public_exec: boolean;
        session: boolean;
      }[]
    >`
      SELECT p.proname::text AS fn, p.prosecdef AS definer, r.rolname::text AS owner,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             pg_get_function_arguments(p.oid) AS args,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec,
             p.prosrc LIKE '%app_current_platform_admin_id%' AS session
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'platform\\_system\\_%'
      ORDER BY 1`;
    expect(rows).toEqual(
      Object.entries(SYSTEM_PLATFORM)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([fn, args]) => ({
          fn,
          definer: true,
          owner: 'jantrik_platform',
          temp_last: true,
          args,
          runners: ['jantrik_platform_app'],
          public_exec: false,
          session: false,
        })),
    );
    // The billing SQL they share with the button (SS-3.2) runs as its caller: no definer, pinned,
    // and only jantrik_platform (inside those functions) may run it; no runtime login.
    const [helper] = await app.$queryRaw<
      { definer: boolean; temp_last: boolean; runners: string[]; platform: boolean }[]
    >`
      SELECT p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform
      FROM pg_proc p
      WHERE p.oid = ${BILLING_HELPER}::regprocedure`;
    expect(helper).toEqual({ definer: false, temp_last: true, runners: [], platform: true });
  });

  // The review of #212: only convention keeps other functions off the billing helper. Any
  // function jantrik_platform owns may run it, with any actor it likes, so its callers are pinned
  // here by what their bodies say (any schema, any case, quoted or not; the helper's own body is
  // left out) or by any object's recorded dependency on it (a SQL-standard body, a policy, a
  // DEFAULT, a CHECK, a trigger, a view). A third caller fails until it is added here, in a
  // reviewed migration.
  /**
   * What calls a helper (`helper`, its signature; `name`, its name), each as pg_describe_object
   * names it: a function whose body's text calls it (plpgsql, or SQL kept as a string), and every
   * object with a recorded dependency on it. That is a SQL-standard body (`BEGIN ATOMIC`,
   * `RETURN`, whose prosrc is empty; review round 2 of #212), and also what is no function: a
   * policy, a column DEFAULT, a CHECK, a trigger's WHEN, a view (review of #214, round 2, N1: the
   * check read pg_proc only, so a policy calling the helper passed). The billing helper's, and
   * since step 4b the trial switch's platform audit helper's.
   */
  const callersOf = async (client: PrismaClient, helper: string, name: string) =>
    (
      await client.$queryRaw<{ caller: string }[]>`
        SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS caller
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND p.oid <> ${helper}::regprocedure
          AND p.prosrc ~* ('\\m' || ${name} || '"?\\s*\\(')
        UNION
        SELECT pg_describe_object(d.classid, d.objid, d.objsubid)
        FROM pg_depend d
        WHERE d.refclassid = 'pg_proc'::regclass AND d.refobjid = ${helper}::regprocedure
        ORDER BY 1`
    ).map((r) => r.caller);
  const helperCallers = (client: PrismaClient) =>
    callersOf(client, BILLING_HELPER, 'generate_invoices');
  // Self-serve step 5a (SS-5a.7): and the first invoices; since the review of #215 (round 1,
  // SF7), an owner's choice issues its own first invoice (billing_apply_subscription, whose only
  // caller is billing_subscribe, pinned below).
  const BILLING_CALLERS = [
    'function billing_apply_subscription(text,text[],text,text)',
    'function platform_generate_invoices(date,date,text)',
    'function platform_system_first_invoices()',
    'function platform_system_generate_invoices()',
  ];
  it('only the button, the monthly run, the first invoices and an owner’s choice call the billing helper', async () => {
    expect(await helperCallers(app)).toEqual(BILLING_CALLERS);
  });

  // Review round 2 of #212: a SQL-standard body (`BEGIN ATOMIC`, `RETURN`) keeps no text in
  // prosrc, so the check must find such a caller another way. Probed in a rolled-back transaction,
  // with a caller of each kind and one that only calls platform_generate_invoices. The review of
  // #214, round 2 (N1): and a caller that is no function, a policy (on a table of the probe's own,
  // so no other test file waits on a real table's lock).
  it('the caller check finds a caller of the billing helper in every kind of body, and a policy', async () => {
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: string[] = [];
    try {
      await owner.$transaction(async (tx) => {
        for (const sql of [
          `CREATE FUNCTION ss3_probe_plpgsql() RETURNS jsonb LANGUAGE plpgsql AS $$
             BEGIN RETURN public."generate_invoices" (now()::date, NULL, NULL, NULL, 'SYSTEM', 'X', false, NULL); END $$`,
          `CREATE FUNCTION ss3_probe_return() RETURNS jsonb LANGUAGE sql
             RETURN generate_invoices(now()::date, NULL, NULL, NULL, 'SYSTEM', 'X', false, NULL)`,
          `CREATE FUNCTION ss3_probe_atomic() RETURNS jsonb LANGUAGE sql
             BEGIN ATOMIC SELECT generate_invoices(now()::date, NULL, NULL, NULL, 'SYSTEM', 'X', false, NULL); END`,
          `CREATE FUNCTION ss3_probe_button() RETURNS jsonb LANGUAGE sql
             BEGIN ATOMIC SELECT platform_generate_invoices(now()::date, NULL, NULL); END`,
          `CREATE TABLE ss3_probe_t (x int)`,
          `CREATE POLICY ss3_probe_policy ON ss3_probe_t FOR SELECT TO jantrik_platform
             USING ((SELECT generate_invoices(now()::date, NULL, NULL, NULL, 'SYSTEM', 'X', false, NULL))
                    IS NOT NULL)`,
        ]) {
          await tx.$executeRawUnsafe(sql);
        }
        found = await helperCallers(tx as unknown as PrismaClient);
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found).toEqual([
      ...BILLING_CALLERS,
      'function ss3_probe_atomic()',
      'function ss3_probe_plpgsql()',
      'function ss3_probe_return()',
      'policy ss3_probe_policy on table ss3_probe_t',
    ]);
  });

  // Phase 2 item 7b (Tier C): the support and trial-request functions are platform functions like
  // the others (so the checks above and below cover them); pinned here by name, so a later
  // migration cannot drop one into another owner or past the session check unnoticed.
  it('the support functions (7b) are owned by jantrik_platform, pinned and need a session', async () => {
    const SUPPORT = [
      'platform_close_trial_request',
      'platform_get_support_screenshot',
      'platform_get_support_ticket',
      'platform_list_support_tickets',
      'platform_list_trial_requests',
      'platform_reply_support_ticket',
      'platform_set_support_ticket_status',
      'platform_support_open_count',
    ];
    const rows = await app.$queryRaw<{ fn: string; ok: boolean }[]>`
      SELECT p.proname AS fn,
             (p.proowner = 'jantrik_platform'::regrole AND p.prosecdef
              AND p.prosrc LIKE '%(SELECT public.app_current_platform_admin_id())%'
              AND 'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig)
              AND has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE')
              AND NOT has_function_privilege('jantrik_app', p.oid, 'EXECUTE')) AS ok
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY(${SUPPORT})
      ORDER BY 1`;
    expect(rows).toEqual(SUPPORT.map((fn) => ({ fn, ok: true })));
  });

  // By owner, not by name: a new platform function whose migration copies an old
  // `GRANT EXECUTE … TO jantrik_app` fails here.
  // The one exception, by its exact signature (self-serve step 4b, review of #214, round 1):
  // `trial_module_platform_audit` writes the platform's audit row of an owner's trial switch as
  // jantrik_platform, so jantrik_auth needs no right on platform_audit_logs. It is run by
  // trial_set_module (owned by jantrik_auth), so EXECUTE goes to jantrik_auth alone: never
  // PUBLIC, jantrik_app, jantrik_platform_app or any other login.
  // The second, the same way (self-serve step 5a, SS-5a.10): `billing_apply_subscription` writes
  // an owner's subscription (the plan, the modules, the status) as jantrik_platform, so
  // jantrik_auth needs no right on a plan, module or platform table. Run by billing_subscribe
  // (owned by jantrik_auth) alone.
  const AUTH_RUN_PLATFORM_FUNCTIONS = [
    'billing_apply_subscription(text,text[],text,text)',
    'trial_module_platform_audit(module_key,boolean)',
  ];
  // And one jantrik_app runs (self-serve step 6a, SS-6a.7): `signup_planned_slug()`, the link name
  // a sign-up request in USER_READY planned for the context's institute (or NULL), read by the
  // tenants insert policy `app_insert_platform_origin` alone, so a sign-up's institute is
  // SELF_SERVE from its insert (no later flip of its origin). No parameter, nothing else of the
  // request (pinned below, "sign-up: the institute is self-serve from its insert").
  const APP_RUN_PLATFORM_FUNCTIONS = ['signup_planned_slug()'];
  it('only jantrik_platform_app may run functions owned by jantrik_platform (but the two jantrik_auth runs and the one jantrik_app run)', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        app_exec: boolean;
        platform_exec: boolean;
        public_exec: boolean;
        grantees: string[];
        runners: string[];
      }[]
    >`
      SELECT p.oid::regprocedure::text AS fn,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec,
             ARRAY(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                   FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                   WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner
                   ORDER BY 1) AS grantees,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proowner = 'jantrik_platform'::regrole`;
    expect(rows.length).toBeGreaterThanOrEqual(9);
    // The trigger definers (TRIGGER_DEFINERS, SS-5a2.10) are run by their triggers alone: no
    // login, no grantee.
    const triggers = rows.filter((r) => TRIGGER_DEFINERS.includes(r.fn.replace(/\(.*$/, '')));
    expect([...triggers].sort((a, b) => (a.fn < b.fn ? -1 : 1))).toEqual(
      TRIGGER_DEFINERS.map((fn) => ({
        fn: `${fn}()`,
        app_exec: false,
        platform_exec: false,
        public_exec: false,
        grantees: [],
        runners: [],
      })),
    );
    const others = rows.filter(
      (r) =>
        !AUTH_RUN_PLATFORM_FUNCTIONS.includes(r.fn) &&
        !APP_RUN_PLATFORM_FUNCTIONS.includes(r.fn) &&
        !triggers.includes(r),
    );
    expect(others.filter((r) => r.app_exec || r.public_exec || !r.platform_exec)).toEqual([]);
    expect(rows.filter((r) => APP_RUN_PLATFORM_FUNCTIONS.includes(r.fn))).toEqual(
      APP_RUN_PLATFORM_FUNCTIONS.map((fn) => ({
        fn,
        app_exec: true,
        platform_exec: false,
        public_exec: false,
        grantees: ['jantrik_app'],
        runners: ['jantrik_app'],
      })),
    );
    expect(
      rows
        .filter((r) => AUTH_RUN_PLATFORM_FUNCTIONS.includes(r.fn))
        .sort((a, b) => a.fn.localeCompare(b.fn)),
    ).toEqual(
      AUTH_RUN_PLATFORM_FUNCTIONS.map((fn) => ({
        fn,
        app_exec: false,
        platform_exec: false,
        public_exec: false,
        grantees: ['jantrik_auth'],
        runners: [],
      })),
    );
  });

  // Self-serve step 5a (SS-5a.10): any function jantrik_auth owns may run the subscription's
  // writes, so their caller is pinned as the trial audit helper's is (callersOf: the body's text,
  // or any object's recorded dependency). The plan SQL (set_plan) and the offer (billing_offer)
  // are invokers any function jantrik_platform owns may run: their callers are pinned too, and
  // like generate_invoices no runtime login may run them. billing_version is the app's to run (it
  // reads only what the app reads of its own institute), and so is billing_paid (GET /billing and
  // the restore's one source: the review of #215, round 3, N-c), an invoker read under the
  // caller's RLS, never a definer.
  it('only billing_subscribe runs the subscription writes; set_plan, billing_offer, billing_version and billing_paid are pinned', async () => {
    expect(
      await callersOf(
        app,
        'billing_apply_subscription(text, text[], text, text)',
        'billing_apply_subscription',
      ),
    ).toEqual(['function billing_subscribe(text,text[],text,text)']);
    expect(
      await callersOf(
        app,
        'set_plan(uuid, text, text, jsonb, integer, integer, uuid, timestamptz, text, integer, integer, date, date, text, uuid, platform_actor, text, uuid, jsonb)',
        'set_plan',
      ),
    ).toEqual([
      'function billing_apply_subscription(text,text[],text,text)',
      'function platform_set_plan(uuid,text,text,jsonb,integer,integer,uuid,timestamp with time zone,text,integer,integer,date,date,text)',
    ]);
    expect(await callersOf(app, 'billing_offer()', 'billing_offer')).toEqual([
      'function billing_apply_subscription(text,text[],text,text)',
      'function platform_system_billing_offer()',
    ]);
    expect(await callersOf(app, 'billing_paid()', 'billing_paid')).toEqual([
      'function billing_apply_subscription(text,text[],text,text)',
      'function billing_version()',
    ]);
    const rows = await app.$queryRaw<
      { fn: string; definer: boolean; temp_last: boolean; runners: string[]; platform: boolean }[]
    >`
      SELECT p.proname::text AS fn, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('set_plan', 'billing_offer', 'billing_version', 'billing_paid')
      ORDER BY 1`;
    expect(rows).toEqual([
      { fn: 'billing_offer', definer: false, temp_last: true, runners: [], platform: true },
      {
        fn: 'billing_paid',
        definer: false,
        temp_last: true,
        runners: ['jantrik_app'],
        platform: true,
      },
      {
        fn: 'billing_version',
        definer: false,
        temp_last: true,
        runners: ['jantrik_app'],
        platform: true,
      },
      { fn: 'set_plan', definer: false, temp_last: true, runners: [], platform: true },
    ]);
  });

  // SS-5a.14 (charging by days, the owner's decisions of 29 Dec 2026): what a catch-up is priced
  // from is written by the definers alone. The history (tenant_billing_settings) is append-only:
  // jantrik_platform inserts it (billing_record_setting, run by the definers that change a plan, a
  // module or the status), and no role updates or deletes it. When the owner chose (subscribed_at,
  // the review of #215, round 1, SF5) is set by billing_apply_subscription. So neither an
  // institute's request (jantrik_app) nor another definer's owner (jantrik_auth) can rewrite what
  // was in force or clear a month's catch-up, and a new caller of the recorder or of the catch-up
  // fails here until a reviewed migration adds it.
  // The security review of #215: the billing ledger (tenant_billing_periods: each monthly period's
  // baseline, its paid setting and count, set once; its invoice or reason at ৳0; its catch-up
  // mark) is written by generate_invoices alone; jantrik_platform may update its invoice (a
  // voided month billed again), its reason (one billed again at ৳0: the review of #215, round 2,
  // N3), its catch-up mark and, for SF4's exception, the baseline; never its institute or period's
  // end, and nobody deletes a row.
  it('only the definers write the setting history and the billing ledger; nobody changes the history', async () => {
    const rows = await app.$queryRaw<{ col: string; updaters: string[] }[]>`
      SELECT c.tbl || '.' || c.col AS col,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k
                                   WHERE k.oid = c.tbl::regclass)
                     AND has_column_privilege(r.oid, c.tbl, c.col, 'UPDATE')
                   ORDER BY 1) AS updaters
      FROM (VALUES ('tenant_subscriptions', 'subscribed_at'),
                   ('tenant_billing_periods', 'id'),
                   ('tenant_billing_periods', 'tenant_id'),
                   ('tenant_billing_periods', 'period_start'),
                   ('tenant_billing_periods', 'period_end'),
                   ('tenant_billing_periods', 'setting'),
                   ('tenant_billing_periods', 'active_students'),
                   ('tenant_billing_periods', 'invoice_id'),
                   ('tenant_billing_periods', 'free_reason'),
                   ('tenant_billing_periods', 'caught_up_by'),
                   ('tenant_billing_periods', 'created_at'),
                   ('tenant_billing_settings', 'actor'),
                   ('tenant_billing_settings', 'effective_at'),
                   ('tenant_billing_settings', 'setting'),
                   ('tenant_billing_settings', 'starts')) AS c (tbl, col)
      ORDER BY 1`;
    const platformOnly = ['jantrik_platform'];
    expect(rows).toEqual([
      { col: 'tenant_billing_periods.active_students', updaters: platformOnly },
      { col: 'tenant_billing_periods.caught_up_by', updaters: platformOnly },
      { col: 'tenant_billing_periods.created_at', updaters: [] },
      { col: 'tenant_billing_periods.free_reason', updaters: platformOnly },
      { col: 'tenant_billing_periods.id', updaters: [] },
      { col: 'tenant_billing_periods.invoice_id', updaters: platformOnly },
      { col: 'tenant_billing_periods.period_end', updaters: [] },
      { col: 'tenant_billing_periods.period_start', updaters: platformOnly },
      { col: 'tenant_billing_periods.setting', updaters: platformOnly },
      { col: 'tenant_billing_periods.tenant_id', updaters: [] },
      { col: 'tenant_billing_settings.actor', updaters: [] },
      { col: 'tenant_billing_settings.effective_at', updaters: [] },
      { col: 'tenant_billing_settings.setting', updaters: [] },
      { col: 'tenant_billing_settings.starts', updaters: [] },
      { col: 'tenant_subscriptions.subscribed_at', updaters: platformOnly },
    ]);
    const writers = await app.$queryRaw<{ privilege: string; roles: string[] }[]>`
      SELECT w.t || ' ' || w.p AS privilege,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k WHERE k.oid = w.t::regclass)
                     AND has_table_privilege(r.oid, w.t, w.p)
                   ORDER BY 1) AS roles
      FROM unnest(ARRAY['tenant_billing_settings', 'tenant_billing_periods']) AS t (t)
      CROSS JOIN unnest(ARRAY['DELETE', 'INSERT', 'TRUNCATE']) AS p (p)
      CROSS JOIN LATERAL (SELECT t.t, p.p) AS w
      ORDER BY 1`;
    expect(writers).toEqual([
      { privilege: 'tenant_billing_periods DELETE', roles: [] },
      { privilege: 'tenant_billing_periods INSERT', roles: platformOnly },
      { privilege: 'tenant_billing_periods TRUNCATE', roles: [] },
      { privilege: 'tenant_billing_settings DELETE', roles: [] },
      { privilege: 'tenant_billing_settings INSERT', roles: platformOnly },
      { privilege: 'tenant_billing_settings TRUNCATE', roles: [] },
    ]);
    // The functions that write each (INSERT INTO or UPDATE, by the body's text): a new writer
    // fails here until a reviewed migration adds it.
    const writersOf = async (table: string) =>
      (
        await app.$queryRaw<{ fn: string }[]>`
          SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND p.prosrc ~* ('(insert\\s+into|update)\\s+(public\\.)?"?' || ${table} || '\\M')
          ORDER BY 1`
      ).map((r) => r.fn);
    const planForm =
      'function platform_set_plan(uuid,text,text,jsonb,integer,integer,uuid,timestamp with time zone,text,integer,integer,date,date,text)';
    const billingHelper =
      'function generate_invoices(date,date,text,uuid,platform_actor,text,boolean,uuid)';
    expect(
      await callersOf(
        app,
        'billing_record_setting(uuid, boolean, billing_setting_actor)',
        'billing_record_setting',
      ),
    ).toEqual([
      'function billing_apply_subscription(text,text[],text,text)',
      'function platform_set_institute_status(uuid,text,text,text)',
      'function platform_set_module(uuid,text,boolean,text)',
      planForm,
    ]);
    expect(
      await callersOf(app, 'billing_catch_up(uuid, jsonb, date, date, bigint)', 'billing_catch_up'),
    ).toEqual([billingHelper]);
    expect(await callersOf(app, 'billing_setting(uuid)', 'billing_setting')).toEqual([
      'function billing_record_setting(uuid,boolean,billing_setting_actor)',
      billingHelper,
    ]);
    expect(
      await callersOf(app, 'billing_setting_lines(jsonb, bigint)', 'billing_setting_lines'),
    ).toEqual(['function billing_setting_month(jsonb,bigint)', billingHelper]);
    expect(
      await callersOf(app, 'billing_setting_month(jsonb, bigint)', 'billing_setting_month'),
    ).toEqual([
      'function billing_catch_up(uuid,jsonb,date,date,bigint)',
      // Self-serve step 5a-3 (SS-5a3.2): a month of a year at the yearly rate.
      'function billing_year_month_price(jsonb,bigint,integer)',
      billingHelper,
    ]);
    expect(await writersOf('tenant_billing_periods')).toEqual([billingHelper]);
    expect(await writersOf('tenant_billing_settings')).toEqual([
      'function billing_record_setting(uuid,boolean,billing_setting_actor)',
    ]);
    // Who made each change (the review of #215, round 2, S1): an owner's choice restores the
    // package this month paid for only while every row since the month was settled is OWNER's, so
    // only the owner's own choice records as OWNER; every other caller names its actor.
    const recordsAs = await app.$queryRaw<{ fn: string; actor: string }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn, m[1] AS actor
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN LATERAL regexp_matches(
        p.prosrc, 'billing_record_setting\\(\\s*[^;]*\\x27(\\w+)\\x27\\s*\\)', 'g') AS m
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1, 2`;
    expect(recordsAs).toEqual([
      { fn: 'function billing_apply_subscription(text,text[],text,text)', actor: 'OWNER' },
      { fn: 'function platform_set_institute_status(uuid,text,text,text)', actor: 'ADMIN' },
      { fn: 'function platform_set_module(uuid,text,boolean,text)', actor: 'ADMIN' },
      { fn: planForm, actor: 'ADMIN' },
    ]);
  });

  // Self-serve step 5a-2 (SS-5a2.1 to SS-5a2.3, SS-5a2.10): each day's active students
  // (tenant_student_days) are what a self-serve institute's per-student bill is priced from, so
  // only one function writes them, billing_add_student_day (one row per observation: the trigger's
  // CHANGE, the daily job's SAMPLE), and only the daily job (billing_record_student_days, run by
  // platform_system_record_student_days alone) and the trigger on students
  // (billing_students_changed) call it. Rows are never updated (the review of #217, round 1, S1: a
  // day was one row every change updated, and two student writes deadlocked over it) and never
  // deleted; a day's count is the largest of its rows. The institute reads its own past days'
  // counts only (GET /billing's estimate, the export): never when a count was taken, nor its kind,
  // nor today's rows, and its ids are random (version 4, no time in them). The count's functions
  // are invokers read under the caller's RLS, pinned, their callers pinned too: a new caller fails
  // here until a reviewed migration adds it.
  it('the student days (5a-2): inserted by the daily job and the trigger alone, never updated or deleted; the count’s functions and their callers are pinned', async () => {
    const columns = await app.$queryRaw<{ col: string; type: string; app: boolean }[]>`
      SELECT a.attname::text AS col, format_type(a.atttypid, a.atttypmod) AS type,
             has_column_privilege('jantrik_app', 'tenant_student_days', a.attname::text, 'SELECT')
               AS app
      FROM pg_attribute a
      WHERE a.attrelid = 'tenant_student_days'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`;
    // Every column, and which the app login reads (by column: GET /billing's estimate and the
    // export): never created_at (when a count was taken) or kind (a change's or the job's sample).
    expect(columns).toEqual([
      { col: 'id', type: 'uuid', app: true },
      { col: 'tenant_id', type: 'uuid', app: true },
      { col: 'day', type: 'date', app: true },
      { col: 'kind', type: 'student_day_kind', app: false },
      { col: 'active_students', type: 'integer', app: true },
      { col: 'created_at', type: 'timestamp(3) with time zone', app: false },
    ]);
    const privileges = await app.$queryRaw<{ privilege: string; roles: string[] }[]>`
      SELECT p.p AS privilege,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k
                                   WHERE k.oid = 'tenant_student_days'::regclass)
                     AND (has_table_privilege(r.oid, 'tenant_student_days', p.p)
                          OR CASE WHEN p.p IN ('INSERT', 'SELECT', 'UPDATE')
                                  THEN has_any_column_privilege(r.oid, 'tenant_student_days', p.p)
                                  ELSE false END)
                   ORDER BY 1) AS roles
      FROM unnest(ARRAY['DELETE', 'INSERT', 'SELECT', 'TRUNCATE', 'UPDATE']) AS p (p)
      ORDER BY 1`;
    const platformOnly = ['jantrik_platform'];
    expect(privileges).toEqual([
      { privilege: 'DELETE', roles: [] },
      { privilege: 'INSERT', roles: platformOnly },
      // The app login's: by column (above).
      { privilege: 'SELECT', roles: ['jantrik_app', 'jantrik_platform'] },
      { privilege: 'TRUNCATE', roles: [] },
      { privilege: 'UPDATE', roles: [] },
    ]);
    // A day's rows: no unique (tenant, day), so no change waits on another's row; one SAMPLE per
    // institute and day (the job's rerun adds none); the reads' index, a day's largest count last.
    // A random id, a count not negative.
    const indexes = await app.$queryRaw<{ def: string }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
      WHERE i.indrelid = 'tenant_student_days'::regclass ORDER BY 1`;
    expect(indexes.map((r) => r.def)).toEqual([
      'CREATE INDEX tenant_student_days_tenant_id_day_active_students_idx ON public.tenant_student_days USING btree (tenant_id, day, active_students)',
      "CREATE UNIQUE INDEX tenant_student_days_one_sample ON public.tenant_student_days USING btree (tenant_id, day) WHERE (kind = 'SAMPLE'::student_day_kind)",
      'CREATE UNIQUE INDEX tenant_student_days_pkey ON public.tenant_student_days USING btree (id)',
    ]);
    const checks = await app.$queryRaw<{ name: string; def: string }[]>`
      SELECT conname::text AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'tenant_student_days'::regclass AND contype = 'c' ORDER BY 1`;
    expect(checks).toEqual([
      {
        name: 'tenant_student_days_random_id',
        def: "CHECK ((substr((id)::text, 15, 1) = '4'::text))",
      },
      { name: 'tenant_student_days_students', def: 'CHECK ((active_students >= 0))' },
    ]);
    const policies = await app.$queryRaw<
      {
        name: string;
        permissive: string;
        cmd: string;
        roles: string[];
        using: string | null;
        check: string | null;
      }[]
    >`
      SELECT policyname::text AS name, permissive, cmd, roles::text[] AS roles, qual AS using,
             with_check AS check
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tenant_student_days'
      ORDER BY 1`;
    expect(policies).toEqual([
      // Today's rows (Asia/Dhaka) are hidden from the app login, whatever else allows them.
      {
        name: 'app_past_days',
        permissive: 'RESTRICTIVE',
        cmd: 'SELECT',
        roles: ['jantrik_app'],
        using: expect.stringMatching(
          /^\(day < \( SELECT \(\(now\(\) AT TIME ZONE 'Asia\/Dhaka'::text\)\)::date/,
        ),
        check: null,
      },
      {
        name: 'platform_insert',
        permissive: 'PERMISSIVE',
        cmd: 'INSERT',
        roles: platformOnly,
        using: null,
        check: 'true',
      },
      {
        name: 'platform_read',
        permissive: 'PERMISSIVE',
        cmd: 'SELECT',
        roles: platformOnly,
        using: 'true',
        check: null,
      },
      {
        name: 'tenant_isolation',
        permissive: 'PERMISSIVE',
        cmd: 'ALL',
        roles: ['public'],
        using: '(tenant_id = ( SELECT app_current_tenant_id() AS app_current_tenant_id))',
        check: '(tenant_id = ( SELECT app_current_tenant_id() AS app_current_tenant_id))',
      },
    ]);
    const writers = await app.$queryRaw<{ fn: string }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prosrc ~* '(insert\\s+into|update|delete\\s+from)\\s+(public\\.)?"?tenant_student_days\\M'
      ORDER BY 1`;
    expect(writers.map((r) => r.fn)).toEqual([
      'function billing_add_student_day(uuid,date,student_day_kind,integer)',
    ]);
    // Since 5a-5 the commit's trigger function records a change, not the statement's.
    const bothWriters = [
      'function billing_record_student_days(timestamp with time zone)',
      'function billing_student_days_commit()',
    ];
    expect(
      await callersOf(
        app,
        'billing_add_student_day(uuid, date, student_day_kind, integer)',
        'billing_add_student_day',
      ),
    ).toEqual(bothWriters);
    // No other function of that name (no overload left behind), nor the one it replaced.
    const named = await app.$queryRaw<{ fn: string }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('billing_add_student_day', 'billing_raise_student_day')
      ORDER BY 1`;
    expect(named.map((r) => r.fn)).toEqual([
      'function billing_add_student_day(uuid,date,student_day_kind,integer)',
    ]);
    expect(
      await callersOf(app, 'billing_student_days_covered(uuid)', 'billing_student_days_covered'),
    ).toEqual(bothWriters);
    const billingHelper =
      'function generate_invoices(date,date,text,uuid,platform_actor,text,boolean,uuid)';
    expect(
      await callersOf(
        app,
        'billing_record_student_days(timestamptz)',
        'billing_record_student_days',
      ),
    ).toEqual(['function platform_system_record_student_days()']);
    expect(
      await callersOf(app, 'billing_advance_students(uuid, date)', 'billing_advance_students'),
    ).toEqual([billingHelper]);
    // Since 5a-4 an in-advance invoice bills the students active now (SS-5a2.4): no function
    // averages a window any more, and the true-up and the top-up read the days themselves. The
    // average's one caller: a period billed after it was over, at its own average (SS-5a4.1).
    expect(
      await callersOf(
        app,
        'billing_average_students(uuid, date, date)',
        'billing_average_students',
      ),
    ).toEqual([billingHelper]);
    expect(
      await callersOf(app, 'billing_student_days(uuid, date, date)', 'billing_student_days'),
    ).toEqual([
      'function billing_average_students(uuid,date,date)',
      'function billing_catch_up(uuid,jsonb,date,date,bigint)',
      // Self-serve step 5a-3 (SS-5a3.1): a yearly month's own average.
      'function billing_year_top_ups(uuid)',
    ]);
    expect(
      await callersOf(app, 'billing_active_students(uuid)', 'billing_active_students'),
    ).toEqual([
      'function billing_advance_students(uuid,date)',
      'function billing_average_students(uuid,date,date)',
      'function billing_record_student_days(timestamp with time zone)',
      // Since 5a-5 the commit counts, the statement no longer does.
      'function billing_student_days_commit()',
      billingHelper,
    ]);
    const fns = await app.$queryRaw<
      { fn: string; definer: boolean; temp_last: boolean; runners: string[]; platform: boolean }[]
    >`
      SELECT p.proname::text AS fn, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('billing_active_students', 'billing_student_days',
                          'billing_average_students', 'billing_advance_students',
                          'billing_record_student_days', 'billing_add_student_day',
                          'billing_student_days_covered')
      ORDER BY 1`;
    // GET /billing ran billing_advance_students as the app login (its own institute's days and
    // students, under RLS), so it and what it calls are the app's to run; the job's write is not.
    // Since 5a-4 it runs billing_active_students, the same count; the grants are kept, for the
    // previous release during a deploy.
    const read = { definer: false, temp_last: true, runners: ['jantrik_app'], platform: true };
    const write = { definer: false, temp_last: true, runners: [], platform: true };
    expect(fns).toEqual([
      { fn: 'billing_active_students', ...read },
      { fn: 'billing_add_student_day', ...write },
      { fn: 'billing_advance_students', ...read },
      { fn: 'billing_average_students', ...read },
      { fn: 'billing_record_student_days', ...write },
      { fn: 'billing_student_days', ...read },
      { fn: 'billing_student_days_covered', ...write },
    ]);
  });

  // Self-serve step 5a-3 (SS-5a3.1 to SS-5a3.7): a yearly plan's months (tenant_billing_year_months:
  // each month's baseline, set with the yearly invoice that billed it or at ৳0; its decision, once)
  // decide what a month is topped up by, so only generate_invoices and billing_top_up_invoice
  // write them; jantrik_platform inserts them and updates the baseline and the decision only (never
  // the institute or the month), nobody deletes one, and the app login reads its own (the
  // export). A top-up invoice's mark and a top-up line's year count are written with them, never
  // changed. The new functions are invokers (the caller's rights and RLS), pinned, run by
  // jantrik_platform's functions alone (no login), and their callers are pinned: a new caller fails
  // here until a reviewed migration adds it.
  it('a yearly plan’s months (5a-3): written by the billing helper and the top-up invoice alone, never deleted; the top-up’s functions and their callers are pinned', async () => {
    const updaters = await app.$queryRaw<{ col: string; updaters: string[] }[]>`
      SELECT c.tbl || '.' || c.col AS col,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k
                                   WHERE k.oid = c.tbl::regclass)
                     AND has_column_privilege(r.oid, c.tbl, c.col, 'UPDATE')
                   ORDER BY 1) AS updaters
      FROM (SELECT 'tenant_billing_year_months' AS tbl, a.attname::text AS col
            FROM pg_attribute a
            WHERE a.attrelid = 'tenant_billing_year_months'::regclass AND a.attnum > 0
              AND NOT a.attisdropped
            UNION ALL VALUES ('platform_invoices', 'top_up'),
                             ('platform_invoice_lines', 'year_students')) AS c (tbl, col)
      ORDER BY 1`;
    const platformOnly = ['jantrik_platform'];
    expect(updaters).toEqual([
      { col: 'platform_invoice_lines.year_students', updaters: [] },
      { col: 'platform_invoices.top_up', updaters: [] },
      { col: 'tenant_billing_year_months.active_students', updaters: platformOnly },
      { col: 'tenant_billing_year_months.average_students', updaters: platformOnly },
      { col: 'tenant_billing_year_months.created_at', updaters: [] },
      { col: 'tenant_billing_year_months.decided_at', updaters: platformOnly },
      { col: 'tenant_billing_year_months.discount_percent', updaters: platformOnly },
      { col: 'tenant_billing_year_months.free_reason', updaters: platformOnly },
      { col: 'tenant_billing_year_months.id', updaters: [] },
      { col: 'tenant_billing_year_months.invoice_id', updaters: platformOnly },
      { col: 'tenant_billing_year_months.month_start', updaters: [] },
      { col: 'tenant_billing_year_months.setting', updaters: platformOnly },
      { col: 'tenant_billing_year_months.tenant_id', updaters: [] },
      { col: 'tenant_billing_year_months.topped_up_by', updaters: platformOnly },
      { col: 'tenant_billing_year_months.updated_at', updaters: platformOnly },
    ]);
    const privileges = await app.$queryRaw<{ privilege: string; roles: string[] }[]>`
      SELECT p.p AS privilege,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k
                                   WHERE k.oid = 'tenant_billing_year_months'::regclass)
                     AND has_table_privilege(r.oid, 'tenant_billing_year_months', p.p)
                   ORDER BY 1) AS roles
      FROM unnest(ARRAY['DELETE', 'INSERT', 'SELECT', 'TRUNCATE']) AS p (p)
      ORDER BY 1`;
    expect(privileges).toEqual([
      { privilege: 'DELETE', roles: [] },
      { privilege: 'INSERT', roles: platformOnly },
      { privilege: 'SELECT', roles: ['jantrik_app', 'jantrik_platform'] },
      { privilege: 'TRUNCATE', roles: [] },
    ]);
    const [rls] = await app.$queryRaw<{ on: boolean }[]>`
      SELECT relrowsecurity AND relforcerowsecurity AS on FROM pg_class
      WHERE oid = 'tenant_billing_year_months'::regclass`;
    expect(rls!.on).toBe(true);
    const policies = await app.$queryRaw<
      { name: string; cmd: string; roles: string[]; using: string | null; check: string | null }[]
    >`
      SELECT policyname::text AS name, cmd, roles::text[] AS roles, qual AS using,
             with_check AS check
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tenant_billing_year_months'
      ORDER BY 1`;
    const own = '(tenant_id = ( SELECT app_current_tenant_id() AS app_current_tenant_id))';
    expect(policies).toEqual([
      { name: 'platform_insert', cmd: 'INSERT', roles: platformOnly, using: null, check: 'true' },
      { name: 'platform_read', cmd: 'SELECT', roles: platformOnly, using: 'true', check: null },
      {
        name: 'platform_update',
        cmd: 'UPDATE',
        roles: platformOnly,
        using: 'true',
        check: 'true',
      },
      { name: 'tenant_isolation', cmd: 'ALL', roles: ['public'], using: own, check: own },
    ]);
    // One row per institute and month; one live invoice per institute, period and kind (a top-up
    // invoice may share its first day with its year's invoice).
    const indexes = await app.$queryRaw<{ def: string }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
      WHERE i.indrelid IN ('tenant_billing_year_months'::regclass, 'platform_invoices'::regclass)
        AND i.indisunique
      ORDER BY 1`;
    expect(indexes.map((r) => r.def)).toEqual([
      'CREATE UNIQUE INDEX platform_invoices_pkey ON public.platform_invoices USING btree (id)',
      'CREATE UNIQUE INDEX platform_invoices_tenant_id_id_key ON public.platform_invoices USING btree (tenant_id, id)',
      "CREATE UNIQUE INDEX platform_invoices_tenant_period ON public.platform_invoices USING btree (tenant_id, top_up, period_start) WHERE (status <> 'VOID'::invoice_status)",
      'CREATE UNIQUE INDEX tenant_billing_year_months_pkey ON public.tenant_billing_year_months USING btree (id)',
      'CREATE UNIQUE INDEX tenant_billing_year_months_tenant_id_month_start_key ON public.tenant_billing_year_months USING btree (tenant_id, month_start)',
    ]);
    const checks = await app.$queryRaw<{ name: string }[]>`
      SELECT conname::text AS name FROM pg_constraint
      WHERE conrelid IN ('tenant_billing_year_months'::regclass, 'platform_invoices'::regclass,
                         'platform_invoice_lines'::regclass)
        AND contype = 'c'
        AND conname::text ~ '^(tenant_billing_year_months_|platform_invoices_top_up$|platform_invoice_lines_(catch_up|year_top_up)$)'
      ORDER BY 1`;
    expect(checks.map((r) => r.name)).toEqual([
      'platform_invoice_lines_catch_up',
      'platform_invoice_lines_year_top_up',
      'platform_invoices_top_up',
      'tenant_billing_year_months_billed',
      'tenant_billing_year_months_decided',
      'tenant_billing_year_months_discount',
      'tenant_billing_year_months_month',
      'tenant_billing_year_months_no_students',
      'tenant_billing_year_months_setting',
      'tenant_billing_year_months_students',
      'tenant_billing_year_months_topped_up',
    ]);
    // Its writers (INSERT INTO, UPDATE or DELETE FROM, by the body's text).
    const writers = await app.$queryRaw<{ fn: string }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prosrc ~* '(insert\\s+into|update|delete\\s+from)\\s+(public\\.)?"?tenant_billing_year_months\\M'
      ORDER BY 1`;
    const billingHelper =
      'function generate_invoices(date,date,text,uuid,platform_actor,text,boolean,uuid)';
    const topUpInvoice = 'function billing_top_up_invoice(uuid,date,text,uuid,platform_actor,text)';
    expect(writers.map((r) => r.fn)).toEqual([topUpInvoice, billingHelper]);
    expect(
      await callersOf(
        app,
        'billing_top_up_invoice(uuid, date, text, uuid, platform_actor, text)',
        'billing_top_up_invoice',
      ),
    ).toEqual([billingHelper]);
    expect(await callersOf(app, 'billing_year_top_ups(uuid)', 'billing_year_top_ups')).toEqual([
      topUpInvoice,
      billingHelper,
    ]);
    expect(
      await callersOf(
        app,
        'billing_year_month_price(jsonb, bigint, integer)',
        'billing_year_month_price',
      ),
    ).toEqual(['function billing_year_top_ups(uuid)']);
    // The review of #219, round 1, M2: a yearly plan's first year from the 1st after its ৳0 months.
    expect(await callersOf(app, 'billing_year_start(uuid, date)', 'billing_year_start')).toEqual([
      billingHelper,
    ]);
    expect(
      await callersOf(app, 'billing_yearly_discount(bigint, integer)', 'billing_yearly_discount'),
    ).toEqual(['function billing_year_month_price(jsonb,bigint,integer)', billingHelper]);
    const fns = await app.$queryRaw<
      {
        fn: string;
        definer: boolean;
        owner: string;
        temp_last: boolean;
        runners: string[];
        public_exec: boolean;
        platform: boolean;
      }[]
    >`
      SELECT p.oid::regprocedure::text AS fn, p.prosecdef AS definer,
             p.proowner = (SELECT k.relowner FROM pg_class k
                           WHERE k.oid = 'tenant_billing_year_months'::regclass) AS owner,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('billing_yearly_discount', 'billing_year_month_price',
                          'billing_year_top_ups', 'billing_top_up_invoice',
                          'billing_year_start')
      ORDER BY 1`;
    // Owned by the migration's role (the table's owner), as generate_invoices.
    const invoker = {
      definer: false,
      owner: true,
      temp_last: true,
      runners: [],
      public_exec: false,
      platform: true,
    };
    expect(fns).toEqual([
      {
        fn: 'billing_top_up_invoice(uuid,date,text,uuid,platform_actor,text)',
        ...invoker,
      },
      { fn: 'billing_year_month_price(jsonb,bigint,integer)', ...invoker },
      { fn: 'billing_year_start(uuid,date)', ...invoker },
      { fn: 'billing_year_top_ups(uuid)', ...invoker },
      { fn: 'billing_yearly_discount(bigint,integer)', ...invoker },
    ]);
  });

  // The student-days trigger (SS-5a2.10; the fourth security scan of 30 Dec 2026): its function
  // is a definer of jantrik_platform (it writes tenant_student_days as the job does), pinned, run
  // by no login and not PUBLIC (a trigger function cannot be called anyway), with no parameters,
  // never reading the context, and on exactly students' three statement triggers (INSERT, UPDATE,
  // and since the review of #217, round 1, N6, DELETE), each enabled ('O': fires in every session
  // but a replica's, which no login may become; N4). Since 5a-5 (the owner, 31 Dec 2026) the
  // commit's function too, on the one deferred constraint trigger of the transactions' tally
  // (billing_student_tallies), enabled the same: a commit fires it whatever SET CONSTRAINTS said.
  // Since the review of #222, round 1 (S1), the origin's mark too: on one row trigger of tenants,
  // after an update of `origin` that changes it.
  it('the trigger definers are exactly TRIGGER_DEFINERS: jantrik_platform’s, pinned, run by no login, never reading the context, on students’ statement triggers, the tally’s commit trigger and the origin’s trigger only, each enabled', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        owner: string;
        temp_last: boolean;
        args: string;
        runners: string[];
        public_exec: boolean;
        context: boolean;
        triggers: string[];
      }[]
    >`
      SELECT p.proname::text AS fn, r.rolname::text AS owner,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             pg_get_function_arguments(p.oid) AS args,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
             p.prosrc ~* '\\mapp_(current_tenant_id|current_user_id|verified_context)\\M'
               AS context,
             ARRAY(SELECT t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid) FROM pg_trigger t
                   WHERE t.tgfoid = p.oid ORDER BY t.tgname) AS triggers
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND p.prorettype = 'trigger'::regtype
      ORDER BY 1`;
    expect(rows).toEqual([
      {
        fn: 'billing_student_days_commit',
        owner: 'jantrik_platform',
        temp_last: true,
        args: '',
        runners: [],
        public_exec: false,
        context: false,
        triggers: [
          'O CREATE CONSTRAINT TRIGGER billing_student_tallies_commit AFTER INSERT ON public.billing_student_tallies DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing_student_days_commit()',
        ],
      },
      {
        fn: 'billing_students_changed',
        owner: 'jantrik_platform',
        temp_last: true,
        args: '',
        runners: [],
        public_exec: false,
        context: false,
        triggers: [
          'O CREATE TRIGGER students_student_days_delete AFTER DELETE ON public.students REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed()',
          'O CREATE TRIGGER students_student_days_insert AFTER INSERT ON public.students REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed()',
          'O CREATE TRIGGER students_student_days_update AFTER UPDATE ON public.students REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION billing_students_changed()',
        ],
      },
      {
        fn: 'billing_tenants_origin_changed',
        owner: 'jantrik_platform',
        temp_last: true,
        args: '',
        runners: [],
        public_exec: false,
        context: false,
        triggers: [
          'O CREATE TRIGGER tenants_student_days_origin AFTER UPDATE OF origin ON public.tenants FOR EACH ROW WHEN ((old.origin IS DISTINCT FROM new.origin)) EXECUTE FUNCTION billing_tenants_origin_changed()',
        ],
      },
    ]);
    expect(rows.map((r) => r.fn)).toEqual(TRIGGER_DEFINERS);
  });

  // Which functions write a table, by the body's text: INSERT INTO, UPDATE (ONLY), DELETE FROM
  // (ONLY), MERGE INTO (ONLY), the schema and the name quoted or not (the review of #218, round 2,
  // N2).
  const tableWritersIn = async (client: PrismaClient, table: string) =>
    (
      await client.$queryRaw<{ fn: string }[]>`
        SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND p.prosrc ~* ('(insert\\s+into|update(\\s+only)?|delete\\s+from(\\s+only)?'
                           || '|merge\\s+into(\\s+only)?)\\s+("?public"?\\.)?"?' || ${table} || '\\M')
        ORDER BY 1`
    ).map((r) => r.fn);
  // Which functions set an exit's cancel (cancelled_at, cancelled_by), alone or in a SET (…) = (…)
  // tuple, the column quoted or not; and which may set no admin: cancelled_by = NULL, or a tuple,
  // whose NULL its text does not tell, so a tuple counts as one.
  const cancellersIn = (client: PrismaClient) =>
    client.$queryRaw<{ fn: string; nameless: boolean }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn,
             p.prosrc ~* ('"?cancelled_by"?\\s*=\\s*NULL'
                          || '|set\\s*\\([^)]*"?cancelled_by"?[^)]*\\)\\s*=') AS nameless
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prosrc ~* ('"?cancelled_(by|at)"?\\s*='
                         || '|set\\s*\\([^)]*"?cancelled_(by|at)"?[^)]*\\)\\s*=')
      ORDER BY 1`;

  // Self-serve step 5a-5 (the owner, 31 Dec 2026: "Two student changes at the same instant: yes,
  // fix it in its own small PR."): a transaction's change of each institute's active students,
  // kept until its commit records the count from it (the level before = the count − the change).
  // Jantrik's working rows, never committed (the commit removes its own): written only by the
  // trigger definers (since the review of #222, round 1, S1, three: the origin's mark too), read and written by no login, so no SQL in a transaction can forge its
  // change (a setting could be set by any). No row-level security (no login has a grant; an
  // institute's rows are not the institute's to read); its key, (transaction, institute), so two
  // transactions' rows never meet in a unique check.
  it('the student tally (5a-5): written by the trigger definers alone, no login’s grant, one key per transaction and institute', async () => {
    expect(await tableWritersIn(app, 'billing_student_tallies')).toEqual([
      'function billing_student_days_commit()',
      'function billing_students_changed()',
      'function billing_tenants_origin_changed()',
    ]);
    const [table] = await app.$queryRaw<
      { rls: boolean; privileges: string[]; indexes: string[]; columns: string[] }[]
    >`
      SELECT c.relrowsecurity AS rls,
             ARRAY(SELECT x.grantee::regrole::text || ':' || x.privilege_type
                   FROM aclexplode(c.relacl) x
                   WHERE x.grantee <> c.relowner ORDER BY 1) AS privileges,
             ARRAY(SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
                   WHERE i.indrelid = c.oid ORDER BY 1) AS indexes,
             ARRAY(SELECT a.attname::text || ' ' || format_type(a.atttypid, a.atttypmod)
                   FROM pg_attribute a
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                   ORDER BY a.attnum) AS columns
      FROM pg_class c WHERE c.oid = 'billing_student_tallies'::regclass`;
    expect(table).toEqual({
      rls: false,
      privileges: [
        'jantrik_platform:DELETE',
        'jantrik_platform:INSERT',
        'jantrik_platform:SELECT',
        'jantrik_platform:UPDATE',
      ],
      indexes: [
        'CREATE UNIQUE INDEX billing_student_tallies_pkey ON public.billing_student_tallies USING btree (xact_id, institute_id)',
      ],
      columns: ['xact_id bigint', 'institute_id uuid', 'net integer', 'origin_changed boolean'],
    });
    for (const login of RUNTIME_LOGINS) {
      const [row] = await app.$queryRaw<{ any: boolean }[]>`
        SELECT has_any_column_privilege(${login}, 'billing_student_tallies', 'SELECT')
            OR has_table_privilege(${login}, 'billing_student_tallies',
                                   'INSERT, UPDATE, DELETE, TRUNCATE') AS any`;
      expect(row!.any, login).toBe(false);
    }
  });

  // Self-serve step 5b (SS-5b.2 to SS-5b.11): an owner's bKash claim is inserted by the app login
  // alone (its own columns only; a restrictive policy: PENDING, by the person in the context),
  // checked first by its trigger (an invoker, under the app's row-level security, pinned, run by
  // no login directly); decided by the two platform definers alone (the decision's columns), and
  // never deleted. Every payment is written by one helper (billing_record_payment, run by the
  // payment form's definer and the approval only), and every lift by another (billing_lift, run
  // by that helper and the system's run only): invokers, pinned, for jantrik_platform alone. A new
  // writer or caller fails here until a reviewed migration adds it.
  it('the bKash claims (5b): who reads and writes them, their policies, indexes, CHECKs and trigger; the payment and lift helpers and their callers', async () => {
    const privileges = await app.$queryRaw<{ privilege: string; roles: string[] }[]>`
      SELECT p.p AS privilege,
             ARRAY(SELECT r.rolname::text FROM pg_roles r
                   WHERE r.rolname LIKE 'jantrik%'
                     AND r.oid <> (SELECT k.relowner FROM pg_class k
                                   WHERE k.oid = 'platform_payment_claims'::regclass)
                     AND (has_table_privilege(r.oid, 'platform_payment_claims', p.p)
                          OR CASE WHEN p.p IN ('INSERT', 'SELECT', 'UPDATE')
                                  THEN has_any_column_privilege(r.oid,
                                                                'platform_payment_claims', p.p)
                                  ELSE false END)
                   ORDER BY 1) AS roles
      FROM unnest(ARRAY['DELETE', 'INSERT', 'SELECT', 'TRUNCATE', 'UPDATE']) AS p (p)
      ORDER BY 1`;
    expect(privileges).toEqual([
      { privilege: 'DELETE', roles: [] },
      { privilege: 'INSERT', roles: ['jantrik_app'] },
      { privilege: 'SELECT', roles: ['jantrik_app', 'jantrik_platform'] },
      { privilege: 'TRUNCATE', roles: [] },
      { privilege: 'UPDATE', roles: ['jantrik_platform'] },
    ]);
    // By column: the app inserts the owner's columns only, the platform updates the decision's.
    const columns = await app.$queryRaw<
      { col: string; app_insert: boolean; platform_update: boolean }[]
    >`
      SELECT a.attname::text AS col,
             has_column_privilege('jantrik_app', 'platform_payment_claims', a.attname::text,
                                  'INSERT') AS app_insert,
             has_column_privilege('jantrik_platform', 'platform_payment_claims',
                                  a.attname::text, 'UPDATE') AS platform_update
      FROM pg_attribute a
      WHERE a.attrelid = 'platform_payment_claims'::regclass AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum`;
    expect(columns).toEqual([
      { col: 'id', app_insert: true, platform_update: false },
      { col: 'tenant_id', app_insert: true, platform_update: false },
      { col: 'invoice_id', app_insert: true, platform_update: false },
      { col: 'trx_id', app_insert: true, platform_update: false },
      { col: 'sender_number', app_insert: true, platform_update: false },
      { col: 'amount_paisa', app_insert: true, platform_update: false },
      { col: 'status', app_insert: false, platform_update: true },
      { col: 'reject_reason', app_insert: false, platform_update: true },
      { col: 'created_by', app_insert: true, platform_update: false },
      { col: 'created_at', app_insert: false, platform_update: false },
      { col: 'decided_by', app_insert: false, platform_update: true },
      { col: 'decided_at', app_insert: false, platform_update: true },
      { col: 'payment_id', app_insert: false, platform_update: true },
    ]);
    const policies = await app.$queryRaw<
      { name: string; permissive: string; cmd: string; roles: string[]; check: string | null }[]
    >`
      SELECT policyname::text AS name, permissive, cmd, roles::text[] AS roles,
             with_check AS check
      FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_payment_claims'
      ORDER BY 1`;
    expect(policies).toEqual([
      {
        name: 'app_claim_insert',
        permissive: 'RESTRICTIVE',
        cmd: 'INSERT',
        roles: ['jantrik_app'],
        check:
          "((status = 'PENDING'::payment_claim_status) AND (created_by = ( SELECT app_current_user_id() AS app_current_user_id)))",
      },
      {
        name: 'platform_read',
        permissive: 'PERMISSIVE',
        cmd: 'SELECT',
        roles: ['jantrik_platform'],
        check: null,
      },
      {
        name: 'platform_update',
        permissive: 'PERMISSIVE',
        cmd: 'UPDATE',
        roles: ['jantrik_platform'],
        check: 'true',
      },
      {
        name: 'tenant_isolation',
        permissive: 'PERMISSIVE',
        cmd: 'ALL',
        roles: ['public'],
        check: '(tenant_id = ( SELECT app_current_tenant_id() AS app_current_tenant_id))',
      },
    ]);
    const indexes = await app.$queryRaw<{ def: string }[]>`
      SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
      WHERE i.indrelid = 'platform_payment_claims'::regclass ORDER BY 1`;
    expect(indexes.map((r) => r.def)).toEqual([
      'CREATE INDEX platform_payment_claims_status_created_at_idx ON public.platform_payment_claims USING btree (status, created_at)',
      'CREATE INDEX platform_payment_claims_tenant_id_invoice_id_created_at_idx ON public.platform_payment_claims USING btree (tenant_id, invoice_id, created_at)',
      "CREATE UNIQUE INDEX platform_payment_claims_one_waiting ON public.platform_payment_claims USING btree (tenant_id, invoice_id) WHERE (status = 'PENDING'::payment_claim_status)",
      'CREATE UNIQUE INDEX platform_payment_claims_pkey ON public.platform_payment_claims USING btree (id)',
      "CREATE UNIQUE INDEX platform_payment_claims_trx_once ON public.platform_payment_claims USING btree (trx_id) WHERE (status <> 'REJECTED'::payment_claim_status)",
    ]);
    const checks = await app.$queryRaw<{ name: string }[]>`
      SELECT conname::text AS name FROM pg_constraint
      WHERE conrelid = 'platform_payment_claims'::regclass AND contype IN ('c', 'f')
      ORDER BY 1`;
    expect(checks.map((r) => r.name)).toEqual([
      'platform_payment_claims_amount',
      'platform_payment_claims_created_by_fkey',
      'platform_payment_claims_decided_by_fkey',
      'platform_payment_claims_decision',
      'platform_payment_claims_sender_number',
      'platform_payment_claims_tenant_id_fkey',
      'platform_payment_claims_tenant_id_invoice_id_fkey',
      'platform_payment_claims_tenant_id_payment_id_fkey',
      'platform_payment_claims_trx_id',
    ]);
    // The review of #218, round 1 (N10): the CHECKs that carry rules, by their definitions (a
    // name alone would let a weaker rule in under it).
    const checkDefs = await app.$queryRaw<{ name: string; def: string }[]>`
      SELECT conname::text AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE contype = 'c'
        AND (conrelid = 'platform_payment_claims'::regclass
             OR (conrelid = 'platform_settings'::regclass AND conname = 'platform_settings_bkash_number')
             OR (conrelid = 'tenant_exits'::regclass AND conname = 'tenant_exits_cancelled'))
      ORDER BY 1`;
    expect(checkDefs).toEqual([
      { name: 'platform_payment_claims_amount', def: 'CHECK ((amount_paisa > 0))' },
      {
        name: 'platform_payment_claims_decision',
        def:
          "CHECK ((((status = 'PENDING'::payment_claim_status) AND (decided_by IS NULL) AND (decided_at IS NULL) AND (payment_id IS NULL) AND (reject_reason IS NULL)) OR " +
          "((status = 'APPROVED'::payment_claim_status) AND (decided_by IS NOT NULL) AND (decided_at IS NOT NULL) AND (payment_id IS NOT NULL) AND (reject_reason IS NULL)) OR " +
          "((status = 'REJECTED'::payment_claim_status) AND (decided_by IS NOT NULL) AND (decided_at IS NOT NULL) AND (payment_id IS NULL) AND (reject_reason IS NOT NULL) AND ((char_length(btrim(reject_reason)) >= 3) AND (char_length(btrim(reject_reason)) <= 500)))))",
      },
      {
        name: 'platform_payment_claims_sender_number',
        def: "CHECK ((sender_number ~ '^\\+8801[3-9][0-9]{8}$'::text))",
      },
      {
        name: 'platform_payment_claims_trx_id',
        def: "CHECK ((trx_id ~ '^[A-Z0-9]{8,12}$'::text))",
      },
      {
        name: 'platform_settings_bkash_number',
        def: "CHECK ((bkash_number ~ '^\\+8801[3-9][0-9]{8}$'::text))",
      },
      {
        name: 'tenant_exits_cancelled',
        def:
          'CHECK ((((cancelled_at IS NULL) = (cancel_reason IS NULL)) AND ((cancelled_by IS NULL) OR (cancelled_at IS NOT NULL)) AND ' +
          "((cancelled_at IS NULL) OR (cancelled_by IS NOT NULL) OR (kind <> 'ADMIN'::exit_kind)) AND " +
          '((cancel_reason IS NULL) OR ((char_length(btrim(cancel_reason)) >= 3) AND (char_length(btrim(cancel_reason)) <= 500)))))',
      },
    ]);
    // The claim's trigger: before each insert, enabled, an invoker with search_path pinned, not
    // PUBLIC's to run.
    const [trigger] = await app.$queryRaw<
      { def: string; enabled: string; definer: boolean; temp_last: boolean; runners: string[] }[]
    >`
      SELECT pg_get_triggerdef(t.oid) AS def, t.tgenabled::text AS enabled,
             p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners
      FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'platform_payment_claims'::regclass AND NOT t.tgisinternal`;
    expect(trigger).toEqual({
      def: 'CREATE TRIGGER platform_payment_claims_guard BEFORE INSERT ON public.platform_payment_claims FOR EACH ROW EXECUTE FUNCTION payment_claim_guard()',
      enabled: 'O',
      definer: false,
      temp_last: true,
      runners: [],
    });
    // Who writes a claim's decision, a payment, the exits' cancel: by the body's text.
    expect(await tableWritersIn(app, 'platform_payment_claims')).toEqual([
      'function platform_approve_payment_claim(uuid,integer,text)',
      'function platform_reject_payment_claim(uuid,text,text)',
    ]);
    expect(await tableWritersIn(app, 'platform_payments')).toEqual([
      'function billing_record_payment(uuid,integer,text,text,date,text,uuid)',
    ]);
    expect(
      await callersOf(
        app,
        'billing_record_payment(uuid, integer, text, text, date, text, uuid)',
        'billing_record_payment',
      ),
    ).toEqual([
      'function platform_approve_payment_claim(uuid,integer,text)',
      'function platform_record_payment(uuid,integer,text,text,date,text)',
    ]);
    expect(await callersOf(app, 'billing_lift(uuid)', 'billing_lift')).toEqual([
      'function billing_record_payment(uuid,integer,text,text,date,text,uuid)',
      'function platform_system_lift()',
    ]);
    // The review of #218, round 1 (S3): who writes the exits, who cancels one, and who may cancel
    // one naming no admin (the CHECK above allows it for a system exit; only the lift does it).
    expect(await tableWritersIn(app, 'tenant_exits')).toEqual([
      'function auth_archive_due_exit(date)',
      'function billing_lift(uuid)',
      // Self-serve step 5c (SS-5c.1): the unpaid lapse, run by its system function only.
      'function billing_unpaid_lapse(timestamp with time zone,uuid)',
      'function generate_invoices(date,date,text,uuid,platform_actor,text,boolean,uuid)',
      'function platform_cancel_exit(uuid,text,text)',
      'function platform_record_exit(uuid,text,text,date,date,date,date,text)',
      'function platform_system_lapse()',
    ]);
    expect(await cancellersIn(app)).toEqual([
      { fn: 'function billing_lift(uuid)', nameless: true },
      { fn: 'function platform_cancel_exit(uuid,text,text)', nameless: false },
    ]);
    // jantrik_platform on tenant_exits: INSERT and SELECT on the table (X2a), UPDATE on the
    // cancel's columns (X2a) and, from this step only, on delete_after (SS-5b.13); nothing else.
    const [exitGrants] = await app.$queryRaw<{ tbl: string[]; columns: string[] }[]>`
      SELECT ARRAY(SELECT x.privilege_type::text
                   FROM pg_class c, aclexplode(c.relacl) x
                   WHERE c.oid = 'tenant_exits'::regclass
                     AND x.grantee = 'jantrik_platform'::regrole
                   ORDER BY 1) AS tbl,
             ARRAY(SELECT a.attname || ':' || x.privilege_type
                   FROM pg_attribute a, aclexplode(a.attacl) x
                   WHERE a.attrelid = 'tenant_exits'::regclass
                     AND x.grantee = 'jantrik_platform'::regrole
                   ORDER BY 1) AS columns`;
    expect(exitGrants).toEqual({
      tbl: ['INSERT', 'SELECT'],
      columns: [
        'cancel_reason:UPDATE',
        'cancelled_at:UPDATE',
        'cancelled_by:UPDATE',
        'delete_after:UPDATE',
        'updated_at:UPDATE',
      ],
    });
    const fns = await app.$queryRaw<
      { fn: string; definer: boolean; temp_last: boolean; runners: string[]; platform: boolean }[]
    >`
      SELECT p.proname::text AS fn, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('billing_record_payment', 'billing_lift')
      ORDER BY 1`;
    const helper = { definer: false, temp_last: true, runners: [], platform: true };
    expect(fns).toEqual([
      { fn: 'billing_lift', ...helper },
      { fn: 'billing_record_payment', ...helper },
    ]);
    // The platform's definers of this step: jantrik_platform's, for the platform login only (the
    // general checks above), each with exactly its parameters.
    const definers = await app.$queryRaw<{ fn: string; owner: string; runners: string[] }[]>`
      SELECT p.oid::regprocedure::text AS fn, r.rolname::text AS owner,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('platform_set_bkash_number', 'platform_list_payment_claims',
                          'platform_approve_payment_claim', 'platform_reject_payment_claim',
                          'platform_system_lift')
      ORDER BY 1`;
    expect(definers).toEqual(
      [
        'platform_approve_payment_claim(uuid,integer,text)',
        'platform_list_payment_claims(text,integer,integer)',
        'platform_reject_payment_claim(uuid,text,text)',
        'platform_set_bkash_number(text,text)',
        'platform_system_lift()',
      ].map((fn) => ({ fn, owner: 'jantrik_platform', runners: ['jantrik_platform_app'] })),
    );
  });

  // Self-serve step 5c (SS-5c.1, SS-5c.6, SS-5c.9): the unpaid lapse and the invoice SMS are each
  // made by one invoker helper (billing_unpaid_lapse, billing_invoice_reminders: pinned, for
  // jantrik_platform alone, run by their system functions only), at a moment and for one
  // institute the tests choose. An invoice's grace (its effective issue and due days, its lapse
  // day: the review of #220, round 1, S2) is counted in one place, billing_invoice_grace
  // (read-only, also run by the app login for the owner's page, under its row-level security);
  // billing_unpaid_lapse_day reads it for the lapse and the lift (jantrik_platform's), and
  // platform_invoice_grace_due for the platform's invoice pages (a definer that needs an admin's
  // session, read-only: the review of #220, round 2, N-b). The SMS claims
  // are written by their helper alone: no RLS (Jantrik's own record, like the trial reminders'),
  // jantrik_platform's SELECT and INSERT only, one row per invoice and kind. A new writer or
  // caller fails here until a reviewed migration adds it.
  it('the unpaid grace (5c): its helpers, their callers, the SMS claims and their writer', async () => {
    const fns = await app.$queryRaw<
      {
        fn: string;
        definer: boolean;
        volatility: string;
        temp_last: boolean;
        owner: string;
        runners: string[];
        platform: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT p.oid::regprocedure::text AS fn, p.prosecdef AS definer,
             p.provolatile::text AS volatility,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             r.rolname::text AS owner,
             ARRAY(SELECT l FROM unnest(${RUNTIME_LOGINS}::text[]) AS l
                   WHERE has_function_privilege(l, p.oid, 'EXECUTE') ORDER BY 1) AS runners,
             has_function_privilege('jantrik_platform', p.oid, 'EXECUTE') AS platform,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('billing_unpaid_lapse', 'billing_unpaid_lapse_day',
                          'billing_invoice_grace', 'billing_invoice_reminders',
                          'platform_invoice_grace_due', 'platform_system_unpaid_lapse',
                          'platform_system_invoice_reminders')
      ORDER BY 1`;
    const helper = {
      definer: false,
      volatility: 'v',
      temp_last: true,
      owner: 'jantrik_owner',
      runners: [],
      platform: true,
      public_exec: false,
    };
    const system = {
      definer: true,
      volatility: 'v',
      temp_last: true,
      owner: 'jantrik_platform',
      runners: ['jantrik_platform_app'],
      platform: true,
      public_exec: false,
    };
    expect(fns).toEqual([
      { fn: 'billing_invoice_grace(uuid)', ...helper, volatility: 's', runners: ['jantrik_app'] },
      { fn: 'billing_invoice_reminders(timestamp with time zone,uuid)', ...helper },
      { fn: 'billing_unpaid_lapse(timestamp with time zone,uuid)', ...helper },
      { fn: 'billing_unpaid_lapse_day(uuid)', ...helper, volatility: 's' },
      { fn: 'platform_invoice_grace_due(uuid[])', ...system, volatility: 's' },
      { fn: 'platform_system_invoice_reminders()', ...system },
      { fn: 'platform_system_unpaid_lapse()', ...system },
    ]);
    expect(
      await callersOf(app, 'billing_unpaid_lapse(timestamptz, uuid)', 'billing_unpaid_lapse'),
    ).toEqual(['function platform_system_unpaid_lapse()']);
    expect(
      await callersOf(
        app,
        'billing_invoice_reminders(timestamptz, uuid)',
        'billing_invoice_reminders',
      ),
    ).toEqual(['function platform_system_invoice_reminders()']);
    expect(
      await callersOf(app, 'billing_unpaid_lapse_day(uuid)', 'billing_unpaid_lapse_day'),
    ).toEqual([
      'function billing_lift(uuid)',
      'function billing_unpaid_lapse(timestamp with time zone,uuid)',
      'function platform_system_lift()',
    ]);
    expect(await callersOf(app, 'billing_invoice_grace(uuid)', 'billing_invoice_grace')).toEqual([
      'function billing_invoice_reminders(timestamp with time zone,uuid)',
      'function billing_unpaid_lapse(timestamp with time zone,uuid)',
      'function billing_unpaid_lapse_day(uuid)',
      'function platform_invoice_grace_due(uuid[])',
    ]);
    // The lift keeps its callers (5b): the payment's helper and the safety net.
    expect(await callersOf(app, 'billing_lift(uuid)', 'billing_lift')).toEqual([
      'function billing_record_payment(uuid,integer,text,text,date,text,uuid)',
      'function platform_system_lift()',
    ]);
    // The SMS claims: their writer, their grants, no row-level security, one row per invoice and
    // kind.
    expect(await tableWritersIn(app, 'platform_invoice_reminders')).toEqual([
      'function billing_invoice_reminders(timestamp with time zone,uuid)',
    ]);
    const [table] = await app.$queryRaw<
      { rls: boolean; privileges: string[]; indexes: string[] }[]
    >`
      SELECT c.relrowsecurity AS rls,
             ARRAY(SELECT x.grantee::regrole::text || ':' || x.privilege_type
                   FROM aclexplode(c.relacl) x
                   WHERE x.grantee <> c.relowner ORDER BY 1) AS privileges,
             ARRAY(SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i
                   WHERE i.indrelid = c.oid ORDER BY 1) AS indexes
      FROM pg_class c WHERE c.oid = 'platform_invoice_reminders'::regclass`;
    expect(table).toEqual({
      rls: false,
      privileges: ['jantrik_platform:INSERT', 'jantrik_platform:SELECT'],
      indexes: [
        'CREATE UNIQUE INDEX platform_invoice_reminders_once ON public.platform_invoice_reminders USING btree (invoice_id, kind)',
        'CREATE UNIQUE INDEX platform_invoice_reminders_pkey ON public.platform_invoice_reminders USING btree (id)',
      ],
    });
  });

  // Self-serve step 6a (SS-6a.6, SS-6a.8): the sign-up requests are written by the sign-up
  // functions alone. No function sets tenants.origin (review round 1, B-N4): a sign-up's
  // institute is SELF_SERVE from its insert, through the app's insert policy, and no role may
  // update the column.
  it('sign-up: signup_requests and tenants.origin have exactly their writers', async () => {
    expect(await tableWritersIn(app, 'signup_requests')).toEqual([
      // Step 6c: an admin's decisions (SS-6c.4, SS-6c.6, SS-6c.7).
      'function platform_approve_signup(uuid,text,text)',
      'function platform_reject_signup(uuid,text,text)',
      'function platform_release_signup_trial(uuid,text,text)',
      'function platform_system_register_institute(uuid)',
      'function platform_system_signup_failed(uuid,text)',
      'function platform_system_signup_institute(uuid)',
      'function platform_system_signup_open(text,text,text,text,text,text,text,text,text,text[],integer,text)',
      'function platform_system_signup_sweep()',
      'function platform_system_signup_user(uuid,uuid,boolean)',
    ]);
    const origin = await app.$queryRaw<{ fn: string }[]>`
      SELECT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND p.prosrc ~* '(^|[^a-z_])"?origin"?\\s*='
        AND p.prosrc ~* 'update(\\s+only)?\\s+("?public"?\\.)?"?tenants\\M'
      ORDER BY 1`;
    // None: a sign-up's institute is SELF_SERVE from its insert (the policy below), so no function
    // flips an origin (5a-5's commit-time count relies on it, SS-5a2.10).
    expect(origin.map((r) => r.fn)).toEqual([]);
  });

  it('sign-up: the institute is self-serve from its insert, through one narrow policy and one helper', async () => {
    // The helper: a definer of jantrik_platform (the requests are its), pinned, no parameter, run
    // by jantrik_app (its grant) and read by the policy alone: no function calls it.
    const [helper] = await app.$queryRaw<
      {
        owner: string;
        definer: boolean;
        volatile: string;
        config: string[];
        args: string;
        result: string;
        body: string;
      }[]
    >`
      SELECT p.proowner::regrole::text AS owner, p.prosecdef AS definer, p.provolatile::text AS volatile,
             p.proconfig AS config, pg_get_function_arguments(p.oid) AS args,
             pg_get_function_result(p.oid) AS result, p.prosrc AS body
      FROM pg_proc p
      WHERE p.oid = 'public.signup_planned_slug()'::regprocedure`;
    expect(helper).toMatchObject({
      owner: 'jantrik_platform',
      definer: true,
      // VOLATILE: it takes a lock (review round 1, B-S3).
      volatile: 'v',
      config: ['search_path=pg_catalog, public, pg_temp'],
      args: '',
      result: 'text',
    });
    // The context's institute only, a request in USER_READY only, its link name only.
    expect(helper!.body).toContain('(SELECT public.app_current_tenant_id())');
    expect(helper!.body).toContain("r.state = 'USER_READY'");
    expect(helper!.body).toMatch(/^\s*SELECT r\.slug FROM public\.signup_requests r\s/);
    // The request is held (FOR KEY SHARE) until the insert's transaction ends, so a failed try
    // (platform_system_signup_failed, FOR UPDATE) waits for it and then sees the institute.
    expect(helper!.body).toMatch(/\sFOR KEY SHARE\s*$/);
    expect(await callersOf(app, 'signup_planned_slug()', 'signup_planned_slug')).toEqual([
      'policy app_insert_platform_origin on table tenants',
    ]);
    // The policy: still restrictive, for the app's inserts; a SELF_SERVE row must be the context's
    // institute and carry the planned link name.
    const policies = await app.$queryRaw<{ name: string; permissive: string; cmd: string }[]>`
      SELECT policyname AS name, permissive, cmd FROM pg_policies
      WHERE tablename = 'tenants' AND with_check ~ 'signup_planned_slug'
      ORDER BY 1`;
    expect(policies).toEqual([
      { name: 'app_insert_platform_origin', permissive: 'RESTRICTIVE', cmd: 'INSERT' },
    ]);
  });

  it('the writers and cancellers pins find UPDATE ONLY, DELETE FROM ONLY, MERGE INTO, quoted names and a SET tuple', async () => {
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: { writers: string[]; cancellers: { fn: string; nameless: boolean }[] } | undefined;
    const fn = (name: string, body: string) =>
      `CREATE FUNCTION ${name}(p uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
         SET search_path = pg_catalog, public, pg_temp AS $$ BEGIN ${body}; END $$`;
    try {
      await owner.$transaction(async (tx) => {
        for (const sql of [
          fn(
            'p218r2_a_only',
            `UPDATE ONLY "public"."tenant_exits"
               SET (cancelled_at, cancelled_by, cancel_reason) = (now(), NULL, 'x x x')
             WHERE id = p`,
          ),
          fn('p218r2_b_delete', 'DELETE FROM ONLY public."tenant_exits" WHERE id = p'),
          fn(
            'p218r2_c_merge',
            `MERGE INTO "tenant_exits" e USING (SELECT p AS id) s ON e.id = s.id
             WHEN MATCHED THEN DELETE`,
          ),
          fn('p218r2_d_quoted', `UPDATE "tenant_exits" SET "cancelled_by" = NULL WHERE id = p`),
        ]) {
          await tx.$executeRawUnsafe(sql);
        }
        const client = tx as unknown as PrismaClient;
        found = {
          writers: await tableWritersIn(client, 'tenant_exits'),
          cancellers: await cancellersIn(client),
        };
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found!.writers).toEqual([
      'function auth_archive_due_exit(date)',
      'function billing_lift(uuid)',
      // Self-serve step 5c (SS-5c.1): the unpaid lapse, run by its system function only.
      'function billing_unpaid_lapse(timestamp with time zone,uuid)',
      'function generate_invoices(date,date,text,uuid,platform_actor,text,boolean,uuid)',
      'function p218r2_a_only(uuid)',
      'function p218r2_b_delete(uuid)',
      'function p218r2_c_merge(uuid)',
      'function p218r2_d_quoted(uuid)',
      'function platform_cancel_exit(uuid,text,text)',
      'function platform_record_exit(uuid,text,text,date,date,date,date,text)',
      'function platform_system_lapse()',
    ]);
    expect(found!.cancellers).toEqual([
      { fn: 'function billing_lift(uuid)', nameless: true },
      { fn: 'function p218r2_a_only(uuid)', nameless: true },
      { fn: 'function p218r2_d_quoted(uuid)', nameless: true },
      { fn: 'function platform_cancel_exit(uuid,text,text)', nameless: false },
    ]);
  });

  // The review of #215, round 2 (S4): a catch-up prices only what the history recorded, so every
  // function that writes what billing_setting() reads (the plan row, the institute's prices and
  // bands, the modules) records the setting after it, or is an exception listed here with its
  // reason. A new writer fails here until a reviewed migration calls billing_record_setting or
  // adds it below.
  it('every function that writes a priced table records the setting history, but the listed exceptions', async () => {
    const rows = await app.$queryRaw<{ fn: string; records: boolean }[]>`
      SELECT w.fn, w.records
      FROM (SELECT DISTINCT pg_describe_object('pg_proc'::regclass, p.oid, 0) AS fn,
                   p.prosrc ~ 'billing_record_setting\\(' AS records
            FROM pg_proc p
            JOIN pg_namespace n ON n.oid = p.pronamespace
            CROSS JOIN unnest(ARRAY['tenant_modules', 'tenant_module_prices',
                                    'tenant_package_bands', 'tenant_subscriptions']) AS t (tbl)
            WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND p.prosrc ~* ('(insert\\s+into|update|delete\\s+from)\\s+(public\\.)?"?' || t.tbl
                               || '\\M')) AS w
      ORDER BY w.fn COLLATE "C"`;
    expect(rows).toEqual([
      // The owner's choice on /billing (as OWNER).
      { fn: 'function billing_apply_subscription(text,text[],text,text)', records: true },
      // Exception (self-serve step 5b, SS-5b.12): the lift moves a lapsed trial's billing start
      // to its own day, a date and no price; nothing priced changes, and the month's promise
      // stays (billing_paid: any recorded row would end it).
      { fn: 'function billing_lift(uuid)', records: false },
      // Exception: registers a platform-made institute, for which nothing is recorded (only a
      // self-serve institute has a history; step 6a's sign-up registers one with
      // platform_system_register_institute, its own exception below).
      {
        fn: 'function platform_register_institute(uuid,text,text,jsonb,integer,integer,uuid,timestamp with time zone,text,integer,integer,date,integer,integer,jsonb,text)',
        records: false,
      },
      // Its ACTIVATE records a starting row; SUSPEND and REACTIVATE change nothing priced.
      { fn: 'function platform_set_institute_status(uuid,text,text,text)', records: true },
      // Exception: the student and staff limits, which no price reads.
      { fn: 'function platform_set_limits(uuid,integer,integer,text)', records: false },
      { fn: 'function platform_set_module(uuid,text,boolean,text)', records: true },
      // Exception (self-serve step 6a, SS-6a.8): a sign-up's plan row, a self-serve TRIAL with
      // no price, no plan name and no package (its trial end and SMS ceiling only). As for
      // trial_set_module below: no trial day is billed, and every way out into billing (a
      // subscription, an activation, a lapsed trial's choice) writes a starting row.
      { fn: 'function platform_system_register_institute(uuid)', records: false },
      // Exception: an invoker whose two callers (platform_set_plan, billing_apply_subscription,
      // pinned above) record once after it, so no step between is ever in force.
      {
        fn: 'function set_plan(uuid,text,text,jsonb,integer,integer,uuid,timestamp with time zone,text,integer,integer,date,date,text,uuid,platform_actor,text,uuid,jsonb)',
        records: false,
      },
      // Exception: a self-serve TRIAL's own switch (no open exit): no trial day is billed, and
      // every way out into billing (a subscription, an activation, a lapsed trial's choice)
      // writes a starting row.
      { fn: 'function trial_set_module(text,boolean)', records: false },
    ]);
  });

  // The same review: any function jantrik_auth owns may run that helper, so its callers are pinned
  // as the billing helper's are (by the body's text, or any object's recorded dependency). A second
  // caller fails until it is added here, in a reviewed migration.
  it('only trial_set_module calls the platform audit helper of a trial switch', async () => {
    expect(
      await callersOf(
        app,
        'trial_module_platform_audit(module_key, boolean)',
        'trial_module_platform_audit',
      ),
    ).toEqual(['function trial_set_module(text,boolean)']);
    // The check finds a caller in every kind of body, and one that is no function (probed in a
    // rolled-back transaction): the reviewer's policy for jantrik_auth (review of #214, round 2,
    // N1), on a table of the probe's own, so no other test file waits on tenant_modules' lock.
    const owner = ownerClient();
    class Rollback extends Error {}
    let found: string[] = [];
    try {
      await owner.$transaction(async (tx) => {
        for (const sql of [
          `CREATE FUNCTION ss4b_probe_plpgsql() RETURNS void LANGUAGE plpgsql AS $$
             BEGIN PERFORM public."trial_module_platform_audit" ('FEES', true); END $$`,
          `CREATE FUNCTION ss4b_probe_return() RETURNS void LANGUAGE sql
             RETURN trial_module_platform_audit('FEES', true)`,
          `CREATE FUNCTION ss4b_probe_atomic() RETURNS void LANGUAGE sql
             BEGIN ATOMIC SELECT trial_module_platform_audit('FEES', true); END`,
          `CREATE TABLE ss4b_probe_t (x int)`,
          `CREATE POLICY ss4b_probe_policy ON ss4b_probe_t AS PERMISSIVE FOR UPDATE TO jantrik_auth
             USING ((SELECT public.trial_module_platform_audit('FEES', true)) IS NULL)`,
        ]) {
          await tx.$executeRawUnsafe(sql);
        }
        found = await callersOf(
          tx as unknown as PrismaClient,
          'trial_module_platform_audit(module_key, boolean)',
          'trial_module_platform_audit',
        );
        throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      await owner.$disconnect();
    }
    expect(found).toEqual([
      'function ss4b_probe_atomic()',
      'function ss4b_probe_plpgsql()',
      'function ss4b_probe_return()',
      'function trial_set_module(text,boolean)',
      'policy ss4b_probe_policy on table ss4b_probe_t',
    ]);
  });

  // The definer bodies use unqualified pg_catalog operators (enum =, text[] || text, …). A more
  // specific operator or function created in public would win over them, so no login role may
  // create anything there (only the NOLOGIN function owners may).
  // P1-J8 review: a temporary object made through an SQL injection outlives the request on a
  // pooled connection, and pg_temp is searched first for relations. No runtime login may create
  // one (the migration revokes TEMPORARY from PUBLIC; the owner keeps it).
  it('no runtime login may create temporary objects', async () => {
    const rows = await app.$queryRaw<{ login: string; temp: boolean }[]>`
      SELECT r AS login, has_database_privilege(r, current_database(), 'TEMPORARY') AS temp
      FROM unnest(${RUNTIME_LOGINS}::text[]) AS r ORDER BY 1`;
    expect(rows.filter((r) => r.temp)).toEqual([]);
    expect(rows).toHaveLength(RUNTIME_LOGINS.length);
  });

  it('no login role can create objects in schema public', async () => {
    const rows = await app.$queryRaw<{ role: string; can_create: boolean }[]>`
      SELECT r.rolname AS role, has_schema_privilege(r.oid, 'public', 'CREATE') AS can_create
      FROM pg_roles r
      WHERE r.rolname IN ('jantrik_app', 'jantrik_ingest_app', 'jantrik_platform_app')
      ORDER BY 1`;
    expect(rows).toEqual([
      { role: 'jantrik_app', can_create: false },
      { role: 'jantrik_ingest_app', can_create: false },
      { role: 'jantrik_platform_app', can_create: false },
    ]);
  });

  // The device receiver (jantrik_ingest_app) runs these SECURITY DEFINER functions (ZKTeco's four
  // and, phase 2 item 10a, the Hikvision terminals' two); any other function owned by
  // jantrik_ingest is a helper that only they call, running as its caller.
  const INGEST_ENTRY_POINTS = [
    'ingest_command_results',
    'ingest_hik_resolve',
    'ingest_hik_store_events',
    'ingest_resolve',
    'ingest_store_punches',
    'ingest_take_commands',
  ];
  // The jantrik_ingest functions the app runs, inside its signed context, never by the receiver's
  // login: the device log import (Tier C, 12 Dec 2026) and the card-punch kiosk's store and
  // heartbeat (phase 2 item 9a, Tier C).
  const APP_INGEST_ENTRY_POINTS = ['import_store_punches', 'kiosk_seen', 'kiosk_store_punches'];

  // By name and by owner: an ingest_* function owned by someone else would escape the context
  // check above, and a jantrik_ingest function under another name would escape this one.
  it('every ingest function is owned by jantrik_ingest, pins search_path and takes no tenant or uuid', async () => {
    const rows = await app.$queryRaw<
      { fn: string; owner: string; definer: boolean; temp_last: boolean; args: string }[]
    >`
      SELECT p.proname AS fn, r.rolname AS owner, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             pg_get_function_arguments(p.oid) AS args
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.proname LIKE 'ingest\_%' OR p.proowner = 'jantrik_ingest'::regrole)`;
    expect(
      rows
        .filter((r) => r.definer)
        .map((r) => r.fn)
        .sort(),
    ).toEqual([...INGEST_ENTRY_POINTS, ...APP_INGEST_ENTRY_POINTS].sort());
    expect(rows.filter((r) => r.owner !== 'jantrik_ingest')).toEqual([]);
    expect(rows.filter((r) => !r.temp_last)).toEqual([]);
    expect(
      rows.filter(
        (r) =>
          !APP_INGEST_ENTRY_POINTS.includes(r.fn) &&
          (/tenant/i.test(r.args) || /\buuid\b/i.test(r.args)),
      ),
    ).toEqual([]);
  });

  // By owner, like the platform check: a migration that copies `GRANT EXECUTE … TO jantrik_app`
  // fails here.
  it('only jantrik_ingest_app may run the ingest functions, jantrik_app only the import and the kiosk, and nobody the helpers', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        app_exec: boolean;
        platform_exec: boolean;
        ingest_exec: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT p.proname AS fn,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform_exec,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proowner = 'jantrik_ingest'::regrole`;
    expect(rows.length).toBeGreaterThan(INGEST_ENTRY_POINTS.length);
    expect(
      rows.filter(
        (r) =>
          r.app_exec !== APP_INGEST_ENTRY_POINTS.includes(r.fn) ||
          r.platform_exec ||
          r.public_exec ||
          r.ingest_exec !== INGEST_ENTRY_POINTS.includes(r.fn),
      ),
    ).toEqual([]);
  });

  // The public admission form (sprint 1 P3b): three definer functions owned by the NOLOGIN
  // jantrik_admission, run by jantrik_app only, and that role's grants exactly as written.
  const ADMISSION_FUNCTIONS = ['admission_lookup', 'admission_public_form', 'admission_submit'];

  it('every admission function is owned by jantrik_admission, pins search_path, and only jantrik_app may run it', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        owner: string;
        definer: boolean;
        temp_last: boolean;
        app_exec: boolean;
        platform_exec: boolean;
        ingest_exec: boolean;
        login_exec: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT p.proname AS fn, r.rolname AS owner, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform_exec,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_exec,
             has_function_privilege('jantrik_login_app', p.oid, 'EXECUTE') AS login_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.proname LIKE 'admission\_%' OR p.proowner = 'jantrik_admission'::regrole)`;
    expect(rows.map((r) => r.fn).sort()).toEqual(ADMISSION_FUNCTIONS);
    expect(
      rows.filter(
        (r) =>
          r.owner !== 'jantrik_admission' ||
          !r.definer ||
          !r.temp_last ||
          !r.app_exec ||
          r.platform_exec ||
          r.ingest_exec ||
          r.login_exec ||
          r.public_exec,
      ),
    ).toEqual([]);
  });

  it('jantrik_admission: NOLOGIN, no login is a member, the owner may SET ROLE to it but not inherit it', async () => {
    const [role] = await app.$queryRaw<
      { login: boolean; superuser: boolean; bypassrls: boolean; members: string[] }[]
    >`
      SELECT r.rolcanlogin AS login, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             ARRAY(SELECT m.rolname || ':' || a.inherit_option || ':' || a.set_option
                   FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member
                   WHERE a.roleid = r.oid ORDER BY 1)::text[] AS members
      FROM pg_roles r WHERE r.rolname = 'jantrik_admission'`;
    expect(role).toEqual({
      login: false,
      superuser: false,
      bypassrls: false,
      members: ['jantrik_owner:false:true'],
    });
  });

  it('jantrik_admission has no CREATE on schema public once the migrations ran (P3b N2, P4)', async () => {
    const [r] = await app.$queryRaw<{ create: boolean }[]>`
      SELECT has_schema_privilege('jantrik_admission', 'public', 'CREATE') AS create`;
    expect(r!.create).toBe(false);
  });

  // A snapshot: widening what the public form's functions may touch fails here.
  it("jantrik_admission's table and column privileges are exactly the plan's", async () => {
    // From the catalogs: information_schema shows only the grants the current login may see.
    const rows = await app.$queryRaw<{ grant: string }[]>`
      SELECT c.relname || ':' || a.privilege_type || ':' || att.attname AS grant
      FROM pg_class c
      JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
      CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_admission'::regrole
      UNION
      SELECT c.relname || ':' || a.privilege_type || ':*'
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_admission'::regrole
      ORDER BY 1`;
    // Every table:privilege with its columns ('*' = the whole table), exactly: any widening, a
    // column or a whole-table grant, fails here (review of P3b, S5).
    const got: Record<string, string[]> = {};
    for (const { grant } of rows) {
      const [table, privilege, column] = grant.split(':') as [string, string, string];
      (got[`${table}:${privilege}`] ??= []).push(column);
    }
    for (const k of Object.keys(got)) got[k]!.sort();
    const cols = (...c: string[]) => [...c].sort();
    expect(got).toEqual({
      'tenants:SELECT': cols('default_locale', 'id', 'name', 'slug', 'status', 'timezone'),
      'institute_profiles:SELECT': cols('name_bn', 'name_en', 'tenant_id'),
      'academic_years:SELECT': cols('id', 'start_date', 'tenant_id'),
      'class_levels:SELECT': cols(
        'id',
        'is_active',
        'name_bn',
        'name_en',
        'sort_order',
        'tenant_id',
      ),
      'study_groups:SELECT': cols(
        'id',
        'is_active',
        'name_bn',
        'name_en',
        'sort_order',
        'tenant_id',
      ),
      'admission_cycles:SELECT': ['*'],
      'admission_cycle_classes:SELECT': ['*'],
      'admission_applications:SELECT': cols(
        'application_no',
        'birth_registration_no',
        'cycle_class_id',
        'cycle_id',
        'date_of_birth',
        'id',
        'name_bn',
        'name_en',
        'name_key',
        'phone',
        'status',
        'submitted_at',
        'tenant_id',
        // P4: the test roll and the published snapshot only, never the draft or a live score.
        'test_roll',
        'result_version',
        'result_merit_position',
        'result_waitlist_position',
        'result_score_h',
        'result_absent',
      ),
      'admission_applications:INSERT': cols(
        'id',
        'tenant_id',
        'cycle_id',
        'cycle_class_id',
        'application_no',
        'source',
        'name_bn',
        'name_en',
        'name_key',
        'date_of_birth',
        'gender',
        'religion',
        'blood_group',
        'birth_registration_no',
        'previous_institute',
        'present_address',
        'permanent_address',
        'father_name_bn',
        'father_name_en',
        'mother_name_bn',
        'mother_name_en',
        'guardian_name_bn',
        'guardian_name_en',
        'guardian_relation',
        'guardian_occupation',
        'phone',
        'submitted_at',
        'created_at',
        'updated_at',
      ),
      'admission_application_photos:INSERT': ['*'],
      'admission_counters:SELECT': ['*'],
      'admission_counters:INSERT': ['*'],
      'admission_counters:UPDATE': cols('last_no', 'updated_at'),
      // Self-serve step 2a (SS-2a.4): whether the institute has the ADMISSION module on.
      'tenant_modules:SELECT': cols('enabled', 'module_key', 'tenant_id'),
    });
  });

  // The gateway signals (sprint 1 P7a2, P7a-B): one definer function owned by the NOLOGIN
  // jantrik_payments, run by jantrik_app only, and that role's grants exactly as written.
  it('the payments function is owned by jantrik_payments, pins search_path, and only jantrik_app may run it', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        owner: string;
        definer: boolean;
        temp_last: boolean;
        app_exec: boolean;
        platform_exec: boolean;
        ingest_exec: boolean;
        login_exec: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT p.proname AS fn, r.rolname AS owner, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform_exec,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_exec,
             has_function_privilege('jantrik_login_app', p.oid, 'EXECUTE') AS login_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.proname LIKE 'payment\_signal\_%' OR p.proowner = 'jantrik_payments'::regrole)`;
    expect(rows.map((r) => r.fn)).toEqual(['payment_signal_record']);
    expect(
      rows.filter(
        (r) =>
          r.owner !== 'jantrik_payments' ||
          !r.definer ||
          !r.temp_last ||
          !r.app_exec ||
          r.platform_exec ||
          r.ingest_exec ||
          r.login_exec ||
          r.public_exec,
      ),
    ).toEqual([]);
  });

  it('jantrik_payments: NOLOGIN, no login is a member, the owner may SET ROLE to it but not inherit it', async () => {
    const [role] = await app.$queryRaw<
      { login: boolean; superuser: boolean; bypassrls: boolean; members: string[] }[]
    >`
      SELECT r.rolcanlogin AS login, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             ARRAY(SELECT m.rolname || ':' || a.inherit_option || ':' || a.set_option
                   FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member
                   WHERE a.roleid = r.oid ORDER BY 1)::text[] AS members
      FROM pg_roles r WHERE r.rolname = 'jantrik_payments'`;
    expect(role).toEqual({
      login: false,
      superuser: false,
      bypassrls: false,
      members: ['jantrik_owner:false:true'],
    });
    // No CREATE on public once the migrations ran, and jantrik_app is not a member (review
    // focus 7): its `TO jantrik_payments` policies never apply to the API.
    const [r] = await app.$queryRaw<{ create: boolean; app_member: boolean }[]>`
      SELECT has_schema_privilege('jantrik_payments', 'public', 'CREATE') AS create,
             pg_has_role('jantrik_app', 'jantrik_payments', 'MEMBER') AS app_member`;
    expect(r).toEqual({ create: false, app_member: false });
  });

  // A snapshot: widening what the signal function may touch fails here (review focus 7).
  it("jantrik_payments's table, column and function privileges and its policies are exactly the plan's", async () => {
    const rows = await app.$queryRaw<{ grant: string }[]>`
      SELECT c.relname || ':' || a.privilege_type || ':' || att.attname AS grant
      FROM pg_class c
      JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
      CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_payments'::regrole
      UNION
      SELECT c.relname || ':' || a.privilege_type || ':*'
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_payments'::regrole
      UNION
      SELECT 'function:' || a.privilege_type || ':' || p.proname
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE p.pronamespace = 'public'::regnamespace AND a.grantee = 'jantrik_payments'::regrole
      ORDER BY 1`;
    const got: Record<string, string[]> = {};
    for (const { grant } of rows) {
      const [table, privilege, column] = grant.split(':') as [string, string, string];
      (got[`${table}:${privilege}`] ??= []).push(column);
    }
    for (const k of Object.keys(got)) got[k]!.sort();
    const cols = (...c: string[]) => [...c].sort();
    expect(got).toEqual({
      'tenants:SELECT': cols('id', 'slug'),
      'payment_intents:SELECT': cols('id', 'student_id', 'tenant_id', 'tran_id'),
      'payment_gateway_events:INSERT': cols(
        'id',
        'tenant_id',
        'intent_id',
        'kind',
        'outcome',
        'tran_id',
        'val_id',
        'fields',
        'source_listed',
        'received_at',
        'created_at',
        'updated_at',
      ),
      // The verified context (the tenant_isolation policies an INSERT checks), the events' CHECK
      // on what a signal may store, and its own function (an owner's entry in its ACL).
      'function:EXECUTE': [
        'app_verified_context',
        'payment_event_fields_ok',
        'payment_signal_record',
      ],
    });
    const policies = await app.$queryRaw<{ policy: string }[]>`
      SELECT c.relname || '.' || p.polname || ':' || p.polcmd::text AS policy
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      WHERE 'jantrik_payments'::regrole = ANY (p.polroles)
      ORDER BY 1`;
    expect(policies.map((p) => p.policy)).toEqual([
      'payment_gateway_events.payments_signal:a',
      'payment_intents.payments_read:r',
      'tenants.payments_read:r',
    ]);
  });

  // The public document verification (sprint 1 P9a, review focus 2): one definer function owned by
  // the NOLOGIN jantrik_verify, run by jantrik_app only, and that role's grants exactly as written.
  it('the verification function is owned by jantrik_verify, pins search_path, and only jantrik_app may run it', async () => {
    const rows = await app.$queryRaw<
      {
        fn: string;
        owner: string;
        definer: boolean;
        temp_last: boolean;
        args: string;
        app_exec: boolean;
        platform_exec: boolean;
        ingest_exec: boolean;
        login_exec: boolean;
        public_exec: boolean;
      }[]
    >`
      SELECT p.proname AS fn, r.rolname AS owner, p.prosecdef AS definer,
             'search_path=pg_catalog, public, pg_temp' = ANY(p.proconfig) AS temp_last,
             pg_get_function_arguments(p.oid) AS args,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_platform_app', p.oid, 'EXECUTE') AS platform_exec,
             has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE') AS ingest_exec,
             has_function_privilege('jantrik_login_app', p.oid, 'EXECUTE') AS login_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND (p.proname = 'document_verify' OR p.proowner = 'jantrik_verify'::regrole)`;
    expect(rows.map((r) => [r.fn, r.args])).toEqual([['document_verify', 'p_code_hash bytea']]);
    expect(
      rows.filter(
        (r) =>
          r.owner !== 'jantrik_verify' ||
          !r.definer ||
          !r.temp_last ||
          !r.app_exec ||
          r.platform_exec ||
          r.ingest_exec ||
          r.login_exec ||
          r.public_exec,
      ),
    ).toEqual([]);
    // The validity rule it calls: invoker rights, run by jantrik_verify only (and its owner).
    const [validity] = await app.$queryRaw<
      { definer: boolean; app_exec: boolean; verify_exec: boolean; public_exec: boolean }[]
    >`
      SELECT p.prosecdef AS definer,
             has_function_privilege('jantrik_app', p.oid, 'EXECUTE') AS app_exec,
             has_function_privilege('jantrik_verify', p.oid, 'EXECUTE') AS verify_exec,
             COALESCE(EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                              WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'), true)
               AS public_exec
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'document_validity'`;
    expect(validity).toEqual({
      definer: false,
      app_exec: false,
      verify_exec: true,
      public_exec: false,
    });
  });

  it('jantrik_verify: NOLOGIN, no login is a member, the owner may SET ROLE to it but not inherit it', async () => {
    const [role] = await app.$queryRaw<
      { login: boolean; superuser: boolean; bypassrls: boolean; members: string[] }[]
    >`
      SELECT r.rolcanlogin AS login, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             ARRAY(SELECT m.rolname || ':' || a.inherit_option || ':' || a.set_option
                   FROM pg_auth_members a JOIN pg_roles m ON m.oid = a.member
                   WHERE a.roleid = r.oid ORDER BY 1)::text[] AS members
      FROM pg_roles r WHERE r.rolname = 'jantrik_verify'`;
    expect(role).toEqual({
      login: false,
      superuser: false,
      bypassrls: false,
      members: ['jantrik_owner:false:true'],
    });
    const [r] = await app.$queryRaw<{ create: boolean; app_member: boolean }[]>`
      SELECT has_schema_privilege('jantrik_verify', 'public', 'CREATE') AS create,
             pg_has_role('jantrik_app', 'jantrik_verify', 'MEMBER') AS app_member`;
    expect(r).toEqual({ create: false, app_member: false });
  });

  // A snapshot: widening what the verification function may read fails here (review focus 2).
  it("jantrik_verify's table, column and function privileges and its policies are exactly the plan's", async () => {
    const rows = await app.$queryRaw<{ grant: string }[]>`
      SELECT c.relname || ':' || a.privilege_type || ':' || att.attname AS grant
      FROM pg_class c
      JOIN pg_attribute att ON att.attrelid = c.oid AND att.attnum > 0 AND NOT att.attisdropped
      CROSS JOIN LATERAL aclexplode(att.attacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_verify'::regrole
      UNION
      SELECT c.relname || ':' || a.privilege_type || ':*'
      FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
      WHERE c.relnamespace = 'public'::regnamespace AND a.grantee = 'jantrik_verify'::regrole
      UNION
      SELECT 'function:' || a.privilege_type || ':' || p.proname
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
      WHERE p.pronamespace = 'public'::regnamespace AND a.grantee = 'jantrik_verify'::regrole
      ORDER BY 1`;
    const got: Record<string, string[]> = {};
    for (const { grant } of rows) {
      const [table, privilege, column] = grant.split(':') as [string, string, string];
      (got[`${table}:${privilege}`] ??= []).push(column);
    }
    for (const k of Object.keys(got)) got[k]!.sort();
    const cols = (...c: string[]) => [...c].sort();
    expect(got).toEqual({
      'issued_documents:SELECT': cols(
        'tenant_id',
        'student_id',
        'kind',
        'serial_year',
        'serial_no',
        'verify_code_hash',
        'student_name_bn',
        'student_name_en',
        'class_label_bn',
        'class_label_en',
        'issued_on',
        'revoked_at',
      ),
      'tenants:SELECT': cols('id', 'name', 'status'),
      'students:SELECT': cols('deleted_at', 'id', 'status', 'tenant_id'),
      // The hashes the purge keeps of a deleted institute's papers (proposed, decisions-pending
      // VX-c).
      'exit_document_codes:SELECT': cols('code_hash', 'institute_id'),
      // The validity rule, and its own function (an owner's entry in its ACL).
      'function:EXECUTE': ['document_validity', 'document_verify'],
    });
    const policies = await app.$queryRaw<{ policy: string }[]>`
      SELECT c.relname || '.' || p.polname || ':' || p.polcmd::text AS policy
      FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      WHERE 'jantrik_verify'::regrole = ANY (p.polroles)
      ORDER BY 1`;
    expect(policies.map((p) => p.policy)).toEqual([
      'issued_documents.verify_read:r',
      'students.verify_read:r',
      'tenants.verify_read:r',
    ]);
  });

  // Review of #56, 6: the snapshot above pins direct grants only. What the role can actually do,
  // through PUBLIC or any role it is a member of, is swept here as for jantrik_login_app: a member
  // of no role, owns no relation (only its function), writes nothing, reads only those columns of
  // those four tables, and runs no function but its own and the validity rule (those PUBLIC may
  // run aside).
  it("jantrik_verify is a member of no role and its effective privileges are only the plan's", async () => {
    const [role] = await app.$queryRaw<{ roles: string[]; owned: bigint; functions: bigint }[]>`
      SELECT ARRAY(SELECT m.roleid::regrole::text FROM pg_auth_members m
                   WHERE m.member = r.oid) AS roles,
             (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid) AS owned,
             (SELECT count(*) FROM pg_proc p WHERE p.proowner = r.oid) AS functions
      FROM pg_roles r WHERE r.rolname = 'jantrik_verify'`;
    expect(role).toEqual({ roles: [], owned: 0n, functions: 1n });
    const writes = await app.$queryRaw<{ name: string }[]>`
      SELECT c.relname::text AS name
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        AND CASE WHEN c.relkind = 'S'
                 THEN has_sequence_privilege('jantrik_verify', c.oid, 'USAGE, SELECT, UPDATE')
                 ELSE has_table_privilege('jantrik_verify', c.oid,
                        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   OR has_any_column_privilege('jantrik_verify', c.oid, 'INSERT, UPDATE, REFERENCES')
            END`;
    expect(writes).toEqual([]);
    const reads = await app.$queryRaw<{ col: string }[]>`
      SELECT c.relname || '.' || a.attname AS col
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND has_column_privilege('jantrik_verify', c.oid, a.attnum, 'SELECT')
      ORDER BY 1`;
    expect(reads.map((r) => r.col)).toEqual(
      [
        ...[
          'class_label_bn',
          'class_label_en',
          'issued_on',
          'kind',
          'revoked_at',
          'serial_no',
          'serial_year',
          'student_id',
          'student_name_bn',
          'student_name_en',
          'tenant_id',
          'verify_code_hash',
        ].map((c) => `issued_documents.${c}`),
        ...['code_hash', 'institute_id'].map((c) => `exit_document_codes.${c}`),
        ...['deleted_at', 'id', 'status', 'tenant_id'].map((c) => `students.${c}`),
        ...['id', 'name', 'status'].map((c) => `tenants.${c}`),
      ].sort(),
    );
    const functions = await app.$queryRaw<{ fn: string }[]>`
      SELECT p.proname::text AS fn
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND has_function_privilege('jantrik_verify', p.oid, 'EXECUTE')
        AND NOT has_function_privilege('public', p.oid, 'EXECUTE')
      ORDER BY 1`;
    expect(functions.map((f) => f.fn)).toEqual(['document_validity', 'document_verify']);
  });

  // The receiver parses internet input without a login: whatever it does goes through the
  // functions above, never a table or another definer function.
  it('jantrik_ingest_app has no privilege on any table, column or sequence, and no role', async () => {
    const granted = await app.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name
      FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
        -- CASE: has_sequence_privilege raises on a non-sequence, whatever the order.
        AND CASE WHEN c.relkind = 'S'
                 THEN has_sequence_privilege('jantrik_ingest_app', c.oid, 'USAGE, SELECT, UPDATE')
                 ELSE has_table_privilege('jantrik_ingest_app', c.oid,
                        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   OR has_any_column_privilege('jantrik_ingest_app', c.oid,
                        'SELECT, INSERT, UPDATE, REFERENCES')
            END
      UNION ALL
      SELECT p.proname
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
        AND p.proowner <> 'jantrik_ingest'::regrole
        AND has_function_privilege('jantrik_ingest_app', p.oid, 'EXECUTE')`;
    expect(granted).toEqual([]);
    const [role] = await app.$queryRaw<
      { superuser: boolean; bypassrls: boolean; roles: string[]; owned: bigint }[]
    >`
      SELECT r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
             ARRAY(SELECT m.roleid::regrole::text FROM pg_auth_members m
                   WHERE m.member = r.oid) AS roles,
             (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid) AS owned
      FROM pg_roles r WHERE r.rolname = 'jantrik_ingest_app'`;
    expect(role).toEqual({ superuser: false, bypassrls: false, roles: [], owned: 0n });
  });
});
