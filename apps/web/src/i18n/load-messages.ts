import type { Locale } from './config';

/**
 * Fee screens keep their messages in messages/fees/<area>.<locale>.json (one file per area, so
 * areas are edited independently); they are merged into the `fees` namespace.
 */
const FEE_AREAS = ['common', 'counter', 'setup', 'reports', 'guardian', 'online'] as const;

/** Exam screens likewise: messages/exams/<area>.<locale>.json, merged into `exams`. */
const EXAM_AREAS = [
  'common',
  'marks',
  'setup',
  'results',
  'guardian',
  'boards',
  'assessments',
  'invigilation',
  'questions',
  'papers',
  'omr',
] as const;

/** Attendance devices likewise: messages/devices/<area>.<locale>.json, merged into `devices`. */
const DEVICE_AREAS = ['devices', 'people', 'import', 'cards', 'kiosk'] as const;

/** Staff attendance likewise: messages/staff-attendance/<area>.<locale>.json, into `staffAttendance`. */
const STAFF_ATTENDANCE_AREAS = ['common', 'day', 'month'] as const;

/** Admission (sprint 1 P3) likewise: messages/admissions/<area>.<locale>.json, into `admissions`. */
const ADMISSION_AREAS = ['staff', 'apply', 'leads'] as const;

/** The person's own account likewise: messages/account/<area>.<locale>.json, into `account`. */
const ACCOUNT_AREAS = ['password'] as const;

/** Promotion and the new year (P5) likewise: messages/promotion/<area>.<locale>.json, into `promotion`. */
const PROMOTION_AREAS = ['wizard'] as const;

/** Notices likewise: messages/notices/<area>.<locale>.json, merged into `notices`. */
const NOTICE_AREAS = ['board', 'manage', 'broadcasts', 'templates'] as const;

/** Documents (sprint 1 P8) likewise: messages/documents/<area>.<locale>.json, into `documents`. */
const DOCUMENT_AREAS = [
  'common',
  'home',
  'id-cards',
  'print',
  'register',
  'verify',
  'leaving',
  'requests',
] as const;

/** The Hifz tracker (madrasa pack 1b) likewise: messages/hifz/<area>.<locale>.json, into `hifz`. */
const HIFZ_AREAS = ['hifz'] as const;

/** Donations (madrasa pack 2a) likewise: messages/donations/<area>.<locale>.json, into `donations`. */
const DONATION_AREAS = ['donations'] as const;

/**
 * Boarding (madrasa pack 2b) likewise: messages/boarding/<area>.<locale>.json, into `boarding`;
 * the bazar ledger (build program item 8) under `boarding.bazar`.
 */
const BOARDING_AREAS = ['boarding', 'bazar'] as const;

/**
 * Daily lesson evaluation (build program item 2) likewise: messages/lesson-eval/<area>.<locale>.json,
 * into `lessonEval`.
 */
const LESSON_EVAL_AREAS = ['lesson-eval'] as const;

/** The books (build program item 3) likewise: messages/accounts/<area>.<locale>.json, into `accounts`. */
const ACCOUNTS_AREAS = ['accounts'] as const;

/** Payroll (build program item 4) likewise: messages/payroll/<area>.<locale>.json, into `payroll`. */
const PAYROLL_AREAS = ['payroll'] as const;

/**
 * The class routine (build program item 9) likewise: messages/routine/<area>.<locale>.json, into
 * `routine`.
 */
const ROUTINE_AREAS = ['routine'] as const;

/**
 * Staff leave (build program item 10a) likewise: messages/staff-leave/<area>.<locale>.json, into
 * `staffLeave`.
 */
const STAFF_LEAVE_AREAS = ['leave'] as const;

/** The class diary (build program item 10b) likewise: messages/diary/<area>.<locale>.json, into `diary`. */
const DIARY_AREAS = ['diary'] as const;

/** The library (phase 2 item 4) likewise: messages/library/<area>.<locale>.json, into `library`. */
const LIBRARY_AREAS = ['library'] as const;

/** Transport (phase 2 item 5) likewise: messages/transport/<area>.<locale>.json, into `transport`. */
const TRANSPORT_AREAS = ['transport'] as const;
/** The asset register (phase 2 item 6) likewise: messages/assets/<area>.<locale>.json, into `assets`. */
const ASSETS_AREAS = ['assets'] as const;

/**
 * Support tickets (phase 2 item 7b): messages/support/support.<locale>.json is the institute's
 * `support`; messages/support/platform.<locale>.json is the platform's `platformSupport`.
 */
const SUPPORT_AREAS = ['support'] as const;
const PLATFORM_SUPPORT_AREAS = ['platform'] as const;

/**
 * The recycle bin (phase 2 item 7a) likewise: messages/recycle-bin/<area>.<locale>.json, into
 * `recycleBin`.
 */
const RECYCLE_BIN_AREAS = ['bin'] as const;

/** The website builder (phase 2 item 8c) likewise: messages/website/<area>.<locale>.json, into `website`. */
const WEBSITE_AREAS = ['website'] as const;

/** Every message of a language (server side; the browser gets each route's part). */
export async function loadMessages(locale: Locale): Promise<Record<string, unknown>> {
  const base = (await import(`../../messages/${locale}.json`)).default;
  const fees = await Promise.all(
    FEE_AREAS.map(
      async (area) => (await import(`../../messages/fees/${area}.${locale}.json`)).default,
    ),
  );
  const exams = await Promise.all(
    EXAM_AREAS.map(
      async (area) => (await import(`../../messages/exams/${area}.${locale}.json`)).default,
    ),
  );
  const devices = await Promise.all(
    DEVICE_AREAS.map(
      async (area) => (await import(`../../messages/devices/${area}.${locale}.json`)).default,
    ),
  );
  const staffAttendance = await Promise.all(
    STAFF_ATTENDANCE_AREAS.map(
      async (area) =>
        (await import(`../../messages/staff-attendance/${area}.${locale}.json`)).default,
    ),
  );
  const account = await Promise.all(
    ACCOUNT_AREAS.map(
      async (area) => (await import(`../../messages/account/${area}.${locale}.json`)).default,
    ),
  );
  const admissions = await Promise.all(
    ADMISSION_AREAS.map(
      async (area) => (await import(`../../messages/admissions/${area}.${locale}.json`)).default,
    ),
  );
  const promotion = await Promise.all(
    PROMOTION_AREAS.map(
      async (area) => (await import(`../../messages/promotion/${area}.${locale}.json`)).default,
    ),
  );
  const notices = await Promise.all(
    NOTICE_AREAS.map(
      async (area) => (await import(`../../messages/notices/${area}.${locale}.json`)).default,
    ),
  );
  const documents = await Promise.all(
    DOCUMENT_AREAS.map(
      async (area) => (await import(`../../messages/documents/${area}.${locale}.json`)).default,
    ),
  );
  const hifz = await Promise.all(
    HIFZ_AREAS.map(
      async (area) => (await import(`../../messages/hifz/${area}.${locale}.json`)).default,
    ),
  );
  const donations = await Promise.all(
    DONATION_AREAS.map(
      async (area) => (await import(`../../messages/donations/${area}.${locale}.json`)).default,
    ),
  );
  const boarding = await Promise.all(
    BOARDING_AREAS.map(
      async (area) => (await import(`../../messages/boarding/${area}.${locale}.json`)).default,
    ),
  );
  const lessonEval = await Promise.all(
    LESSON_EVAL_AREAS.map(
      async (area) => (await import(`../../messages/lesson-eval/${area}.${locale}.json`)).default,
    ),
  );
  const accounts = await Promise.all(
    ACCOUNTS_AREAS.map(
      async (area) => (await import(`../../messages/accounts/${area}.${locale}.json`)).default,
    ),
  );
  const payroll = await Promise.all(
    PAYROLL_AREAS.map(
      async (area) => (await import(`../../messages/payroll/${area}.${locale}.json`)).default,
    ),
  );
  const routine = await Promise.all(
    ROUTINE_AREAS.map(
      async (area) => (await import(`../../messages/routine/${area}.${locale}.json`)).default,
    ),
  );
  const staffLeave = await Promise.all(
    STAFF_LEAVE_AREAS.map(
      async (area) => (await import(`../../messages/staff-leave/${area}.${locale}.json`)).default,
    ),
  );
  const diary = await Promise.all(
    DIARY_AREAS.map(
      async (area) => (await import(`../../messages/diary/${area}.${locale}.json`)).default,
    ),
  );
  const library = await Promise.all(
    LIBRARY_AREAS.map(
      async (area) => (await import(`../../messages/library/${area}.${locale}.json`)).default,
    ),
  );
  const transport = await Promise.all(
    TRANSPORT_AREAS.map(
      async (area) => (await import(`../../messages/transport/${area}.${locale}.json`)).default,
    ),
  );
  const assets = await Promise.all(
    ASSETS_AREAS.map(
      async (area) => (await import(`../../messages/assets/${area}.${locale}.json`)).default,
    ),
  );
  const support = await Promise.all(
    SUPPORT_AREAS.map(
      async (area) => (await import(`../../messages/support/${area}.${locale}.json`)).default,
    ),
  );
  const platformSupport = await Promise.all(
    PLATFORM_SUPPORT_AREAS.map(
      async (area) => (await import(`../../messages/support/${area}.${locale}.json`)).default,
    ),
  );
  const recycleBin = await Promise.all(
    RECYCLE_BIN_AREAS.map(
      async (area) => (await import(`../../messages/recycle-bin/${area}.${locale}.json`)).default,
    ),
  );
  const website = await Promise.all(
    WEBSITE_AREAS.map(
      async (area) => (await import(`../../messages/website/${area}.${locale}.json`)).default,
    ),
  );
  return {
    ...base,
    admissions: Object.assign({}, ...admissions),
    fees: Object.assign({}, ...fees),
    exams: Object.assign({}, ...exams),
    devices: Object.assign({}, ...devices),
    staffAttendance: Object.assign({}, ...staffAttendance),
    account: Object.assign({}, ...account),
    promotion: Object.assign({}, ...promotion),
    notices: Object.assign({}, ...notices),
    documents: Object.assign({}, ...documents),
    hifz: Object.assign({}, ...hifz),
    donations: Object.assign({}, ...donations),
    boarding: Object.assign({}, ...boarding),
    lessonEval: Object.assign({}, ...lessonEval),
    accounts: Object.assign({}, ...accounts),
    payroll: Object.assign({}, ...payroll),
    routine: Object.assign({}, ...routine),
    staffLeave: Object.assign({}, ...staffLeave),
    diary: Object.assign({}, ...diary),
    library: Object.assign({}, ...library),
    transport: Object.assign({}, ...transport),
    assets: Object.assign({}, ...assets),
    support: Object.assign({}, ...support),
    platformSupport: Object.assign({}, ...platformSupport),
    recycleBin: Object.assign({}, ...recycleBin),
    website: Object.assign({}, ...website),
  };
}
