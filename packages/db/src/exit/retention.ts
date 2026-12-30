// Retention limits of the SMS log and the audit log (institute exit X3; decisions X-J and X-K,
// approved by the owner on 30 Nov 2026, the audit periods still to be confirmed by the lawyer;
// docs/exit.md → Retention). The limits themselves are fixed inside the database functions
// (migration 20261130220000_log_retention): no caller can pass a shorter period. This file holds
// the same numbers for the API's check after each run, and the audit entities' classification.

/** An SMS's text is replaced by SMS_TEXT_REMOVED this many days after the row was made (X-J). */
export const SMS_TEXT_DAYS = 90;

/** An SMS row is deleted this many months after it was made (billing and disputes, X-J). */
export const SMS_ROW_MONTHS = 13;

/** What an SMS's text becomes after SMS_TEXT_DAYS (the database writes exactly this). */
export const SMS_TEXT_REMOVED = '[text removed after 90 days]';

/**
 * How long an audit entry is kept, by its entity (X-K): money and marks 7 years, everything else
 * 2 years, counted from the entry's own time. READ_BY_APP (7 years, review round 2 of #70): an
 * entry the app reads back to decide something must outlive what it decides (who a device still
 * holds under an ID nobody holds). The database keeps every class but OTHER for 7 years.
 */
export const AUDIT_RETENTION_YEARS = {
  MONEY_MARKS: 7,
  READ_BY_APP: 7,
  OTHER: 2,
  /**
   * New entities not yet on the database's two-year list (`audit_two_year_entities()`): the
   * database keeps an unlisted entity 7 years, longer, never shorter. Moving one to OTHER is a
   * migration of that list, left to the owner (build program item 1, QS-12).
   */
  NOT_YET_LISTED: 7,
} as const;
export type AuditRetentionClass = keyof typeof AUDIT_RETENTION_YEARS;

/**
 * Every entity name written to `audit_logs`, by the API (`AuditService.record`, whose `entity` is
 * typed `AuditEntity`, and the three direct writes) and by the database's own functions (the
 * platform's). MONEY_MARKS: fees, payments, refunds, receipts, donations, boarding and meal
 * charges, Jantrik's billing of the institute, marks and what turns marks into results, results,
 * their publication and the documents that carry them. READ_BY_APP: entries the app reads back to
 * decide something (also 7 years; every entity the app reads is in a 7-year class,
 * `audit-entities.spec.ts`). OTHER: everything else.
 *
 * **A new entity must be added here** (TypeScript refuses an unlisted one in `AuditService`;
 * `audit-entities.spec.ts` and `log-retention.test.ts` check the direct writes and the database
 * functions). The database keeps an entity it does not list as two-year for 7 years, so a missing
 * one is kept longer, never shorter; the two-year list in the database must equal OTHER here
 * (`audit_two_year_entities()`, checked by `log-retention.test.ts`).
 */
export const AUDIT_ENTITIES = {
  // ── Money: fees, payments, receipts, refunds ──
  fee_amounts: 'MONEY_MARKS',
  fee_concession: 'MONEY_MARKS',
  fee_concessions: 'MONEY_MARKS',
  fee_due: 'MONEY_MARKS',
  fee_dues_recalculation: 'MONEY_MARKS',
  fee_dues_run: 'MONEY_MARKS',
  fee_head: 'MONEY_MARKS',
  fee_mobile_account: 'MONEY_MARKS',
  fee_payment: 'MONEY_MARKS',
  fee_reminder_run: 'MONEY_MARKS',
  fee_settings: 'MONEY_MARKS',
  fee_sibling_group: 'MONEY_MARKS',
  fee_submission: 'MONEY_MARKS',
  fee_term: 'MONEY_MARKS',
  fee_terms: 'MONEY_MARKS',
  payment_gateway_account: 'MONEY_MARKS',
  payment_intent: 'MONEY_MARKS',
  payment_signal_review: 'MONEY_MARKS',
  // ── Money: donations and funds ──
  donation: 'MONEY_MARKS',
  donation_book_leaf: 'MONEY_MARKS',
  donation_collector: 'MONEY_MARKS',
  donation_fund: 'MONEY_MARKS',
  donation_receipt_book: 'MONEY_MARKS',
  donor: 'MONEY_MARKS',
  donor_pledge: 'MONEY_MARKS',
  fund_disbursement: 'MONEY_MARKS',
  fund_transfer: 'MONEY_MARKS',
  // ── Money: the books (build program item 3): settings, chart, funds, vouchers ──
  account: 'MONEY_MARKS',
  account_fund: 'MONEY_MARKS',
  account_group: 'MONEY_MARKS',
  accounts_settings: 'MONEY_MARKS',
  voucher: 'MONEY_MARKS',
  // ── Money: payroll (build program item 4): setup, employees, structures, runs, payslips ──
  payroll_component: 'MONEY_MARKS',
  payroll_employee: 'MONEY_MARKS',
  payroll_payslip: 'MONEY_MARKS',
  payroll_payslip_line: 'MONEY_MARKS',
  payroll_run: 'MONEY_MARKS',
  payroll_settings: 'MONEY_MARKS',
  payroll_structure: 'MONEY_MARKS',
  // 4b: payouts, advances and loans, repayments
  payroll_advance: 'MONEY_MARKS',
  payroll_advance_repayment: 'MONEY_MARKS',
  payroll_payout: 'MONEY_MARKS',
  accounts_posting_map: 'MONEY_MARKS',
  // ── Money: boarding and meal charges (a seat or a meal plan's membership makes the dues) ──
  boarding_allotment: 'MONEY_MARKS',
  meal_plan_member: 'MONEY_MARKS',
  // ── Money: the boarding kitchen's bazar ledger (build program item 8: entries, voids, photos) ──
  bazar_entry: 'MONEY_MARKS',
  // ── Money: Jantrik's billing of the institute (plan, modules, status, invoices) ──
  platform_invoice: 'MONEY_MARKS',
  /** An owner's bKash payment claim and its decision (self-serve step 5b, SS-5b.2). */
  platform_payment_claim: 'MONEY_MARKS',
  tenant: 'MONEY_MARKS',
  tenant_module: 'MONEY_MARKS',
  tenant_subscription: 'MONEY_MARKS',
  // ── Marks and results: the marks, what turns them into results, publishing them ──
  /** Flexible assessment: the schemes, who uses which (FA1); an assessment and its marks (FA2). */
  assessment_scheme: 'MONEY_MARKS',
  assessment_scheme_assignment: 'MONEY_MARKS',
  /** FA3b: a teacher's override of a scheme for one section, and its approval. */
  assessment_scheme_override: 'MONEY_MARKS',
  assessment: 'MONEY_MARKS',
  exam_classes: 'MONEY_MARKS',
  exam_mark_sheet: 'MONEY_MARKS',
  exam_remarks: 'MONEY_MARKS',
  exam_result_sms_run: 'MONEY_MARKS',
  exam_subjects: 'MONEY_MARKS',
  exams: 'MONEY_MARKS',
  grading_schemes: 'MONEY_MARKS',
  /**
   * Exam tools part 3a: an OMR key typed, changed, copied from a locked paper (audited like a
   * print, ET-3a.9) or deleted with its subject, and the answers confirmed into the MCQ marks or
   * re-scored (the marks' own rows are exam_mark_sheet's). Kept with the marks (the owner, 24 Dec
   * 2026).
   */
  omr_key: 'MONEY_MARKS',
  omr_scan: 'MONEY_MARKS',
  student_subject_choices: 'MONEY_MARKS',
  subject_components: 'MONEY_MARKS',
  /** Each student's PROMOTE or REPEAT and the exam it was decided by. */
  promotion_run: 'MONEY_MARKS',
  // ── Marks and results: admission decisions, the admission test and its merit list ──
  /**
   * A staff decision on an application (its status set by hand, or ADMITTED): a rejection can
   * free a seat the waitlist moves up into, so it is kept as long as that move up.
   */
  admission_decision: 'MONEY_MARKS',
  admission_merit_build: 'MONEY_MARKS',
  /** A change to the published merit list: a move up from the waitlist, positions renumbered. */
  admission_merit_move_up: 'MONEY_MARKS',
  admission_merit_publish: 'MONEY_MARKS',
  admission_result_sms_run: 'MONEY_MARKS',
  admission_test_score: 'MONEY_MARKS',
  admission_test_setup: 'MONEY_MARKS',
  // ── Marks: Hifz lessons (each heard and graded) and paras memorised ──
  hifz_lesson: 'MONEY_MARKS',
  hifz_para_status: 'MONEY_MARKS',
  // ── Marks: daily lesson evaluation (build program item 2), each lesson's mark ──
  lesson_evaluation: 'MONEY_MARKS',
  // ── Marks: the Hifz register (build program item 5): the daily tilawat and remark, the weekly
  // shabina (a lesson's lokma is audited with its lesson, `hifz_lesson`) ──
  hifz_shabina: 'MONEY_MARKS',
  hifz_tilawat: 'MONEY_MARKS',
  // ── Documents that carry results or dues (marksheets, transfer certificates, …) ──
  issued_document: 'MONEY_MARKS',

  // ── Not yet on the database's two-year list: 7 years until it lists them (QS-12) ──
  // Build program item 1: the departments, and how new academic years are proposed.
  academic_year_settings: 'NOT_YET_LISTED',
  department: 'NOT_YET_LISTED',
  // Build program item 2: a subject's books (setup, so 2 years once listed; DL-12).
  subject_book: 'NOT_YET_LISTED',
  // Build program item 5: the Hifz settings, the guardian view (setup, so 2 years once listed;
  // HR-11).
  hifz_settings: 'NOT_YET_LISTED',
  // Build program item 7: board registration (setup and the board's paperwork; the fees are
  // information, not money: BR-13).
  board_candidate: 'NOT_YET_LISTED',
  board_exam_year: 'NOT_YET_LISTED',
  board_registration_list: 'NOT_YET_LISTED',
  exam_board: 'NOT_YET_LISTED',
  exam_board_marhala: 'NOT_YET_LISTED',
  // Build program item 9: the class routine (setup: the rooms, the versions, a version's bell and
  // a section's week; 2 years once listed, RT-12).
  class_room: 'NOT_YET_LISTED',
  routine_bell: 'NOT_YET_LISTED',
  routine_version: 'NOT_YET_LISTED',
  routine_week: 'NOT_YET_LISTED',
  // Workload item 8: a substitute for a period on a date (with the routine, once listed).
  routine_substitution: 'NOT_YET_LISTED',
  // Build program item 10a: staff leave, its types and applications (leave will count for pay:
  // 7 years until the owner decides, SL-14).
  staff_leave_application: 'NOT_YET_LISTED',
  staff_leave_type: 'NOT_YET_LISTED',
  // Workload item 2 (DR-A): a guardian's request for a TC or a testimonial.
  document_request: 'NOT_YET_LISTED',
  // DR-B: the fee for each kind of request (money settings, as fee heads).
  document_request_fee: 'MONEY_MARKS',
  // Workload item 10a: the report card comment bank (setup, so 2 years once listed).
  exam_remark_snippet: 'NOT_YET_LISTED',
  // Build program item 10b: the class diary's entries (a notice-like record, so 2 years once
  // listed; HW-32).
  diary_entry: 'NOT_YET_LISTED',
  // Diary item 11, DI-2: a homework's check sheet (who did it; 7 years until listed).
  diary_check: 'NOT_YET_LISTED',
  // Diary item 11, DI-3a: the evening SMS switch and time (setup, so 2 years once listed).
  diary_settings: 'NOT_YET_LISTED',
  // Device log import (12 Dec 2026): who imported which file (2 years once listed, like the
  // device's own entries; DI-8).
  device_log_import: 'NOT_YET_LISTED',
  // Workload item 9: the exam invigilation roster's duties (generated, set by hand, removed;
  // 2 years once listed).
  exam_invigilation: 'NOT_YET_LISTED',
  // Phase 2 item 1: an owner hid or showed the setup checklist, and asked for a module's trial
  // (2 years once listed).
  setup_checklist: 'NOT_YET_LISTED',
  module_trial_request: 'NOT_YET_LISTED',
  // Phase 2 item 2a: the question bank's chapters and questions (setup-like teaching material, so
  // 2 years once listed).
  question_chapter: 'NOT_YET_LISTED',
  question: 'NOT_YET_LISTED',
  // Phase 2 item 2b: a paper's writes (created, details, its list, lock, unlock with the reason,
  // deleted) and each opening of a set's print (who printed which set, when; P2-2.20).
  question_paper: 'NOT_YET_LISTED',
  question_paper_print: 'NOT_YET_LISTED',
  // Phase 2 item 3: the admission CRM's leads (made, edited, assigned, a contact, a stage or
  // follow-up change, converted) and their sources (the timeline itself is the lead's table; 2 years
  // once listed, like the applications' edits).
  admission_lead: 'NOT_YET_LISTED',
  admission_lead_source: 'NOT_YET_LISTED',
  // Phase 2 item 4: the library's catalogue (titles, copies and their states), loans (issued,
  // renewed, returned, lost, with any override), its rules, keepers and categories (2 years once
  // listed: no money and no marks).
  library_title: 'NOT_YET_LISTED',
  library_copy: 'NOT_YET_LISTED',
  library_loan: 'NOT_YET_LISTED',
  library_settings: 'NOT_YET_LISTED',
  library_keeper: 'NOT_YET_LISTED',
  library_category: 'NOT_YET_LISTED',
  // Phase 2 item 5: transport's vehicles, routes, stops and assignments (assigned, moved,
  // removed, with any capacity override; 2 years once listed: no money and no marks).
  transport_vehicle: 'NOT_YET_LISTED',
  transport_route: 'NOT_YET_LISTED',
  transport_stop: 'NOT_YET_LISTED',
  transport_assignment: 'NOT_YET_LISTED',
  // Phase 2 item 6: the asset register (assets, their log entries and problems closed, the tag
  // prefix, categories and locations; 2 years once listed: no money and no marks).
  asset: 'NOT_YET_LISTED',
  asset_log_entry: 'NOT_YET_LISTED',
  asset_settings: 'NOT_YET_LISTED',
  asset_category: 'NOT_YET_LISTED',
  asset_location: 'NOT_YET_LISTED',
  // Phase 2 item 7b: support tickets (opened, closed, a status set by Jantrik) and their messages
  // (each written by the institute or Jantrik; 2 years once listed: no money and no marks).
  support_ticket: 'NOT_YET_LISTED',
  support_message: 'NOT_YET_LISTED',
  // Phase 2 item 7a: the recycle bin's items (restored, or purged after their 30 days; the
  // deletes themselves are their modules' entries). No money and no marks: 2 years once listed.
  recycle_bin_item: 'NOT_YET_LISTED',
  // Phase 2 item 9b-1: RFID cards (one added or ended, and a CSV upload's batch; 2 years once
  // listed, like the device IDs' own entries would be: no money and no marks).
  person_card: 'NOT_YET_LISTED',
  person_cards_batch: 'NOT_YET_LISTED',
  // Phase 2 item 9c: a tablet paired as a kiosk login, or its login revoked (one by one, every
  // login of a kiosk switched off, or given up by a tablet paired again), and a pairing code made
  // (who, which kiosk, never the code); 2 years once listed: no money and no marks. A login's
  // CREATE entry holds the tablet's address (pairedFrom): docs/exit.md.
  kiosk_credential: 'NOT_YET_LISTED',
  kiosk_pairing: 'NOT_YET_LISTED',
  // Item 8c: the website draft (its settings, a page's text, a public notice, a picture; 2 years
  // once listed: no money and no marks).
  website_settings: 'NOT_YET_LISTED',
  website_page: 'NOT_YET_LISTED',
  website_post: 'NOT_YET_LISTED',
  website_gallery_item: 'NOT_YET_LISTED',
  // Phase 2a: a person on the people page, an own page (2 years once listed, as the rest).
  website_person: 'NOT_YET_LISTED',
  website_own_page: 'NOT_YET_LISTED',
  // Phase 2b: a publish or a "take offline" (its number and size, never the snapshot).
  website_publication: 'NOT_YET_LISTED',

  // ── Read back by the app: 7 years (they decide something) ──
  /**
   * Who a device still holds under an ID nobody holds is read from these (device-people-roster's
   * lastTakenFrom; clearing an ID sends nothing to the devices). At 2 years the ID could go to
   * someone else, and the first person's punches would count as theirs.
   */
  device_people_batch: 'READ_BY_APP',
  device_person: 'READ_BY_APP',

  // ── Everything else: 2 years ──
  academic_year: 'OTHER',
  admission_application: 'OTHER',
  admission_cycle: 'OTHER',
  admission_cycle_class: 'OTHER',
  admission_test_rolls: 'OTHER',
  appearance_settings: 'OTHER',
  attendance_device: 'OTHER',
  attendance_session: 'OTHER',
  attendance_settings: 'OTHER',
  boarding_room: 'OTHER',
  calendar_settings: 'OTHER',
  class_level: 'OTHER',
  device_command: 'OTHER',
  device_punch: 'OTHER',
  device_source_ip: 'OTHER',
  document_template: 'OTHER',
  enrolment: 'OTHER',
  exam_candidates: 'OTHER',
  exam_rooms: 'OTHER',
  holiday: 'OTHER',
  institute_export: 'OTHER',
  institute_export_password: 'OTHER',
  institute_profile: 'OTHER',
  meal_absence: 'OTHER',
  meal_plan: 'OTHER',
  membership: 'OTHER',
  notice: 'OTHER',
  onboarding_progress: 'OTHER',
  section: 'OTHER',
  section_subject_teachers: 'OTHER',
  section_teachers: 'OTHER',
  shift: 'OTHER',
  sms_broadcast: 'OTHER',
  sms_logs: 'OTHER',
  staff_attendance_day: 'OTHER',
  staff_profile: 'OTHER',
  student: 'OTHER',
  student_guardian: 'OTHER',
  student_import: 'OTHER',
  student_settings: 'OTHER',
  study_group: 'OTHER',
  subject: 'OTHER',
  tenant_exit: 'OTHER',
  tenant_labels: 'OTHER',
  user_password: 'OTHER',
} as const satisfies Record<string, AuditRetentionClass>;

/** An entity name the audit log may hold (see AUDIT_ENTITIES). */
export type AuditEntity = keyof typeof AUDIT_ENTITIES;

/** The entities kept 2 years (OTHER), sorted: the database's `audit_two_year_entities()`. */
export const AUDIT_TWO_YEAR_ENTITIES: readonly AuditEntity[] = (
  Object.keys(AUDIT_ENTITIES) as AuditEntity[]
)
  .filter((e) => AUDIT_ENTITIES[e] === 'OTHER')
  .sort();
