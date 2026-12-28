import { DEMO_STAFF_PASSWORD, normalizeBdPhone } from '@jantrik/shared';
import {
  Prisma,
  type GuardianRelation,
  type ModuleKey,
  type Role,
} from '../generated/prisma/client.js';
import type { PrismaClient } from '../client.js';
import { hash } from '@node-rs/argon2';
import { withContext, withTenant, type TenantTx } from '../tenancy/context.js';
import { provisionTenant } from '../tenancy/provision.js';
import { findOrCreateUser } from '../tenancy/users.js';
import { seedAloAdmission } from './demo-admission.js';
import type { DemoContext } from './demo-common.js';
import { seedMadrasaBoarding } from './demo-boarding.js';
import { seedMadrasaBoards } from './demo-boards.js';
import { seedDemoDevices } from './demo-devices.js';
import { seedMadrasaAccounts } from './demo-accounts.js';
import { seedMadrasaDonations } from './demo-donations.js';
import {
  seedAliyaExams,
  seedAloExams,
  seedMadrasaExams,
  seedShaplaExams,
  type ExamSeedContext,
} from './demo-exams.js';
import { seedDemoFees } from './demo-fees.js';
import { seedMadrasaHifz } from './demo-hifz.js';
import { seedMadrasaLessonEval } from './demo-lesson-eval.js';
import { seedAloNotices, seedShaplaNotices } from './demo-notices.js';
import { seedDemoOnlinePayments } from './demo-payments.js';
import { seedAloNextYear } from './demo-promotion.js';
import { seedMadrasaRoutine, seedShaplaRoutine, type RoutineSeedResult } from './demo-routine.js';
import {
  seedShaplaStaffLeave,
  seedStaffLeaveTypes,
  type StaffLeaveSeedResult,
} from './demo-staff-leave.js';
import { seedShaplaAssets, type AssetSeedResult } from './demo-assets.js';
import { seedShaplaLibrary, type LibrarySeedResult } from './demo-library.js';
import { seedShaplaTransport, type TransportSeedResult } from './demo-transport.js';
import { seedPastAttendance } from './past-attendance.js';

// Four demo tenants for local development (the Qawmi madrasa since the madrasa pack, 1a; the Aliya
// madrasa since Aliya madrasa support). Created through provisionTenant() as the app role,
// exactly like a real signup. Idempotent: an existing tenant (same slug) is skipped.

const ALL_MODULES: ModuleKey[] = ['ATTENDANCE', 'FEES', 'EXAMS'];
/**
 * The admission CRM, the library, transport and the asset register had no key of their own until
 * the owner's decision of 20 Dec 2026 (docs/plans/phase2.md → Module keys): every demo institute
 * has them on, so the demo and the Playwright specs see what they saw under CORE.
 */
const PHASE2_MODULES: ModuleKey[] = ['ADMISSION_CRM', 'LIBRARY', 'TRANSPORT', 'ASSETS'];
/**
 * Admission, notices, documents and online payments were part of CORE and FEES until self-serve
 * step 2a (docs/plans/self-serve-saas.md → 4a as built, SS-2a.8): every demo institute has them
 * on, so the demo and the Playwright specs see what they saw before.
 */
const SELF_SERVE_2A_MODULES: ModuleKey[] = ['ADMISSION', 'NOTICES', 'DOCUMENTS', 'ONLINE_PAYMENTS'];

/** Password for the demo staff accounts (one source, in @jantrik/shared's demo.ts). */
export { DEMO_STAFF_PASSWORD };

const phone = (raw: string): string => {
  const p = normalizeBdPhone(raw);
  if (!p) throw new Error(`Bad demo phone ${raw}`);
  return p;
};

interface DemoGuardian {
  nameBn: string;
  nameEn: string;
  phone: string;
  relation: GuardianRelation;
  occupation?: string;
}

interface DemoStudent {
  code: string;
  nameBn: string;
  nameEn: string;
  gender: 'MALE' | 'FEMALE';
  dob: string;
  classLevel: string;
  section: string;
  group?: string;
  roll: number;
  guardians: DemoGuardian[];
  religion?: 'ISLAM' | 'HINDUISM' | 'BUDDHISM' | 'CHRISTIANITY';
  birthRegistrationNo?: string;
}

interface DemoSection {
  classLevel: string;
  name: string;
  shift?: string;
  capacity?: number;
}

interface DemoTenant {
  slug: string;
  name: string;
  instituteTypeKey: string;
  /** The modules switched on (all three when left out). */
  modules?: ModuleKey[];
  /** student_code settings matching the demo codes below. */
  studentCode: { prefix: string; pattern: string };
  shifts: { nameBn: string; nameEn: string; start: string; end: string }[];
  sections: DemoSection[];
  staff: { phone: string; name: string; nameBn: string; role: Role }[];
  /** Who takes attendance where: `classLevel/section` keys as in `sections`. */
  sectionTeachers: { phone: string; section: string; classTeacher?: boolean }[];
  students: DemoStudent[];
  /** A fee setup (heads, amounts, terms, numbers): docs/fees.md. */
  fees?: boolean;
  /** Exams, marks and published results: docs/exams.md. */
  exams?: (tx: TenantTx, ctx: ExamSeedContext) => Promise<void>;
  /**
   * Hifz para states and lessons (madrasa pack 1b), the register's lokma, tilawat and shabina
   * (build program item 5): docs/hifz.md.
   */
  hifz?: (tx: TenantTx, ctx: DemoContext) => ReturnType<typeof seedMadrasaHifz>;
  /** Two devices, device IDs and a month of staff attendance: docs/demo-accounts.md. */
  devices?: boolean;
  /**
   * The next academic year, ready for a promotion run (docs/promotion.md), and an open
   * admission cycle for it with a test and a published merit list (docs/admission.md).
   */
  nextYear?: boolean;
  /** Notices, and an SMS broadcast that was never sent: docs/notices.md. */
  notices?: (tx: TenantTx, ctx: DemoContext) => Promise<{ notices: number; broadcasts?: number }>;
  /** Online payments in the review queue (needs `fees`): docs/payments.md. */
  onlinePayments?: boolean;
  /** Donation funds, donors and entries (madrasa pack 2a): docs/donations.md. */
  donations?: (
    tx: TenantTx,
    ctx: DemoContext,
  ) => Promise<{ donations: number; disbursements: number; transfers: number }>;
  /** Rooms, seats, a meal plan and their monthly dues (madrasa pack 2b): docs/boarding.md. */
  boarding?: (
    tx: TenantTx,
    ctx: DemoContext,
  ) => Promise<{ rooms: number; boarders: number; dues: number; bazar: number }>;
  /** Books and four weeks of lesson marks (build program item 2): docs/lesson-evaluation.md. */
  lessonEval?: (tx: TenantTx, ctx: DemoContext) => Promise<{ books: number; marks: number }>;
  /** The books: started, opening balances and a few vouchers (build program item 3). */
  accounts?: (tx: TenantTx, ctx: DemoContext) => Promise<{ vouchers: number }>;
  /** An exam board and its marhalas (build program item 7): docs/plans/board-registration.md. */
  boards?: (tx: TenantTx, ctx: DemoContext) => Promise<{ boards: number; marhalas: number }>;
  /** A class routine: a version, its bell, rooms and cells (build program item 9). */
  routine?: (tx: TenantTx, ctx: DemoContext) => Promise<RoutineSeedResult>;
  /** Leave types, and in Shapla a few applications (build program item 10a, SL-21). */
  staffLeave?: (tx: TenantTx, ctx: DemoContext) => Promise<StaffLeaveSeedResult>;
  /** The library's titles, copies, a keeper and a few loans (phase 2 item 4): docs/library.md. */
  library?: (tx: TenantTx, ctx: DemoContext) => Promise<LibrarySeedResult>;
  /** Vehicles, routes with their stops and students riding (phase 2 item 5): docs/transport.md. */
  transport?: (tx: TenantTx, ctx: DemoContext) => Promise<TransportSeedResult>;
  /** The asset register: locations, assets and a few log entries (phase 2 item 6): docs/assets.md. */
  assets?: (tx: TenantTx, ctx: DemoContext) => Promise<AssetSeedResult>;
}

/** National holidays (same for every demo tenant). */
const DEMO_HOLIDAYS = [
  {
    date: '2026-02-21',
    nameBn: 'শহীদ দিবস ও আন্তর্জাতিক মাতৃভাষা দিবস',
    nameEn: 'Language Martyrs Day',
  },
  { date: '2026-03-26', nameBn: 'স্বাধীনতা ও জাতীয় দিবস', nameEn: 'Independence Day' },
  { date: '2026-12-16', nameBn: 'বিজয় দিবস', nameEn: 'Victory Day' },
];

const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00Z`);

// A full Class 6 ক (rolls 2–27) so the attendance register looks like a real class.
const CLASS6_NAMES: [bn: string, en: string, gender: 'MALE' | 'FEMALE'][] = [
  ['আরিফ হোসেন', 'Arif Hossain', 'MALE'],
  ['সুমাইয়া আক্তার', 'Sumaiya Akter', 'FEMALE'],
  ['রাকিব হাসান', 'Rakib Hasan', 'MALE'],
  ['নাফিসা ইসলাম', 'Nafisa Islam', 'FEMALE'],
  ['তানভীর আহমেদ', 'Tanvir Ahmed', 'MALE'],
  ['মারিয়া খাতুন', 'Maria Khatun', 'FEMALE'],
  ['সাব্বির রহমান', 'Sabbir Rahman', 'MALE'],
  ['ফারিহা চৌধুরী', 'Fariha Chowdhury', 'FEMALE'],
  ['ইমন মিয়া', 'Emon Mia', 'MALE'],
  ['জান্নাতুল ফেরদৌস', 'Jannatul Ferdous', 'FEMALE'],
  ['মেহেদী হাসান', 'Mehedi Hasan', 'MALE'],
  ['আনিকা তাবাসসুম', 'Anika Tabassum', 'FEMALE'],
  ['শাকিল আহমেদ', 'Shakil Ahmed', 'MALE'],
  ['রুমানা পারভীন', 'Rumana Parvin', 'FEMALE'],
  ['নাঈম ইসলাম', 'Naim Islam', 'MALE'],
  ['তাহসিন জাহান', 'Tahsin Jahan', 'FEMALE'],
  ['রিফাত হোসেন', 'Rifat Hossain', 'MALE'],
  ['সাদিয়া রহমান', 'Sadia Rahman', 'FEMALE'],
  ['জুবায়ের আলম', 'Zubayer Alam', 'MALE'],
  ['মিম আক্তার', 'Mim Akter', 'FEMALE'],
  ['আসিফ ইকবাল', 'Asif Iqbal', 'MALE'],
  ['লামিয়া হক', 'Lamia Haque', 'FEMALE'],
  ['সজীব দাস', 'Sajib Das', 'MALE'],
  ['প্রিয়াঙ্কা রায়', 'Priyanka Roy', 'FEMALE'],
  ['ফাহিম মুনতাসির', 'Fahim Muntasir', 'MALE'],
  ['উম্মে হাবিবা', 'Umme Habiba', 'FEMALE'],
];

const class6Students = (): DemoStudent[] =>
  CLASS6_NAMES.map(([nameBn, nameEn, gender], i) => {
    const roll = i + 2; // Tasnim Rahman is roll 1
    return {
      code: `SHS-2026-${String(100 + roll).padStart(4, '0')}`,
      nameBn,
      nameEn,
      gender,
      dob: `2014-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
      classLevel: 'CLASS_6',
      section: 'ক',
      roll,
      guardians: [
        {
          nameBn: `${nameBn.split(' ').at(-1)} পরিবারের অভিভাবক`,
          nameEn: `Guardian of ${nameEn}`,
          phone: `01811${String(700 + roll).padStart(6, '0')}`,
          relation: gender === 'MALE' ? 'FATHER' : 'MOTHER',
        },
      ],
    };
  });

/**
 * The demo madrasa's Mizan jamaat (madrasa pack 1a): eight students, rolls 1–8, each with a
 * guardian of their own on a phone no other demo person or spec uses (018310001xx).
 */
const MIZAN_NAMES: [bn: string, en: string][] = [
  ['আব্দুল্লাহ আল মামুন', 'Abdullah Al Mamun'],
  ['মুহাম্মাদ ইয়াসিন', 'Muhammad Yasin'],
  ['উমর ফারুক', 'Umar Faruk'],
  ['হাসান মাহমুদ', 'Hasan Mahmud'],
  ['আবু বকর সিদ্দিক', 'Abu Bakar Siddik'],
  ['সাইফুল ইসলাম', 'Saiful Islam'],
  ['নাজমুল হুদা', 'Najmul Huda'],
  ['রিদওয়ান আহমদ', 'Ridwan Ahmad'],
];
const madrasaStudent = (
  n: number,
  [nameBn, nameEn]: [string, string],
  classLevel: string,
  roll: number,
): DemoStudent => ({
  code: `NUR-2026-${String(n).padStart(4, '0')}`,
  nameBn,
  nameEn,
  gender: 'MALE',
  dob: `2013-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 27) + 1).padStart(2, '0')}`,
  classLevel,
  section: 'ক',
  roll,
  religion: 'ISLAM',
  guardians: [
    {
      nameBn: `${nameBn.split(' ').at(-1)} পরিবারের অভিভাবক`,
      nameEn: `Guardian of ${nameEn}`,
      phone: `01831${String(100 + n).padStart(6, '0')}`,
      relation: 'FATHER',
    },
  ],
});

/**
 * The demo Aliya madrasa (Aliya madrasa support, decision AL-15): দশম শ্রেণি ক (rolls 1–6, four
 * Science and two Humanities students), ষষ্ঠ শ্রেণি ক (3) and আলিম ১ম বর্ষ ক (2). Each student's
 * guardian has a phone no other demo person or spec uses (018410001xx).
 */
const ALIYA_STUDENTS: [
  bn: string,
  en: string,
  gender: 'MALE' | 'FEMALE',
  classLevel: string,
  roll: number,
  group?: string,
][] = [
  ['ফাতেমা তুজ জোহরা', 'Fatema Tuz Zohra', 'FEMALE', 'CLASS_10', 1, 'SCIENCE'],
  ['মুহাম্মাদ আরিফুল ইসলাম', 'Muhammad Ariful Islam', 'MALE', 'CLASS_10', 2, 'SCIENCE'],
  ['সুমাইয়া বিনতে হাসান', 'Sumaiya Binte Hasan', 'FEMALE', 'CLASS_10', 3, 'SCIENCE'],
  ['আবু সাঈদ', 'Abu Sayeed', 'MALE', 'CLASS_10', 4, 'HUMANITIES'],
  ['খাদিজা আক্তার', 'Khadija Akter', 'FEMALE', 'CLASS_10', 5, 'HUMANITIES'],
  ['তাওহীদুল ইসলাম', 'Tawhidul Islam', 'MALE', 'CLASS_10', 6, 'SCIENCE'],
  ['রুকাইয়া জান্নাত', 'Rukaiya Jannat', 'FEMALE', 'CLASS_6', 1],
  ['ইয়াহইয়া হোসাইন', 'Yahya Hossain', 'MALE', 'CLASS_6', 2],
  ['মারইয়াম সিদ্দিকা', 'Maryam Siddika', 'FEMALE', 'CLASS_6', 3],
  ['হাবিবুল্লাহ মিসবাহ', 'Habibullah Misbah', 'MALE', 'ALIM_1', 1, 'SCIENCE'],
  ['নুসাইবা তাসনিম', 'Nusaiba Tasnim', 'FEMALE', 'ALIM_1', 2, 'HUMANITIES'],
];
const ALIYA_BIRTH_YEAR: Record<string, number> = { CLASS_6: 2014, CLASS_10: 2010, ALIM_1: 2008 };
const aliyaStudents = (): DemoStudent[] =>
  ALIYA_STUDENTS.map(([nameBn, nameEn, gender, classLevel, roll, group], i) => {
    const n = i + 1;
    return {
      code: `DHA-2026-${String(n).padStart(4, '0')}`,
      nameBn,
      nameEn,
      gender,
      dob: `${ALIYA_BIRTH_YEAR[classLevel] ?? 2010}-${String((n % 12) + 1).padStart(2, '0')}-${String((n % 27) + 1).padStart(2, '0')}`,
      classLevel,
      section: 'ক',
      ...(group ? { group } : {}),
      roll,
      religion: 'ISLAM',
      guardians: [
        {
          nameBn: `${nameBn.split(' ').at(-1)} পরিবারের অভিভাবক`,
          nameEn: `Guardian of ${nameEn}`,
          phone: `01841${String(100 + n).padStart(6, '0')}`,
          relation: gender === 'MALE' ? 'FATHER' : 'MOTHER',
        },
      ],
    };
  });

const DEMO_TENANTS: DemoTenant[] = [
  {
    slug: 'shapla-school',
    name: 'শাপলা উচ্চ বিদ্যালয়',
    instituteTypeKey: 'NCTB_SCHOOL_BN',
    studentCode: { prefix: 'SHS', pattern: '{PREFIX}-{YEAR}-{NNNN}' },
    shifts: [
      { nameBn: 'প্রভাতী', nameEn: 'Morning', start: '07:00', end: '12:00' },
      { nameBn: 'দিবা', nameEn: 'Day', start: '12:30', end: '17:00' },
    ],
    sections: [
      { classLevel: 'CLASS_6', name: 'ক', shift: 'Morning', capacity: 50 },
      { classLevel: 'CLASS_6', name: 'খ', shift: 'Day', capacity: 50 },
      { classLevel: 'CLASS_9', name: 'ক', shift: 'Morning', capacity: 60 },
    ],
    staff: [
      { phone: '01711000001', name: 'Abdul Karim', nameBn: 'আব্দুল করিম', role: 'OWNER' },
      { phone: '01711000002', name: 'Nasrin Akter', nameBn: 'নাসরিন আক্তার', role: 'TEACHER' },
      // The class teacher also collects the monthly fees (TEACHER + ACCOUNTANT).
      { phone: '01711000002', name: 'Nasrin Akter', nameBn: 'নাসরিন আক্তার', role: 'ACCOUNTANT' },
      { phone: '01711000003', name: 'Rafiqul Islam', nameBn: 'রফিকুল ইসলাম', role: 'ADMIN' },
      { phone: '01711000004', name: 'Shahana Parvin', nameBn: 'শাহানা পারভীন', role: 'ACCOUNTANT' },
      // Teaches at both institutes: one person, two memberships (exercises /select-institute).
      { phone: '01911000999', name: 'Sharmin Sultana', nameBn: 'শারমিন সুলতানা', role: 'TEACHER' },
    ],
    fees: true,
    exams: seedShaplaExams,
    devices: true,
    notices: seedShaplaNotices,
    onlinePayments: true,
    routine: seedShaplaRoutine,
    staffLeave: seedShaplaStaffLeave,
    library: seedShaplaLibrary,
    transport: seedShaplaTransport,
    assets: seedShaplaAssets,
    sectionTeachers: [
      { phone: '01711000002', section: 'CLASS_6/ক', classTeacher: true },
      { phone: '01911000999', section: 'CLASS_9/ক', classTeacher: true },
    ],
    students: [
      {
        code: 'SHS-2026-0001',
        nameBn: 'তাসনিম রহমান',
        nameEn: 'Tasnim Rahman',
        gender: 'FEMALE',
        dob: '2014-03-12',
        classLevel: 'CLASS_6',
        section: 'ক',
        roll: 1,
        religion: 'ISLAM',
        birthRegistrationNo: '20142692512345678',
        guardians: [
          {
            nameBn: 'মোঃ হাবিবুর রহমান',
            nameEn: 'Md. Habibur Rahman',
            phone: '01811000101',
            relation: 'FATHER',
            occupation: 'Business',
          },
          { nameBn: 'সালমা বেগম', nameEn: 'Salma Begum', phone: '01811000102', relation: 'MOTHER' },
        ],
      },
      {
        // Sibling of Tasnim: shares the same guardians.
        code: 'SHS-2026-0002',
        nameBn: 'তাহমিদ রহমান',
        nameEn: 'Tahmid Rahman',
        gender: 'MALE',
        dob: '2011-08-02',
        classLevel: 'CLASS_9',
        section: 'ক',
        group: 'SCIENCE',
        roll: 1,
        religion: 'ISLAM',
        guardians: [
          {
            nameBn: 'মোঃ হাবিবুর রহমান',
            nameEn: 'Md. Habibur Rahman',
            phone: '01811000101',
            relation: 'FATHER',
          },
        ],
      },
      {
        code: 'SHS-2026-0003',
        nameBn: 'অর্পিতা দাস',
        nameEn: 'Arpita Das',
        gender: 'FEMALE',
        dob: '2014-11-20',
        classLevel: 'CLASS_6',
        section: 'খ',
        roll: 1,
        religion: 'HINDUISM',
        guardians: [
          { nameBn: 'সুমন দাস', nameEn: 'Suman Das', phone: '01911000201', relation: 'FATHER' },
        ],
      },
      {
        code: 'SHS-2026-0004',
        nameBn: 'রাফি আহমেদ',
        nameEn: 'Rafi Ahmed',
        gender: 'MALE',
        dob: '2011-05-15',
        classLevel: 'CLASS_9',
        section: 'ক',
        group: 'BUSINESS',
        roll: 2,
        guardians: [
          {
            nameBn: 'রেহানা আহমেদ',
            nameEn: 'Rehana Ahmed',
            phone: '01611000301',
            relation: 'MOTHER',
          },
        ],
      },
      ...class6Students(),
    ],
  },
  {
    slug: 'alo-coaching',
    name: 'আলো কোচিং সেন্টার',
    instituteTypeKey: 'COACHING',
    exams: seedAloExams,
    nextYear: true,
    notices: seedAloNotices,
    staffLeave: seedStaffLeaveTypes,
    studentCode: { prefix: 'ALO', pattern: '{PREFIX}-{YY}-{NNN}' },
    shifts: [],
    sections: [
      { classLevel: 'CLASS_10', name: 'SSC Batch A (Sat-Mon-Wed)', capacity: 30 },
      { classLevel: 'HSC_1', name: 'HSC Batch 1', capacity: 40 },
    ],
    staff: [
      { phone: '01511000001', name: 'Mahfuz Hasan', nameBn: 'মাহফুজ হাসান', role: 'OWNER' },
      { phone: '01511000002', name: 'Farhana Yasmin', nameBn: 'ফারহানা ইয়াসমিন', role: 'TEACHER' },
      // Teaches at both institutes: one person, two memberships (exercises /select-institute).
      { phone: '01911000999', name: 'Sharmin Sultana', nameBn: 'শারমিন সুলতানা', role: 'TEACHER' },
    ],
    sectionTeachers: [
      { phone: '01511000002', section: 'CLASS_10/SSC Batch A (Sat-Mon-Wed)', classTeacher: true },
    ],
    students: [
      {
        code: 'ALO-26-001',
        nameBn: 'সাকিব হোসেন',
        nameEn: 'Sakib Hossain',
        gender: 'MALE',
        dob: '2010-02-10',
        classLevel: 'CLASS_10',
        section: 'SSC Batch A (Sat-Mon-Wed)',
        roll: 1,
        guardians: [
          {
            nameBn: 'জাহাঙ্গীর হোসেন',
            nameEn: 'Jahangir Hossain',
            phone: '01711000401',
            relation: 'FATHER',
          },
        ],
      },
      {
        code: 'ALO-26-002',
        nameBn: 'নুসরাত জাহান',
        nameEn: 'Nusrat Jahan',
        gender: 'FEMALE',
        dob: '2010-07-25',
        classLevel: 'CLASS_10',
        section: 'SSC Batch A (Sat-Mon-Wed)',
        roll: 2,
        guardians: [
          {
            nameBn: 'শাহনাজ পারভীন',
            nameEn: 'Shahnaz Parvin',
            phone: '01311000501',
            relation: 'MOTHER',
          },
        ],
      },
      {
        code: 'ALO-26-003',
        nameBn: 'ইমরান খান',
        nameEn: 'Imran Khan',
        gender: 'MALE',
        dob: '2009-01-30',
        classLevel: 'HSC_1',
        section: 'HSC Batch 1',
        roll: 1,
        guardians: [
          { nameBn: 'আনোয়ার খান', nameEn: 'Anwar Khan', phone: '01411000601', relation: 'FATHER' },
        ],
      },
      // The rest of the HSC batch (promotion demo: their annual exam is published).
      {
        code: 'ALO-26-004',
        nameBn: 'তানজিলা আক্তার',
        nameEn: 'Tanjila Akter',
        gender: 'FEMALE',
        dob: '2009-04-18',
        classLevel: 'HSC_1',
        section: 'HSC Batch 1',
        roll: 2,
        guardians: [
          {
            nameBn: 'রোকসানা আক্তার',
            nameEn: 'Roksana Akter',
            phone: '01411000602',
            relation: 'MOTHER',
          },
        ],
      },
      {
        code: 'ALO-26-005',
        nameBn: 'মাহমুদুল হাসান',
        nameEn: 'Mahmudul Hasan',
        gender: 'MALE',
        dob: '2008-12-05',
        classLevel: 'HSC_1',
        section: 'HSC Batch 1',
        roll: 3,
        guardians: [
          {
            nameBn: 'আব্দুর রহিম',
            nameEn: 'Abdur Rahim',
            phone: '01411000603',
            relation: 'FATHER',
          },
        ],
      },
      {
        code: 'ALO-26-006',
        nameBn: 'সুমি রায়',
        nameEn: 'Sumi Roy',
        gender: 'FEMALE',
        dob: '2009-06-30',
        classLevel: 'HSC_1',
        section: 'HSC Batch 1',
        roll: 4,
        religion: 'HINDUISM',
        guardians: [
          { nameBn: 'বিমল রায়', nameEn: 'Bimal Roy', phone: '01411000604', relation: 'FATHER' },
        ],
      },
    ],
  },
  {
    // Madrasa pack 1a (MP-12): a Qawmi madrasa from the QAWMI template (jamaats, kitabs, the
    // division scheme), with a published annual in DIVISION mode. No fees demo. Since build
    // program item 1 the template gives it four departments (Nurani/Maktab, Nazera, Hifz, Kitab),
    // each with its jamaats; the codes below are unchanged, so its data is the same.
    slug: 'nur-madrasa',
    name: 'নূরুল উলূম কওমি মাদ্রাসা',
    instituteTypeKey: 'QAWMI',
    // HIFZ since the madrasa pack's 1b (the Hifz tracker; free until the S3 billing change).
    // DONATIONS since the madrasa pack's 2a (lillah, zakat and donation funds; free for now);
    // FEES and BOARDING since 2b (seats, meal plans and their monthly dues; boarding free for now).
    // LESSON_EVAL since build program item 2 (daily lesson evaluation; free).
    // ACCOUNTS since build program item 3 (the books; free for now, AC-2).
    // PAYROLL since build program item 4 (salaries; free for now). No payroll data: the payroll
    // spec makes its own (components, two employees, a month's run).
    modules: [
      'ATTENDANCE',
      'EXAMS',
      'HIFZ',
      'DONATIONS',
      'FEES',
      'BOARDING',
      'LESSON_EVAL',
      'ACCOUNTS',
      'PAYROLL',
    ],
    exams: seedMadrasaExams,
    hifz: seedMadrasaHifz,
    donations: seedMadrasaDonations,
    boarding: seedMadrasaBoarding,
    lessonEval: seedMadrasaLessonEval,
    accounts: seedMadrasaAccounts,
    // Befaq and its six marhalas since build program item 7 (board registration, under EXAMS).
    boards: seedMadrasaBoards,
    // A bell and মীযান ক's week since build program item 9 (the class routine, CORE).
    routine: seedMadrasaRoutine,
    staffLeave: seedStaffLeaveTypes,
    studentCode: { prefix: 'NUR', pattern: '{PREFIX}-{YEAR}-{NNNN}' },
    shifts: [],
    sections: [
      { classLevel: 'MIZAN', name: 'ক', capacity: 40 },
      { classLevel: 'HIDAYATUN_NAHU', name: 'ক', capacity: 40 },
      // The Hifz jamaat's halaqa, in the Hifz department (the Hifz tracker, 1b, uses it).
      { classLevel: 'HIFZ', name: 'ক', capacity: 25 },
    ],
    staff: [
      {
        phone: '01331000001',
        name: 'Mufti Abdur Rahman',
        nameBn: 'মুফতি আব্দুর রহমান',
        role: 'OWNER',
      },
      { phone: '01331000002', name: 'Hafez Yusuf Ali', nameBn: 'হাফেজ ইউসুফ আলী', role: 'TEACHER' },
      // The donations accountant (madrasa pack 2a, MD-21): only donations.spec and bazar.spec
      // (build program item 8) sign in as them, by password.
      {
        phone: '01331000003',
        name: 'Abdul Hai',
        nameBn: 'আব্দুল হাই',
        role: 'ACCOUNTANT',
      },
      // The Urdu kitab's teacher of মীযান ক (build program item 2): a subject teacher, not a
      // section teacher; only lesson-eval.spec signs in as them.
      {
        phone: '01331000004',
        name: 'Maulana Abdul Karim',
        nameBn: 'মাওলানা আব্দুল করিম',
        role: 'TEACHER',
      },
    ],
    sectionTeachers: [
      { phone: '01331000002', section: 'MIZAN/ক', classTeacher: true },
      { phone: '01331000002', section: 'HIFZ/ক', classTeacher: true },
    ],
    students: [
      ...MIZAN_NAMES.map((names, i) => madrasaStudent(i + 1, names, 'MIZAN', i + 1)),
      madrasaStudent(9, ['ইমরান হোসাইন', 'Imran Hossain'], 'HIDAYATUN_NAHU', 1),
      madrasaStudent(10, ['তানভীর আহমদ', 'Tanvir Ahmad'], 'HIDAYATUN_NAHU', 2),
      madrasaStudent(11, ['আনাস বিন মালেক', 'Anas bin Malek'], 'HIFZ', 1),
      madrasaStudent(12, ['যুবায়ের হাসান', 'Zubayer Hasan'], 'HIFZ', 2),
      // The halaqa's other three (madrasa pack 1b): five Hifz students in all.
      madrasaStudent(13, ['মুআয ইবনে জাবাল', 'Muaz ibn Jabal'], 'HIFZ', 3),
      madrasaStudent(14, ['খালিদ সাইফুল্লাহ', 'Khalid Saifullah'], 'HIFZ', 4),
      madrasaStudent(15, ['সালমান ফারসি', 'Salman Farsi'], 'HIFZ', 5),
    ],
  },
  {
    // Aliya madrasa support (AL-15): an Aliya madrasa from the ALIYA template (Ibtedayi, Dakhil and
    // Alim classes, the Islamic subjects with Arabic names, NCTB's GPA), with a published
    // half-yearly in GPA mode for দশম শ্রেণি. A made-up name; no fees demo.
    // DIARY since build program item 10b (the class diary; free): no entries are seeded, the
    // diary spec posts its own.
    slug: 'aliya-madrasa',
    name: 'দারুল হুদা আলিয়া মাদ্রাসা',
    instituteTypeKey: 'ALIYA',
    modules: ['ATTENDANCE', 'EXAMS', 'DIARY'],
    exams: seedAliyaExams,
    staffLeave: seedStaffLeaveTypes,
    studentCode: { prefix: 'DHA', pattern: '{PREFIX}-{YEAR}-{NNNN}' },
    shifts: [],
    sections: [
      { classLevel: 'CLASS_6', name: 'ক', capacity: 40 },
      { classLevel: 'CLASS_10', name: 'ক', capacity: 40 },
      { classLevel: 'ALIM_1', name: 'ক', capacity: 40 },
    ],
    staff: [
      {
        phone: '01341000001',
        name: 'Maulana Abdul Kader',
        nameBn: 'মাওলানা আব্দুল কাদের',
        role: 'OWNER',
      },
      { phone: '01341000002', name: 'Shafiqul Islam', nameBn: 'শফিকুল ইসলাম', role: 'TEACHER' },
    ],
    sectionTeachers: [{ phone: '01341000002', section: 'CLASS_10/ক', classTeacher: true }],
    students: aliyaStudents(),
  },
];

/** What has to be set on users afterwards, as each user (users RLS: update yourself only). */
interface SeededUsers {
  staffUserIds: string[];
  /** Bangla-script name per user id (staff and guardians). */
  namesBn: Map<string, string>;
  /** Past attendance registers created. */
  sessions: number;
  /** Device punches, inserted afterwards as the owner role (the app role never inserts them). */
  punches: Prisma.DevicePunchCreateManyInput[];
  /** What the new modules' demo data added, for the log. */
  notes: string[];
}

async function seedTenantData(
  tx: TenantTx,
  tenantId: string,
  def: DemoTenant,
): Promise<SeededUsers> {
  const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const classLevels = new Map((await tx.classLevel.findMany()).map((c) => [c.code, c.id]));
  const studyGroups = new Map((await tx.studyGroup.findMany()).map((g) => [g.code, g.id]));
  const id = <T>(map: Map<string, T>, key: string): T => {
    const value = map.get(key);
    if (value === undefined) throw new Error(`Demo seed: unknown ${key}`);
    return value;
  };

  const shifts = new Map<string, string>();
  for (const [order, sh] of def.shifts.entries()) {
    const shift = await tx.shift.create({
      data: {
        tenantId,
        nameBn: sh.nameBn,
        nameEn: sh.nameEn,
        startTime: time(sh.start),
        endTime: time(sh.end),
        sortOrder: order,
      },
    });
    shifts.set(sh.nameEn, shift.id);
  }

  const sections = new Map<string, string>();
  for (const [order, sec] of def.sections.entries()) {
    const section = await tx.section.create({
      data: {
        tenantId,
        academicYearId: year.id,
        classLevelId: id(classLevels, sec.classLevel),
        shiftId: sec.shift ? id(shifts, sec.shift) : null,
        name: sec.name,
        capacity: sec.capacity ?? null,
        sortOrder: order,
      },
    });
    sections.set(`${sec.classLevel}/${sec.name}`, section.id);
  }

  const staffUserIds: string[] = [];
  const namesBn = new Map<string, string>();
  for (const member of def.staff) {
    const userId = await findOrCreateUser(tx, phone(member.phone), member.name);
    await tx.membership.create({ data: { tenantId, userId, role: member.role } });
    // How this institute names its staff (shown instead of the global name).
    await tx.staffProfile.upsert({
      where: { tenantId_userId: { tenantId, userId } },
      create: {
        tenantId,
        userId,
        name: member.name,
        nameBn: member.nameBn,
        phone: phone(member.phone),
      },
      update: {},
    });
    staffUserIds.push(userId);
    namesBn.set(userId, member.nameBn);
  }

  const userIdByPhone = new Map(
    def.staff.map((m, i) => [phone(m.phone), staffUserIds[i]!] as const),
  );
  for (const st of def.sectionTeachers) {
    await tx.sectionTeacher.create({
      data: {
        tenantId,
        sectionId: id(sections, st.section),
        userId: id(userIdByPhone, phone(st.phone)),
        isClassTeacher: st.classTeacher ?? false,
      },
    });
  }
  await tx.holiday.createMany({
    data: DEMO_HOLIDAYS.map((h) => ({
      tenantId,
      startDate: new Date(h.date),
      endDate: new Date(h.date),
      nameBn: h.nameBn,
      nameEn: h.nameEn,
    })),
  });

  const guardianIds = new Map<string, string>(); // by phone
  for (const st of def.students) {
    const student = await tx.student.create({
      data: {
        tenantId,
        // Admitted when the demo year began (fees charge months from the admission month).
        createdAt: year.startDate,
        studentCode: st.code,
        nameBn: st.nameBn,
        nameEn: st.nameEn,
        gender: st.gender,
        dateOfBirth: new Date(st.dob),
        religion: st.religion ?? null,
        birthRegistrationNo: st.birthRegistrationNo ?? null,
        fatherNameEn: st.guardians.find((g) => g.relation === 'FATHER')?.nameEn ?? null,
        fatherNameBn: st.guardians.find((g) => g.relation === 'FATHER')?.nameBn ?? null,
        motherNameEn: st.guardians.find((g) => g.relation === 'MOTHER')?.nameEn ?? null,
        motherNameBn: st.guardians.find((g) => g.relation === 'MOTHER')?.nameBn ?? null,
        presentAddress: 'Dhaka',
      },
    });

    for (const [i, g] of st.guardians.entries()) {
      const p = phone(g.phone);
      let guardianId = guardianIds.get(p);
      if (!guardianId) {
        // Guardians log in to the app with phone + OTP.
        const userId = await findOrCreateUser(tx, p, g.nameEn);
        await tx.membership.create({ data: { tenantId, userId, role: 'GUARDIAN' } });
        namesBn.set(userId, g.nameBn);
        const guardian = await tx.guardian.create({
          data: {
            tenantId,
            userId,
            nameBn: g.nameBn,
            nameEn: g.nameEn,
            phone: p,
            occupation: g.occupation ?? null,
          },
        });
        guardianId = guardian.id;
        guardianIds.set(p, guardianId);
      }
      await tx.studentGuardian.create({
        data: {
          tenantId,
          studentId: student.id,
          guardianId,
          relation: g.relation,
          isPrimary: i === 0,
        },
      });
    }

    await tx.enrolment.create({
      data: {
        tenantId,
        studentId: student.id,
        academicYearId: year.id,
        classLevelId: id(classLevels, st.classLevel),
        sectionId: id(sections, `${st.classLevel}/${st.section}`),
        studyGroupId: st.group ? id(studyGroups, st.group) : null,
        roll: st.roll,
      },
    });
  }
  await tx.studentSettings.create({
    data: { tenantId, codePrefix: def.studentCode.prefix, codePattern: def.studentCode.pattern },
  });
  const sessions = await seedPastAttendance(tx, tenantId);
  if (def.fees) {
    const owner = def.staff.findIndex((m) => m.role === 'OWNER');
    await seedDemoFees(tx, tenantId, staffUserIds[owner]!);
  }
  if (def.exams) await def.exams(tx, { tenantId, userIdByPhone });
  // Sprint 1's modules (admission, promotion, notices, online payments): docs/demo-accounts.md.
  const ctx: DemoContext = { tenantId, userIdByPhone };
  const notes: string[] = [];
  if (def.nextYear) {
    const { yearId } = await seedAloNextYear(tx, ctx);
    const { applications } = await seedAloAdmission(tx, ctx, yearId);
    notes.push(`the next year with its batches, an admission cycle (${applications} applications)`);
  }
  if (def.hifz) {
    const h = await def.hifz(tx, ctx);
    notes.push(
      `${h.lessons} Hifz lessons (${h.lokma} with lokma), ${h.paras} para states, ${h.tilawat} tilawat days and ${h.shabina} shabina weeks`,
    );
  }
  if (def.notices) {
    const { notices, broadcasts } = await def.notices(tx, ctx);
    notes.push(`${notices} notices${broadcasts ? `, ${broadcasts} broadcast draft` : ''}`);
  }
  if (def.onlinePayments) {
    const { intents, items } = await seedDemoOnlinePayments(tx, ctx);
    notes.push(`${intents} online payments and ${items} money item to review`);
  }
  if (def.donations) {
    const d = await def.donations(tx, ctx);
    notes.push(
      `${d.donations} donations, ${d.disbursements} payments out and ${d.transfers} transfer`,
    );
  }
  if (def.boarding) {
    const b = await def.boarding(tx, ctx);
    notes.push(
      `${b.rooms} boarding rooms, ${b.boarders} boarders, ${b.dues} boarding dues and ${b.bazar} bazar entries`,
    );
  }
  if (def.lessonEval) {
    const l = await def.lessonEval(tx, ctx);
    notes.push(`${l.books} books and ${l.marks} lesson marks`);
  }
  if (def.accounts) {
    const a = await def.accounts(tx, ctx);
    notes.push(`the books started with ${a.vouchers} vouchers`);
  }
  if (def.boards) {
    const b = await def.boards(tx, ctx);
    notes.push(`${b.boards} exam board with ${b.marhalas} marhalas`);
  }
  if (def.routine) {
    const r = await def.routine(tx, ctx);
    notes.push(`a class routine (periods: ${r.periods}, rooms: ${r.rooms}, cells: ${r.cells})`);
  }
  if (def.staffLeave) {
    const l = await def.staffLeave(tx, ctx);
    notes.push(
      `${l.types} leave types${l.applications ? ` and ${l.applications} leave applications` : ''}`,
    );
  }
  if (def.library) {
    const l = await def.library(tx, ctx);
    notes.push(`a library of ${l.titles} titles, ${l.copies} copies and ${l.loans} loans`);
  }
  if (def.transport) {
    const tr = await def.transport(tx, ctx);
    notes.push(
      `transport: ${tr.vehicles} vehicles, ${tr.routes} routes, ${tr.stops} stops and ${tr.riders} students riding`,
    );
  }
  if (def.assets) {
    const a = await def.assets(tx, ctx);
    notes.push(`${a.assets} assets in ${a.locations} locations, with ${a.entries} log entries`);
  }
  const punches = def.devices
    ? await seedDemoDevices(tx, {
        tenantId,
        staff: [...userIdByPhone].map(([p, userId]) => ({
          userId,
          phone: p,
          roles: def.staff.filter((m) => phone(m.phone) === p).map((m) => m.role),
        })),
      })
    : [];
  return { staffUserIds, namesBn, sessions, punches, notes };
}

/**
 * Create the demo tenants. Must run as the app role (RLS applies, as in production); only the
 * device punches, which the app role cannot insert, go in as the owner role.
 */
export async function seedDemo(app: PrismaClient, owner: PrismaClient): Promise<void> {
  for (const def of DEMO_TENANTS) {
    let tenantId: string;
    try {
      const tenant = await provisionTenant(app, {
        slug: def.slug,
        name: def.name,
        instituteTypeKey: def.instituteTypeKey,
        status: 'ACTIVE',
        modules: [...(def.modules ?? ALL_MODULES), ...PHASE2_MODULES, ...SELF_SERVE_2A_MODULES],
        academicYear: {
          name: '2026',
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-12-31'),
        },
      });
      tenantId = tenant.id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        console.log(`  ${def.slug}: already exists, skipped`);
        continue;
      }
      throw error;
    }
    const { staffUserIds, namesBn, sessions, punches, notes } = await withTenant(
      app,
      tenantId,
      (tx) => seedTenantData(tx, tenantId, def),
      { timeout: 120_000 },
    );
    // In the institute's context: forced RLS applies to the owner role too.
    if (punches.length > 0) {
      await withTenant(owner, tenantId, (tx) => tx.devicePunch.createMany({ data: punches }));
    }

    // RLS lets a user update only their own row, so passwords and Bangla names are set as
    // that user.
    const passwordHash = await hash(DEMO_STAFF_PASSWORD);
    for (const userId of new Set([...staffUserIds, ...namesBn.keys()])) {
      await withContext(app, { userId }, (tx) =>
        tx.user.update({
          where: { id: userId },
          data: {
            nameBn: namesBn.get(userId) ?? null,
            ...(staffUserIds.includes(userId) ? { passwordHash } : {}),
          },
        }),
      );
    }
    const devices = def.devices ? `, 2 devices, ${punches.length} staff punches` : '';
    const extra = notes.map((n) => `, ${n}`).join('');
    console.log(
      `  ${def.slug}: created (${def.students.length} students, ${sessions} past registers${devices}${extra})`,
    );
  }
}
