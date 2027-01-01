/**
 * Which translation messages each part of the app sends to the browser (docs/design.md →
 * Performance budget). The root layout sends `root`; each area's layout (or a page's server
 * wrapper) adds its own through <RouteMessages area="…">, merged onto what the layouts above it
 * sent, so a page carries only its own texts. Server components keep reading every message.
 *
 * Entries are namespaces or deeper paths (`fees.guardian.summary`). `route-messages.test.ts`
 * follows each page's imports and fails when a client component asks for a namespace its route
 * does not send; when it does, add the namespace to the area here (or give the route its own).
 */
export const ROUTE_MESSAGES = {
  /** Every page, the login and the platform too. */
  root: ['app', 'common', 'errorPage', 'errors', 'tenantChanged'],
  login: ['login'],
  selectInstitute: ['roles', 'selectInstitute', 'shell'],
  platform: [
    'comingSoon',
    'dateInput',
    // The setup kit's page gate (its locked-module page, never shown here), and the warning for
    // a module on without the one it needs (SS-2b.10).
    'modules',
    'nav',
    'notAvailable',
    'platform',
    'platformBilling',
    // Self-serve step 5b: "Payments to check", the owners' bKash claims.
    'platformClaims',
    'platformInstitutes',
    // Self-serve step 2c: the packages page, the plan form's package, invoice lines and audit.
    'platformPackages',
    'platformSettings',
    // Self-serve step 6c: "Sign-up requests", the decision dialog and an institute's sign-up card.
    'platformSignups',
    // Support tickets and the trial-request inbox (phase 2 item 7b).
    'platformSupport',
    'platformUsage',
    'setup',
    'shell',
  ],

  /** The institute app's shell (every page under (app)) and the small sets most pages use. */
  app: [
    'comingSoon',
    'connection',
    'dateInput',
    'enums',
    // A module the institute does not have: its page says what it does (phase 2 item 1).
    'modules',
    'nav',
    'navGroups',
    'notAvailable',
    'palette',
    'roles',
    'shell',
    'studentStatus',
    'table',
  ],
  dashboard: [
    'attendance',
    'board',
    'charts',
    'dashboard',
    'devices.devices.alerts',
    'devices.devices.dashboard',
    'devices.devices.duration',
    'devices.devices.errors',
    'devices.devices.feed',
    'devices.devices.state',
    'exams.common',
    // A teacher's exam duty card (workload item 9).
    'exams.duty',
    'exams.guardian',
    'fees.guardian.dues.status',
    'fees.guardian.submissions.status',
    'fees.guardian.summary',
    'guardian',
    'hifz.common',
    'hifz.dashboard',
    'hifz.guardian',
    'diary.eveningAlert',
    'diary.line',
    'lessonEval.common',
    'lessonEval.guardian',
    'notices.board',
    'notices.broadcasts.dashboard',
    // The trial's days left (phase 2 item 1).
    'plan.trial',
    'reports',
    'routine.common',
    'routine.dashboard',
    'routine.guardian',
    // Staff leave's card (build program item 10a).
    'staffLeave.card',
    'students',
    // Students needing attention (workload item d).
    'studentsAttention',
    // The child's bus or van (phase 2 item 5).
    'transport.guardian',
  ],

  /** The institute's plan (phase 2 item 1): the trial, the modules, the checklist's switch. */
  plan: ['plan', 'setup'],
  /** The owner's billing (self-serve step 5a): the plan, the choice, the invoices. */
  billing: ['billing', 'setup'],

  students: ['students'],
  /** Students needing attention (workload item d); the list's own words come from `students`. */
  studentsAttention: ['setup', 'studentsAttention'],
  studentNew: ['admission', 'setup'],
  studentProfile: [
    'admission',
    'documents.common.errors',
    'documents.register',
    'profile',
    'setup',
    // The student's route and stop (phase 2 item 5).
    'transport.student',
    // The Cards panel (phase 2 item 9b-1), loaded on demand for owners and admins.
    'devices.cards',
  ],
  studentImport: ['import', 'setup'],
  /** The government lists (workload item 4). */
  rosterExports: ['rosterExports', 'setup'],

  attendance: ['attendance', 'reports'],
  attendanceToday: ['setup'],
  attendanceSettings: ['attendanceSettings', 'setup'],
  staffAttendance: [
    'attendanceSettings',
    'fees.common.period',
    'fees.common.status',
    'fees.reports',
    'setup',
    'staffAttendance',
  ],
  devices: ['devices.devices', 'fees.common.period', 'fees.common.status', 'fees.reports', 'setup'],
  devicePeople: ['devices.people'],
  deviceImport: ['devices.import'],
  /** RFID cards (phase 2 item 9b-1): the list, the CSV, the Test reader. */
  deviceCards: ['devices.cards', 'setup'],
  /** The card kiosk (phase 2 item 9b-2): its picker and the kiosk itself. */
  kiosk: ['devices.kiosk'],
  /**
   * A tablet paired as a kiosk (9c, /kiosk outside the app): the kiosk and its pairing, and the
   * staff roles a tap shows (the app's shell sends them elsewhere).
   */
  kioskLogin: ['devices.kiosk', 'roles'],
  /** Tap to assign: the cards' words too (the Test reader box, the errors). */
  kioskAssign: ['devices.cards', 'setup'],

  fees: ['fees.common', 'fees.counter', 'setup'],
  feeLedger: ['dashboard'],
  feeSetup: ['fees.setup'],
  feeReports: ['fees.reports'],
  /** Online payments for staff and their review queue (sprint 1 P7b). */
  feeOnline: ['fees.online', 'fees.review'],

  exams: [
    'exams.common',
    'exams.list',
    'fees.setup.errors',
    'fees.setup.kit',
    'fees.setup.ordinal',
    'setup',
  ],
  // lessonEval.common: the lesson feed's points use the institute's mark words (FA4b).
  examSetup: ['exams.parts', 'exams.setup', 'lessonEval.common'],
  /**
   * Board registration (build program item 7): boards, exam years, lists and their prints; the
   * fee screens' money field for the board's fees (information only).
   */
  examBoards: ['exams.boards', 'fees.common.money'],
  examDetail: [
    'exams.detail',
    'exams.parts',
    'exams.progress',
    'exams.results',
    'exams.setupPanel',
    'exams.students',
    'exams.summary',
  ],
  examSheet: ['exams.marks', 'exams.sheetAdmin'],
  /** Class tests and other small assessments (FA2): their screens and marks entry's words. */
  examAssessments: [
    'exams.assessments',
    'exams.marks',
    'exams.setup.assessment',
    'lessonEval.common',
  ],
  examRemarks: ['exams.remarks'],
  /** The question bank (phase 2 item 2a): chapters, the list, the editor and its preview. */
  examQuestions: ['exams.questions'],
  /**
   * Question papers (phase 2 item 2b): the tab, the builder and the print; the bank's words for
   * its filters and kinds.
   */
  examPapers: ['exams.papers', 'exams.questions'],
  /** OMR sheets (exam tools part 3a): keys, results typed or from a CSV, and the sheets' print. */
  examOmr: ['exams.omr'],
  /** The invigilation roster and its prints (workload item 9). */
  examInvigilation: ['exams.invigilation'],
  examPrint: ['exams.print', 'fees.common.period', 'fees.common.status', 'fees.reports'],
  /** Issuing a class's marksheets (sprint 1 P9b): its words, the print's, the documents' errors. */
  examMarksheets: [
    'documents.common.errors',
    'exams.marksheets',
    'exams.print',
    'fees.common.period',
    'fees.common.status',
    'fees.reports',
  ],

  children: [
    'diary.check',
    'diary.common',
    // TC and testimonial requests (workload item 2, DR-A).
    'documents.common.errors',
    'documents.requests',
    'diary.guardian',
    'diary.photos',
    'exams.common',
    'exams.guardian',
    'exams.print',
    'fees.common',
    'fees.guardian',
    'hifz.common',
    'hifz.guardian',
    // The monthly report and its print (build program item 5).
    'hifz.month',
    'hifz.print',
    'hifz.report',
    'lessonEval.common',
    'lessonEval.guardian',
    // The child's class routine (build program item 9).
    'routine.common',
    'routine.guardian',
    'setup',
  ],

  /** The Hifz tracker (madrasa pack 1b): the ustad's day, a student's paras, the overview. */
  hifz: ['hifz', 'setup'],

  /** The class diary (build program item 10b): the list, the day, the week and its print, the overview, checking homework. */
  diary: [
    // The evening SMS card: the settings kit's switch and fields, the time of day field.
    'attendanceSettings',
    'diary.check',
    'diary.common',
    'diary.day',
    'diary.evening',
    'diary.list',
    'diary.overview',
    'diary.photos',
    'diary.week',
    'fees.setup.errors',
    'fees.setup.kit',
    'fees.setup.ordinal',
    'setup',
  ],

  /** The library (phase 2 item 4): home, catalogue, labels, desk, members, overdue, settings. */
  library: ['library', 'setup'],
  /** Transport (phase 2 item 5): routes, vehicles, a route's stops and students, assign, print. */
  transport: ['transport', 'setup'],

  /** The asset register (phase 2 item 6): the list, an asset, labels, summary, settings. */
  assets: ['assets', 'setup'],
  /** The recycle bin (phase 2 item 7a): its list, preview and restore; OWNER/ADMIN, a teacher's own. */
  recycleBin: ['recycleBin', 'setup'],

  /** Support tickets (phase 2 item 7b): the list, a new ticket, a ticket's thread. */
  support: ['setup', 'support'],

  /**
   * The website builder (phase 2 item 8c): the overview, a page's blocks, the public notices, the
   * gallery, the settings and the preview (the site's own words come from packages/shared).
   */
  website: ['website', 'setup'],

  /** Daily lesson evaluation (build program item 2): the sheet and its print. */
  lessonEval: ['lessonEval.common', 'lessonEval.print', 'lessonEval.sheet'],

  /** The class routine (build program item 9): the weeks, the editor, the setup, the prints. */
  routine: [
    'routine.common',
    'routine.editor',
    'routine.print',
    'routine.setup',
    'routine.substitutes',
    'routine.week',
  ],

  /**
   * Staff leave (build program item 10a): one's own, applying, the requests, the register and its
   * print, the types (the form kit's words for its fields).
   */
  staffLeave: ['setup', 'staffLeave'],

  /**
   * Donations (madrasa pack 2a): funds, receipts, statements, the closing; the fee screens' money
   * field, reason dialog and kit are reused.
   */
  donations: [
    'donations',
    'fees.common.money',
    'fees.common.period',
    'fees.counter.actions',
    'fees.counter.search',
    'setup',
  ],

  /**
   * The books (build program item 3): vouchers, fund transfers, the reports, setup; the fee
   * screens' money field, reason dialog and kit are reused.
   */
  accounts: [
    'accounts',
    'fees.common.money',
    'fees.common.period',
    'fees.counter.actions',
    'fees.counter.search',
    'setup',
  ],

  /**
   * Payroll (build program item 4): runs, employees, structures, setup, the sheet and payslips;
   * the fee screens' money field and reason dialog are reused.
   */
  payroll: [
    'fees.common.money',
    'fees.common.period',
    'fees.counter.actions',
    'fees.counter.search',
    'payroll',
    'setup',
  ],
  /** A person's own payslips (build program item 4, PY-3), phone first. */
  myPayslips: [
    'fees.common.period',
    'fees.counter.search',
    'payroll.advances',
    'payroll.common',
    'payroll.errors',
    'payroll.my',
    'payroll.payments.state',
    'payroll.payslip',
    'payroll.tabs',
  ],

  /**
   * Boarding (madrasa pack 2b): rooms and seats, meals and the kitchen, setup, one boarder (its
   * fee dues with the fee screens' period and status words); the bazar ledger (build program
   * item 8) with the fee screens' money field and reason dialog.
   */
  boarding: [
    'boarding',
    'fees.common.money',
    'fees.common.period',
    'fees.common.status',
    'fees.counter.actions',
    'fees.counter.search',
    'setup',
  ],

  /** The person's own account (the password page). */
  account: ['account'],

  setup: ['appearance', 'calendarSettings', 'instituteExport', 'setup'],
  /** A subject's books for lesson evaluation (build program item 2). */
  setupBooks: ['lessonEval.books', 'lessonEval.common'],
  /** The madrasa's Hifz settings: the guardian view switch (build program item 5). */
  setupHifz: ['hifz.settings'],
  /** The new-year wizard and a promotion run (P5). */
  newYear: ['promotion'],
  setupWelcome: ['attendanceSettings', 'dashboard', 'onboarding', 'staff'],
  // The Cards panel opens from a staff member's card (phase 2 item 9b-1).
  staff: ['devices.cards', 'setup', 'staff'],
  /**
   * Admission for staff (sprint 1 P3a): cycles, applications, approval; the enquiries and their
   * follow-ups (phase 2 item 3).
   */
  admission: ['admission', 'admissions.leads', 'admissions.staff', 'setup'],
  /** The public admission form (sprint 1 P3b): no login, no app shell. */
  apply: [
    'admission',
    'admissions.apply',
    'admissions.staff.detail',
    'admissions.staff.form',
    'dateInput',
    'enums',
    'setup',
  ],

  /** The notice board (every member) and its management (OWNER/ADMIN). */
  notices: ['notices.board', 'setup'],
  noticesManage: ['notices.manage', 'notices.templates'],
  broadcasts: ['notices.broadcasts', 'notices.templates', 'setup'],
  /** Document templates and ID card printing (sprint 1 P8), the register (P9a). */
  /** An issued marksheet printed again is a report card (exams.print). Request fees (DR-B) use
   * the fees' money field (fees.common.money). */
  documents: ['documents', 'exams.print', 'fees.common.money', 'setup'],
  /** The public document verification page (sprint 1 P9a): no login, no app shell. */
  verify: ['documents.verify'],
  /**
   * The public sign-up pages (/start, self-serve step 6b): no login. The modules' names and what
   * each does (nav, modules) for the form's module picker.
   */
  start: ['modules', 'nav', 'signup'],
  /** The demo server's "Try Jantrik" page and inbox (docs/deploy-demo.md): no login. */
  demo: ['demo', 'roles'],
} as const satisfies Record<string, readonly string[]>;

export type RouteArea = keyof typeof ROUTE_MESSAGES;

type Messages = Record<string, unknown>;

/** The parts of `messages` the paths name (a path reaches into nested objects). */
export function pickMessages(messages: Messages, paths: readonly string[]): Messages {
  const out: Messages = {};
  for (const p of paths) {
    const keys = p.split('.');
    let source: unknown = messages;
    for (const k of keys) source = (source as Messages | undefined)?.[k];
    if (source === undefined) continue;
    let target = out;
    keys.slice(0, -1).forEach((k) => {
      target[k] = (target[k] as Messages | undefined) ?? {};
      target = target[k] as Messages;
    });
    const last = keys.at(-1)!;
    target[last] = mergeMessages((target[last] as Messages) ?? {}, source as Messages);
  }
  return out;
}

/** `extra` laid over `base`, object by object (a route's messages over its layouts'). */
export function mergeMessages(base: Messages, extra: Messages): Messages {
  if (typeof extra !== 'object' || extra === null) return extra;
  const out: Messages = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    const b = out[k];
    out[k] =
      typeof v === 'object' && v !== null && typeof b === 'object' && b !== null
        ? mergeMessages(b as Messages, v as Messages)
        : v;
  }
  return out;
}
