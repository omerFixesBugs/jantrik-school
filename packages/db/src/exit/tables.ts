// The data inventory of "an institute leaves" (docs/exit.md, docs/plans/institute-exit-export-delete.md
// → Data inventory): every table of the schema in exactly one class. The full export (X1) writes
// the exported classes; the purge (X2) will delete by class. `test/exit-classification.test.ts`
// fails when a table of the schema is missing here, so a new table is classified when it is added.

/**
 * - `INSTITUTE`: the institute's own data (tenant tables). Exported; deleted by the purge.
 * - `WORKING`: counters and working rows (tenant tables). Exported as context; deleted.
 * - `JANTRIK_ACCOUNTS`: Jantrik's billing of the institute (tenant tables). Exported (the
 *   institute's invoices); kept for the legal period after the purge (X-H).
 * - `PERSON`: global rows of people who may belong to other institutes too. Not exported as tables
 *   (the institute's view of them is its own memberships, staff profiles and guardians; global
 *   names stay private, decision #5); deleted only when nothing links them elsewhere (X-G).
 * - `JANTRIK`: Jantrik's own global tables, and the `tenants` row. Never exported; kept (the
 *   `tenants` row becomes a tombstone in X2).
 */
export type ExitTableClass = 'INSTITUTE' | 'WORKING' | 'JANTRIK_ACCOUNTS' | 'PERSON' | 'JANTRIK';

export const EXPORTED_CLASSES: ReadonlySet<ExitTableClass> = new Set([
  'INSTITUTE',
  'WORKING',
  'JANTRIK_ACCOUNTS',
]);

/** A column of raw bytes written as files of the export instead of a CSV cell. */
export interface ExitFileColumn {
  /** The bytea column. */
  bytes: string;
  /** The column naming the file (its id), and the one holding its MIME type. */
  name: string;
  mime: string;
  /** The folder under `files/`. */
  dir: string;
}

export interface ExitTable {
  class: ExitTableClass;
  /** Columns never exported, with the reason the export's README gives. */
  exclude?: Readonly<Record<string, string>>;
  /**
   * Columns whose name looks like a secret (SECRET_LIKE_COLUMN) that were checked and are the
   * institute's own data, with why.
   */
  reviewed?: Readonly<Record<string, string>>;
  /** Raw bytes written under files/ (the CSV keeps the other columns). */
  file?: ExitFileColumn;
  /**
   * The bytes are reached through the API's FileStore (stored_files: only PostgresFileStore
   * touches that table, docs/files.md), not read by the generic table reader.
   */
  fileStore?: true;
}

const institute: ExitTable = { class: 'INSTITUTE' };
const working: ExitTable = { class: 'WORKING' };
const accounts: ExitTable = { class: 'JANTRIK_ACCOUNTS' };
const person: ExitTable = { class: 'PERSON' };
const jantrik: ExitTable = { class: 'JANTRIK' };

/**
 * Names of columns that may hold a credential, a key or its fingerprint, a token, a one-time or
 * verification code, or a link that opens something. Every such column of an exported table must
 * be excluded or reviewed (the classification test). It errs towards flagging: a plain column it
 * catches costs one `reviewed` line, a secret it misses goes out in every export. It sees names
 * only: any other new column of a classified table is exported as it is (docs/exit.md).
 */
export const SECRET_LIKE_COLUMN = new RegExp(
  [
    // Hashes, ciphertexts and what makes or checks them.
    'hash',
    'cipher',
    'encrypt',
    'digest',
    'secret',
    'pepper',
    'nonce',
    'salt',
    '(^|_)iv$',
    'hmac',
    '(^|_)mac$',
    '(^|_)sign',
    'private',
    // Keys, their ids and fingerprints (key, api_key, key_id, key_fp, code_key_fp…).
    'session_key',
    'api_key',
    'private_key',
    '(^|_)key$',
    '(^|_)keys$',
    '(^|_)key_',
    '(^|_)fp(_|$)',
    'fingerprint',
    // Tokens, sessions and what signs a person in.
    'token',
    'jwt',
    'bearer',
    'cookie',
    'auth',
    'session_ref',
    'credential',
    'ticket',
    'challenge',
    'magic',
    // Passwords, PINs, one-time and verification codes (not verified_at or is_verified: a state).
    'pass(word|wd|code|phrase)',
    'pwd',
    '(^|_)pin$',
    'pin_?code',
    'otp',
    'access_code',
    '(^|_)one_?time',
    'recovery',
    '(^|_)reset',
    'verif(?!ied)',
    '(login|backup|confirm(ation)?|activation|invit(e|ation)|security)_?codes?',
    '(^|_)qr(_|$)',
    // Addresses, which may carry a signed or live link.
    '(^|_)(url|uri|link)s?$',
  ].join('|'),
  'i',
);

export const EXIT_TABLES: Readonly<Record<string, ExitTable>> = {
  // ── Setup ──
  academic_years: institute,
  branches: institute,
  shifts: institute,
  class_levels: institute,
  sections: institute,
  study_groups: institute,
  subjects: institute,
  subject_components: {
    class: 'INSTITUTE',
    reviewed: {
      key: 'the part’s short name (theory, practical), not a key',
    },
  },
  subject_pass_groups: institute,
  grading_schemes: institute,
  grade_bands: institute,
  // Flexible assessment: the institute's schemes and which class or subject uses which (FA1);
  // the small assessments (class tests, homework…) and their marks (FA2).
  assessment_schemes: {
    class: 'INSTITUTE',
    reviewed: { preset_key: 'the name of the preset a scheme was copied from (standard…)' },
  },
  assessment_scheme_assignments: institute,
  assessments: {
    class: 'INSTITUTE',
    reviewed: {
      term_key: "the term's name in its scheme (annual, half-yearly…)",
      component_key: "the part's name in its scheme (class tests, homework…)",
    },
  },
  assessment_marks: institute,
  // Which scheme a published result used (FA3): term keys are the scheme's own short keys.
  assessment_scheme_uses: {
    class: 'INSTITUTE',
    reviewed: { term_keys: 'the terms of its scheme a published result counted (annual…)' },
  },
  // A teacher's copy of a scheme for one section, waiting for or given approval (FA3b).
  assessment_scheme_overrides: institute,
  holidays: institute,
  tenant_labels: {
    class: 'INSTITUTE',
    reviewed: {
      key: 'which label (section, class…), not a key',
    },
  },
  tenant_modules: {
    class: 'INSTITUTE',
    reviewed: {
      module_key: 'which module (ATTENDANCE, FEES…)',
    },
  },
  // Phase 2 item 1: an owner's requests for a trial of a module the institute does not have.
  module_trial_requests: {
    class: 'INSTITUTE',
    reviewed: {
      module_key: 'which module was asked for (HIFZ, DIARY…)',
    },
  },
  student_settings: institute,
  appearance_settings: institute,
  institute_profiles: {
    class: 'INSTITUTE',
    reviewed: {
      head_signature_file_id:
        'which stored image is the head’s signature (the image is under files/signature)',
      head_signature_file_kind: 'always SIGNATURE (the kind-bound foreign key)',
    },
  },
  section_teachers: institute,
  section_subject_teachers: institute,

  // ── People ──
  students: institute,
  // A student's code given up when it was changed (SID-2); never given again.
  retired_student_codes: institute,
  guardians: institute,
  student_guardians: institute,
  enrolments: institute,
  student_subject_choices: institute,
  memberships: institute,
  staff_profiles: institute,

  // ── Attendance and devices ──
  attendance_settings: institute,
  attendance_sessions: institute,
  attendance_records: institute,
  staff_attendance_days: institute,
  // Phase 2 item 10a: a Hikvision terminal's key and digest password, as hashes (credentials).
  attendance_devices: {
    class: 'INSTITUTE',
    exclude: {
      hik_key_hash: 'the SHA-256 of a Hikvision terminal’s key (a credential: never exported)',
      hik_digest_ha1:
        'the digest hash of a Hikvision terminal’s password (a credential: never exported)',
    },
  },
  device_people: institute,
  device_commands: institute,
  device_punches: {
    class: 'INSTITUTE',
    reviewed: {
      verify_type: 'how the device identified the person (finger, card, face: its own code)',
    },
  },
  device_source_ips: institute,
  // Device log imports (12 Dec 2026): who imported which file for which device, and the counts.
  device_log_imports: institute,
  // Phase 2 item 9b-1: the RFID cards students and staff hold, ended ones too (history, kept like
  // device_people).
  person_cards: institute,
  // Phase 2 item 9c: the tablets paired as kiosk logins (which kiosk, who paired it, when, last
  // used, revoked): working rows, exported as context. The token's hash never leaves.
  kiosk_credentials: {
    class: 'WORKING',
    exclude: {
      token_hash: 'the SHA-256 of a tablet’s kiosk login token (a credential: never exported)',
    },
  },

  // ── Exams and results ──
  exam_rooms: institute,
  // Workload item 10a: the report card comment bank.
  exam_remark_snippets: institute,
  // Phase 2 item 2a: the question bank's chapters and questions (a picture is a stored file, under
  // files/ like the others).
  question_chapters: institute,
  questions: institute,
  // Phase 2 item 2b: the papers built from the bank, their questions (with the copy each locked
  // paper keeps) and their MCQ sets with the keys.
  question_papers: institute,
  question_paper_items: institute,
  question_paper_sets: institute,
  // Exam tools part 3a: the OMR keys (per exam subject, MCQ part and set) and the students' answers
  // confirmed into the MCQ marks (no picture, ET-5).
  omr_keys: {
    class: 'INSTITUTE',
    reviewed: { part_key: "the exam subject's MCQ part it is for (MCQ, P1_MCQ…)" },
  },
  omr_scans: {
    class: 'INSTITUTE',
    reviewed: { part_key: "the exam subject's MCQ part the answers are for (MCQ, P1_MCQ…)" },
  },
  exams: institute,
  exam_classes: {
    class: 'INSTITUTE',
    reviewed: {
      assessment_term_key: 'the term of its assessment scheme the exam closes (annual…)',
    },
  },
  exam_subjects: institute,
  exam_subject_components: {
    class: 'INSTITUTE',
    reviewed: {
      key: 'the part’s short name, copied from the subject',
    },
  },
  exam_subject_pass_groups: institute,
  exam_candidates: institute,
  exam_invigilations: institute,
  exam_mark_sheets: institute,
  exam_marks: institute,
  exam_results: institute,

  // ── Fees ──
  fee_settings: institute,
  fee_heads: {
    class: 'INSTITUTE',
    reviewed: {
      one_time_from: 'the date from which a one-time fee is charged to new admissions',
    },
  },
  fee_terms: institute,
  fee_amounts: institute,
  fee_concessions: institute,
  fee_sibling_groups: institute,
  fee_sibling_members: institute,
  fee_mobile_accounts: institute,
  fee_dues: {
    class: 'INSTITUTE',
    reviewed: {
      period_key: 'the fee period (a month or a term), not a key',
    },
  },
  fee_fine_waivers: institute,
  fee_payments: institute,
  fee_payment_allocations: institute,
  fee_mobile_submissions: institute,
  fee_mobile_submission_dues: institute,

  // ── Online payments (P7) ──
  payment_gateway_accounts: {
    class: 'INSTITUTE',
    exclude: {
      credentials_ciphertext:
        'the SSLCommerz store ID and password, encrypted with Jantrik’s key; the owner has them from SSLCommerz',
      key_version: 'which version of Jantrik’s key encrypted those credentials (internal)',
    },
    reviewed: {
      credentials_hint: 'four characters of the store ID, shown to the owner on the setup page',
      credentials_updated_at: 'when the credentials were saved',
      credentials_updated_by_id: 'who saved them',
      credentials_version: 'a counter of saves',
    },
  },
  payment_intents: {
    class: 'INSTITUTE',
    exclude: {
      session_ref: 'the gateway’s checkout session for the payment page (a live link while open)',
      checkout_url: 'the gateway’s payment page address for that session',
    },
  },
  payment_intent_dues: institute,
  payment_gateway_events: institute,
  payment_signal_reviews: institute,

  // ── Admission (P3, P4) ──
  admission_cycles: institute,
  admission_cycle_classes: {
    class: 'INSTITUTE',
    reviewed: {
      merit_inputs_hash: 'a fingerprint of the merit list’s inputs (a stale-list check), no secret',
    },
  },
  admission_applications: {
    class: 'INSTITUTE',
    reviewed: {
      name_key: 'the applicant’s name folded for the duplicate check',
    },
  },
  admission_application_photos: {
    class: 'INSTITUTE',
    file: { bytes: 'bytes', name: 'application_id', mime: 'mime', dir: 'admission-photo' },
  },
  // Phase 2 item 3: the admission CRM's enquiries, where they came from, and their timeline.
  admission_lead_sources: institute,
  admission_leads: {
    class: 'INSTITUTE',
    reviewed: {
      name_key: 'the child’s name folded for the duplicate check',
    },
  },
  admission_lead_activities: institute,
  // Phase 2 item 4: the library's rules, categories, keepers, catalogue, copies and loans (the
  // loans link students and staff, kept like attendance_records).
  library_settings: institute,
  library_categories: institute,
  library_keepers: institute,
  library_titles: {
    class: 'INSTITUTE',
    reviewed: { authors: 'the book’s writers, as catalogued' },
  },
  library_copies: institute,
  library_loans: institute,
  // Phase 2 item 5: transport's vehicles (drivers' contacts), routes, stops and the students'
  // assignments (history, kept like attendance_records).
  transport_vehicles: {
    class: 'INSTITUTE',
    reviewed: {
      registration_key:
        'the registration number written plainly for the duplicate check, not a key',
    },
  },
  transport_routes: institute,
  transport_stops: institute,
  transport_assignments: institute,
  // Phase 2 item 6: the asset register's tag counter, categories, locations, assets and their log
  // (custodians are staff, kept like the library's keepers). No money.
  asset_settings: institute,
  asset_categories: institute,
  asset_locations: institute,
  assets: institute,
  asset_log_entries: institute,
  // Phase 2 item 7b: the institute's support tickets and their threads (what it asked Jantrik and
  // Jantrik's answers). Which Jantrik admin wrote a reply is Jantrik's staff, not the institute's
  // data: the institute sees "Jantrik support" (P2-7b.5).
  support_tickets: institute,
  support_ticket_messages: {
    class: 'INSTITUTE',
    exclude: {
      platform_admin_id:
        "which Jantrik staff member wrote a reply (Jantrik's, not the institute's)",
    },
    reviewed: {
      ticket_id:
        'the support ticket the message belongs to (a support ticket, not an access ticket)',
      author: 'who wrote it: the institute or Jantrik (INSTITUTE, PLATFORM)',
      author_user_id: 'the institute member who wrote it (a person, not an authentication value)',
    },
  },
  // The owner's decision of 20 Dec 2026: the screenshots the institute attached to its messages
  // (which file, which message, its place on the ticket). The images themselves are its stored
  // files, exported under files/support-screenshot/.
  support_ticket_screenshots: {
    class: 'INSTITUTE',
    reviewed: {
      ticket_id:
        'the support ticket the screenshot belongs to (a support ticket, not an access ticket)',
    },
  },
  // Phase 2 item 7a: the recycle bin. A deleted question, draft paper or routine version is still
  // the institute's work for its 30 days (P2-7a.1): the snapshot is exported with the item.
  recycle_bin_items: institute,

  // ── Promotion (P5) ──
  promotion_runs: institute,
  promotion_run_students: institute,

  // ── Notices and broadcasts (P6) ──
  notices: institute,
  notice_targets: institute,
  notice_reads: institute,
  sms_broadcasts: institute,
  sms_broadcast_targets: institute,
  // Item 8c: the institute's website draft (settings, pages, public notices, the gallery; the
  // pictures are stored files, under files/ like the others). A site goes offline with the
  // institute (P2-8c.10, phase 3).
  website_settings: {
    class: 'INSTITUTE',
    reviewed: {
      map_url: "the institute's own link to a map, written for its public site, not a secret",
      social_links:
        "the institute's own public social pages (network and https link), not a secret",
    },
  },
  website_pages: institute,
  website_posts: institute,
  website_gallery_items: institute,
  // Phase 2a: the people page's people (names, designations, an optional gallery picture; no
  // phone or e-mail column) and the institute's own pages.
  website_people: institute,
  website_own_pages: institute,
  // Phase 2b: the publish history (each publish and each "take offline"; who, when, the size and
  // the hash). The snapshots stay out (P2-8c.34): up to 4 MB each, hundreds of them.
  website_publications: {
    class: 'INSTITUTE',
    exclude: {
      snapshot:
        "the published copy of the website's own text and settings, already exported from the draft tables (website_settings, website_pages, website_posts, website_people, website_own_pages, website_gallery_items)",
    },
    reviewed: {
      snapshot_hash:
        'the SHA-256 of the published snapshot (tells whether the draft changed since), not a secret',
    },
  },

  // ── Documents (P8) ──
  document_templates: {
    class: 'INSTITUTE',
    reviewed: {
      source_preset_key: 'the preset it was copied from',
    },
  },
  document_template_versions: institute,
  // Workload item 2 (DR-A): guardians' requests for a TC or a testimonial, and their decisions.
  document_requests: institute,
  // DR-B: the fee for each kind of request (its fee head and amount).
  document_request_fees: institute,
  document_template_assets: institute,
  // The register of issued documents (P9a, classified at chain-link time): the institute's record
  // of what it issued (serials, the snapshot, prints, revocations).
  issued_documents: {
    class: 'INSTITUTE',
    exclude: {
      verify_code_hash:
        'the hash the public QR check looks a code up by: Jantrik’s verification lookup, not institute data',
      code_key_fp: 'the fingerprint of Jantrik’s verification-code key at issue (internal)',
    },
  },

  // ── Madrasa pack (1b Hifz, 1c Hijri dates, 2a donations, 2b boarding; classified at chain-link
  // time) ──
  // Hifz: the lessons heard and each student's para states, the institute's own records.
  hifz_lessons: institute,
  hifz_para_status: institute,
  // The Hijri date setting, a setting like appearance_settings.
  calendar_settings: institute,
  // ── Build program item 1 (the Qawmi structure, docs/madrasa.md) ──
  // The departments grouping the classes, and how new academic years are proposed: the
  // institute's own setup and setting.
  departments: institute,
  academic_year_settings: institute,
  // ── Build program item 2 (daily lesson evaluation, docs/lesson-evaluation.md) ──
  // A subject's books and the lesson marks given: the institute's own setup and records.
  subject_books: institute,
  lesson_evaluations: institute,
  // ── Build program item 3 (accounts, docs/accounts.md) ──
  // The books: settings, the chart, funds, vouchers and their lines: the institute's own accounts.
  accounts_settings: institute,
  account_groups: {
    class: 'INSTITUTE',
    reviewed: {
      system_key: "which default group it is (e.g. FEES): the chart's own name, no secret",
    },
  },
  accounts: {
    class: 'INSTITUTE',
    reviewed: {
      system_key: "which default account it is (e.g. CASH): the chart's own name, no secret",
    },
  },
  account_funds: institute,
  vouchers: {
    class: 'INSTITUTE',
    exclude: {
      created_xact: 'the database transaction that created the voucher (an internal guard, xid8)',
    },
    reviewed: {
      source_key:
        'the fee payment or donation a posted voucher records (fee-payment:<id>), no secret',
    },
  },
  voucher_lines: institute,
  // ── Build program item 4 (payroll, docs/payroll.md) ──
  // Salaries are the institute's own records: settings, components, who is on payroll and their
  // payout accounts, structures, runs, payslips and their lines. Exported, and deleted at exit.
  payroll_settings: institute,
  payroll_components: {
    class: 'INSTITUTE',
    reviewed: {
      system_key: 'which component the pay engine knows (e.g. BASIC): a fixed name, no secret',
    },
  },
  payroll_employees: institute,
  payroll_structures: {
    class: 'INSTITUTE',
    exclude: {
      created_xact: 'the database transaction that wrote the version (an internal guard, xid8)',
    },
  },
  payroll_structure_lines: institute,
  payroll_runs: institute,
  payroll_payslips: institute,
  payroll_payslip_lines: institute,
  // 4b: payouts recorded (nothing is sent anywhere), advances and loans, their cash repayments.
  payroll_payouts: institute,
  payroll_advances: institute,
  payroll_advance_repayments: institute,
  // 3b: what became of each fees or donations money event in the books, and where the money goes.
  accounts_postings: {
    class: 'INSTITUTE',
    reviewed: {
      source_key: 'the fee payment or donation the posting records (fee-payment:<id>), no secret',
    },
  },
  accounts_posting_maps: institute,
  // ── Build program item 5 (the Hifz register, docs/hifz.md) ──
  // Each lesson's lokma, the daily tilawat and remarks, the weekly shabina and the Hifz setting:
  // the institute's own records and setting.
  hifz_lesson_prompts: institute,
  hifz_tilawat_records: institute,
  hifz_shabina_weeks: institute,
  hifz_settings: institute,
  // ── Build program item 7 (board registration, docs/plans/board-registration.md) ──
  // The boards (with the madrasa's Ilhaq number), their marhalas, exam years, each year's lists
  // (the markaz and the board's fees, information only) and the registered candidates with the
  // form's copy of their names: the institute's own records.
  exam_boards: institute,
  exam_board_marhalas: institute,
  board_exam_years: institute,
  board_registration_lists: institute,
  board_candidates: institute,
  // ── Build program item 9 (the class routine, docs/plans/class-routine.md) ──
  // The class rooms, the routine versions with their bells (periods) and their cells: the
  // institute's own setup and timetable.
  class_rooms: institute,
  routine_versions: institute,
  routine_periods: institute,
  routine_entries: institute,
  routine_substitutions: institute,
  // Donation funds, donors and the money in and out: the institute's own accounts.
  donation_funds: institute,
  donors: institute,
  donations: institute,
  fund_disbursements: institute,
  fund_transfers: institute,
  // Monthly chanda (build program item 6): field collectors, regular donors' pledges and their
  // versions, which months each chanda donation paid, paper receipt books, their issues and leaves.
  donation_collectors: institute,
  donor_pledges: institute,
  donor_pledge_terms: institute,
  donor_pledge_allocations: institute,
  donation_receipt_books: institute,
  donation_book_issues: institute,
  donation_book_leaves: institute,
  // What a request id did (an end, an issue, a return), so a retry is answered, not applied again
  // (DC-23): working rows.
  donation_chanda_requests: working,
  // Boarding and food: rooms, seats, meal plans, members and absences, the institute's records.
  boarding_rooms: institute,
  boarding_allotments: institute,
  meal_plans: institute,
  meal_plan_members: institute,
  meal_absences: institute,
  // ── Build program item 8 (the bazar ledger, docs/plans/bazar-ledger.md) ──
  // The kitchen's bazar and expense entries (voided ones too) and which memo photos belong to
  // which entry: the institute's own accounts. The photos are stored files (files/bazar-memo/).
  bazar_entries: institute,
  bazar_entry_photos: institute,
  // ── Build program item 10a (staff leave, docs/plans/staff-leave.md) ──
  // The institute's leave types and its staff's applications with their decisions, cancel
  // requests and ends: the institute's own staff records.
  staff_leave_types: institute,
  staff_leave_applications: institute,
  // ── Build program item 10b (the class diary, docs/diary.md) ──
  // The sections' homework and class notes, withdrawn ones too: the institute's own records.
  diary_entries: institute,
  // Diary item 11, DI-1: which photo is on which entry (the files themselves: stored_files).
  diary_entry_images: institute,
  // Diary item 11, DI-2: homework checked, per student.
  diary_check_sheets: institute,
  diary_checks: institute,
  // Diary item 11, DI-3a: the evening SMS switch and time.
  diary_settings: institute,
  diary_digest_runs: institute,
  diary_reads: institute,

  // ── Files (P2) ──
  stored_files: {
    class: 'INSTITUTE',
    exclude: { bytes: 'the image itself: written as a file under files/' },
    fileStore: true,
  },

  // ── Logs ──
  sms_logs: {
    class: 'INSTITUTE',
    reviewed: {
      dedupe_key: 'the one-SMS-per-event key (absent:<student>:<date>), no secret',
    },
  },
  audit_logs: institute,

  // ── Working data ──
  student_code_counters: working,
  fee_receipt_counters: working,
  admission_counters: working,
  onboarding_progress: working,
  // Phase 2 item 1: whether an owner hid the dashboard's setup checklist.
  setup_checklist_states: working,
  student_imports: working,
  stored_file_usage: working,
  institute_exports: {
    class: 'WORKING',
    exclude: {
      key_id: 'the fingerprint of Jantrik’s export-file key the file was written with (internal)',
    },
  },
  // The next donation receipt number per fund and year (2a, chain-link time): a counter.
  donation_receipt_counters: {
    class: 'WORKING',
    exclude: {
      issued_xact: 'the database transaction that last moved the counter (an internal guard, xid8)',
    },
  },
  // The next document serial per kind and year (P9a, chain-link time): a counter.
  document_serial_counters: working,
  // The next voucher number per type and year (build program item 3): a counter.
  voucher_counters: {
    class: 'WORKING',
    exclude: {
      issued_xact: 'the database transaction that last moved the counter (an internal guard, xid8)',
    },
  },
  // The next payslip and advance number per year (build program item 4): a counter.
  payroll_number_counters: {
    class: 'WORKING',
    exclude: {
      issued_xact: 'the database transaction that last moved the counter (an internal guard, xid8)',
    },
  },

  // ── Jantrik's accounts of the institute ──
  tenant_subscriptions: accounts,
  // Self-serve step 2b (SS-2b.3): the institute's own price of each module, part of its plan.
  tenant_module_prices: {
    class: 'JANTRIK_ACCOUNTS',
    reviewed: {
      module_key: 'which module the price is for (CORE, ATTENDANCE…)',
    },
  },
  // Self-serve step 2c (SS-2c.4): the institute's copy of its package's bands, part of its plan.
  tenant_package_bands: accounts,
  // Self-serve step 5a (SS-5a.14): the history of its priced setting, what a catch-up line on an
  // invoice is priced from (charging by days). Exported with the invoices; kept as they are.
  tenant_billing_settings: accounts,
  // Its billing ledger: each monthly period billed (by an invoice, or at ৳0), its paid setting and
  // count, and the invoice that billed its catch-up. Kept with the invoices: the same.
  tenant_billing_periods: accounts,
  // Self-serve step 5a-3 (SS-5a3.4): a yearly plan's months, each with the count and setting its
  // year billed, and once decided its own average and the invoice that topped it up. Kept with the
  // ledger: the same.
  tenant_billing_year_months: accounts,
  // Self-serve step 5a-2 (SS-5a2.1): its active students on each day, what its per-student lines
  // and catch-up lines are priced from (the daily average; a day's count is the largest of its
  // rows). Kept with the ledger: the same. Past days' counts only: the app login sees neither
  // today's rows nor when or how a count was taken (the fourth security scan of 30 Dec 2026; the
  // review of #217, round 1, S1), so the export leaves the time and the kind out.
  tenant_student_days: {
    class: 'JANTRIK_ACCOUNTS',
    exclude: {
      kind: 'whether a change or Jantrik’s daily count recorded the row (kept by Jantrik)',
      created_at: 'when Jantrik recorded the count (kept by Jantrik)',
    },
  },
  platform_invoices: accounts,
  platform_invoice_lines: {
    class: 'JANTRIK_ACCOUNTS',
    reviewed: {
      // Self-serve step 2b (SS-2b.5): a MODULE line's module.
      module_key: 'which module a line bills (CORE, ATTENDANCE…)',
    },
  },
  platform_payments: accounts,
  // Self-serve step 5b (SS-5b.6): the owner's bKash claims, waiting, approved (with the payment)
  // or rejected (with the reason): Jantrik's accounts, as the payments (the deciding admin's id
  // as recorded_by_id is).
  platform_payment_claims: accounts,

  // ── People (global) ──
  users: person,
  sessions: person,
  refresh_tokens: person,

  // ── Jantrik's own ──
  tenants: jantrik,
  // Institute exit X2a: the exit itself (dates, who, why, the certificate): Jantrik's record, kept
  // with the tombstone after the purge (docs/exit.md → The exit lifecycle).
  tenant_exits: jantrik,
  // The verification hashes of a leaving institute's papers (6 Dec 2026): the purge's first step
  // copies them before it deletes issued_documents, so the public page can say the institute left.
  // Jantrik's record (the hash and the institute only), kept with the tombstone: never deleted by
  // the purge, never exported (docs/exit.md → Not built here).
  exit_document_codes: jantrik,
  institute_types: jantrik,
  template_labels: jantrik,
  template_class_levels: jantrik,
  template_study_groups: jantrik,
  template_departments: jantrik,
  template_subjects: jantrik,
  template_subject_components: jantrik,
  template_subject_pass_groups: jantrik,
  grading_scheme_templates: jantrik,
  grade_band_templates: jantrik,
  document_template_presets: jantrik,
  platform_admins: jantrik,
  platform_admin_backup_codes: jantrik,
  platform_sessions: jantrik,
  platform_audit_logs: jantrik,
  platform_settings: jantrik,
  // Self-serve step 2b (SS-2b.1): Jantrik's list price of each module.
  platform_module_prices: jantrik,
  // Self-serve step 2c (SS-2c.1): Jantrik's list of packages and their bands.
  platform_packages: jantrik,
  platform_package_bands: jantrik,
  platform_sms_logs: jantrik,
  // Self-serve step 4b (SS-4b.3): the trial reminders' claims (the institute, its trial end and
  // the days left): Jantrik's record that a reminder went, kept with the tombstone, never exported.
  platform_trial_reminders: jantrik,
  // Self-serve step 5c (SS-5c.9): the invoice reminders' claims (the institute, the invoice and
  // the kind): Jantrik's record that an invoice SMS went, kept with the tombstone, never exported.
  platform_invoice_reminders: jantrik,
  // Self-serve step 5a-5: a transaction's change of an institute's active students until its
  // commit records the count (billing_student_days_commit) and removes it, so never a committed
  // row: Jantrik's working rows, which no login reads, never exported.
  billing_student_tallies: jantrik,
  // Self-serve step 6a (SS-6a.6): the sign-up requests (the phone's hash, the address, what was
  // chosen, how far it got): Jantrik's record of who signed up, before any institute exists;
  // never exported.
  signup_requests: jantrik,
  app_context_key: jantrik,
  _prisma_migrations: jantrik,
};

/** The tables the full export writes as CSV, in a fixed order (by name). */
export function exportedTables(): string[] {
  return Object.entries(EXIT_TABLES)
    .filter(([, spec]) => EXPORTED_CLASSES.has(spec.class))
    .map(([table]) => table)
    .sort();
}

/** Every column the export leaves out, with the reason (for the README and the manifest). */
export function excludedColumns(): { table: string; column: string; reason: string }[] {
  return exportedTables().flatMap((table) =>
    Object.entries(EXIT_TABLES[table]!.exclude ?? {}).map(([column, reason]) => ({
      table,
      column,
      reason,
    })),
  );
}
