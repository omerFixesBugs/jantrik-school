import { DIARY_KIND_LABELS, LESSON_MARK_LABELS, type LockableModule } from '@jantrik/shared';
import {
  Prisma,
  type AcademicYearCalendar,
  type AttendanceMode,
  type ComponentKind,
  type ExamResultMode,
  type GpaRounding,
  type Locale,
  type PassRule,
  type RoundingMode,
  type ThemePreset,
} from '../generated/prisma/client.js';
import { asTransactionClient, type PrismaClient, type TransactionClient } from '../client.js';
import { DOCUMENT_PRESETS } from './document-presets.js';

// Global reference data: institute types and the templates copied into each new tenant.
// Adding an institute type (ENGLISH_MEDIUM, TECHNICAL, ...) means adding an entry here (or
// rows via an admin tool later) — never code branches on the type key (a code scan checks it:
// packages/db/test/institute-type-scan.test.ts).

interface NamePair {
  code: string;
  bn: string;
  en: string;
  /** Optional Arabic name (a Qawmi jamaat or kitab), display only. */
  ar?: string;
}

/** A default exam part, e.g. CQ 70 (pass 23). `pass` is used under PER_COMPONENT only. */
interface ComponentDef {
  key: string;
  kind: ComponentKind;
  bn: string;
  en: string;
  full: number;
  pass: number | null;
}

interface SubjectDef extends NamePair {
  group?: string;
  /** In the class's elective pool (chosen per student: compulsory or 4th subject). */
  optional?: boolean;
  passRule?: PassRule;
  components?: ComponentDef[];
  /** Combined pass mark per kind (pass rule COMBINED). */
  passGroups?: { kind: ComponentKind; pass: number }[];
}

interface ClassLevelDef extends NamePair {
  subjects: SubjectDef[];
  /** Its sections are Hifz halaqas (madrasa pack 1b, MP-15). */
  tracksHifz?: boolean;
  /** The code of its department (build program item 1), one of its type's `departments`. */
  department?: string;
}

interface InstituteTypeDef {
  key: string;
  bn: string;
  en: string;
  defaultLocale: Locale;
  /** Default attendance_settings.mode for new tenants of this type. */
  attendanceMode: AttendanceMode;
  /** The theme its institutes get until the owner picks another (packages/shared themes). */
  defaultTheme: ThemePreset;
  /** Shows the Hijri date until an admin chooses (calendar_settings, madrasa pack 1c). */
  showHijri?: boolean;
  /** How new academic years are proposed until an admin chooses (item 1); none: GREGORIAN. */
  academicYearCalendar?: AcademicYearCalendar;
  gradingScheme: string;
  labels: Record<string, [bn: string, en: string]>;
  studyGroups: NamePair[];
  /** Departments grouping the class levels (build program item 1), in order. */
  departments?: NamePair[];
  classLevels: ClassLevelDef[];
  /**
   * The modules a self-serve sign-up ticks when this type is picked (SS-17, the owner's decision
   * of 28 Dec 2026; self-serve step 6b, SS-6b.2): its starting set, which the person may change.
   * CORE is never listed (it is always on). Read by GET /public/signup/options.
   */
  signupModules: LockableModule[];
}

interface GradingSchemeDef {
  key: string;
  bn: string;
  en: string;
  roundingMode: RoundingMode;
  gpaMax: number;
  optionalBonusAbove: number | null;
  gpaDecimals: number;
  gpaRounding: GpaRounding;
  compulsoryFailZero: boolean;
  /** The mode a new graded exam gets (DIVISION for Befaq-style results); none: GPA. */
  defaultResultMode?: ExamResultMode;
  /** `names`: display names [bn, en, ar] (divisions); without them the letter is shown. */
  bands: {
    min: number;
    max: number;
    letter: string;
    point: number;
    names?: [bn: string, en: string, ar: string];
  }[];
}

export const GRADING_SCHEMES: GradingSchemeDef[] = [
  {
    key: 'BD_GPA_5',
    bn: 'জিপিএ ৫.০ (বাংলাদেশ)',
    en: 'Bangladesh GPA 5.0',
    roundingMode: 'NONE',
    // NCTB: capped at 5.00; the 4th subject adds only its points above 2.00; any failed
    // compulsory subject makes the GPA 0. Truncation to 2 decimals is to be verified against a
    // real board marksheet (docs/decisions-pending.md).
    gpaMax: 5,
    optionalBonusAbove: 2,
    gpaDecimals: 2,
    gpaRounding: 'TRUNCATE',
    compulsoryFailZero: true,
    bands: [
      { min: 80, max: 100, letter: 'A+', point: 5 },
      { min: 70, max: 79, letter: 'A', point: 4 },
      { min: 60, max: 69, letter: 'A-', point: 3.5 },
      { min: 50, max: 59, letter: 'B', point: 3 },
      { min: 40, max: 49, letter: 'C', point: 2 },
      { min: 33, max: 39, letter: 'D', point: 1 },
      { min: 0, max: 32, letter: 'F', point: 0 },
    ],
  },
  {
    // Befaq-style divisions (madrasa pack 1a, decisions MP-5 to MP-7). The band edges, the names
    // and the rule that any failed kitab gives Rasib are defaults to VERIFY AGAINST A REAL BEFAQ
    // MARKSHEET. Results in DIVISION mode never show a GPA: the points are only an order (the
    // 0-point band is the fail band, as in every scheme).
    key: 'QAWMI_DIVISION',
    bn: 'ডিভিশন (কওমি, বেফাক ধাঁচে)',
    en: 'Division (Qawmi, Befaq style)',
    roundingMode: 'NONE',
    gpaMax: 4,
    optionalBonusAbove: null,
    gpaDecimals: 2,
    gpaRounding: 'TRUNCATE',
    compulsoryFailZero: true,
    defaultResultMode: 'DIVISION',
    bands: [
      { min: 80, max: 100, letter: 'Mumtaz', point: 4, names: ['মুমতায', 'Mumtaz', 'ممتاز'] },
      {
        min: 65,
        max: 79,
        letter: 'Jayyid Jiddan',
        point: 3,
        names: ['জায়্যিদ জিদ্দান', 'Jayyid Jiddan', 'جيد جدا'],
      },
      { min: 50, max: 64, letter: 'Jayyid', point: 2, names: ['জায়্যিদ', 'Jayyid', 'جيد'] },
      { min: 33, max: 49, letter: 'Maqbul', point: 1, names: ['মাকবুল', 'Maqbul', 'مقبول'] },
      { min: 0, max: 32, letter: 'Rasib', point: 0, names: ['রাসিব', 'Rasib', 'راسب'] },
    ],
  },
];

const s = (code: string, bn: string, en: string, extra: Partial<SubjectDef> = {}): SubjectDef => ({
  code,
  bn,
  en,
  ...extra,
});

const BAN = s('BAN', 'বাংলা', 'Bangla');
const ENG = s('ENG', 'ইংরেজি', 'English');
const MATH = s('MATH', 'গণিত', 'Mathematics');
const BGS = s('BGS', 'বাংলাদেশ ও বিশ্বপরিচয়', 'Bangladesh and Global Studies');
const SCI = s('SCI', 'বিজ্ঞান', 'Science');
const REL = s('REL', 'ধর্ম ও নৈতিক শিক্ষা', 'Religion and Moral Education');
const ICT = s('ICT', 'তথ্য ও যোগাযোগ প্রযুক্তি', 'Information and Communication Technology');
const PHY = s('PHY', 'পদার্থবিজ্ঞান', 'Physics');
const CHEM = s('CHEM', 'রসায়ন', 'Chemistry');
const BIO = s('BIO', 'জীববিজ্ঞান', 'Biology');
const HMATH = s('HMATH', 'উচ্চতর গণিত', 'Higher Mathematics');

// Default exam parts (NCTB practice; to be verified against a real school marksheet). Pass
// marks are round-half-up(33% × full): 70 → 23, 30 → 10, 50 → 17, 25 → 8, 100 → 33.
const pass33 = (full: number) => Math.floor(full * 0.33 + 0.5);
const part = (key: string, kind: ComponentKind, bn: string, en: string, full: number) => ({
  key,
  kind,
  bn,
  en,
  full,
  pass: pass33(full),
});
const CQ = (full: number) => part('CQ', 'CQ', 'সৃজনশীল', 'Creative (CQ)', full);
const MCQ = (full: number) => part('MCQ', 'MCQ', 'বহুনির্বাচনি', 'MCQ', full);
const PRACTICAL = (full: number) => part('PRACTICAL', 'PRACTICAL', 'ব্যবহারিক', 'Practical', full);
const WRITTEN = (full: number) => part('WRITTEN', 'WRITTEN', 'লিখিত', 'Written', full);
const CQ_MCQ = [CQ(70), MCQ(30)];
const WITH_PRACTICAL = [CQ(50), MCQ(25), PRACTICAL(25)];

/** Two papers graded together: same-kind parts are summed and checked against one mark. */
function twoPapers(kinds: { kind: ComponentKind; bn: string; en: string; full: number }[]) {
  const papers = [
    { key: 'P1', bn: '১ম পত্র', en: '1st paper' },
    { key: 'P2', bn: '২য় পত্র', en: '2nd paper' },
  ];
  const single = kinds.length === 1;
  const components = papers.flatMap((p) =>
    kinds.map((k) => ({
      key: single ? p.key : `${p.key}_${k.kind}`,
      kind: k.kind,
      bn: single ? p.bn : `${p.bn} ${k.bn}`,
      en: single ? p.en : `${p.en} ${k.en}`,
      full: k.full,
      pass: null,
    })),
  );
  return {
    passRule: 'COMBINED' as const,
    components,
    passGroups: kinds.map((k) => ({ kind: k.kind, pass: pass33(k.full * papers.length) })),
  };
}

/** Exam parts for an NCTB subject (classes 6–10; none below class 6). */
function nctbMarks(code: string, n: number): Partial<SubjectDef> {
  if (n < 6) return {};
  if (n <= 8) return { components: code === 'ENG' ? [WRITTEN(100)] : CQ_MCQ };
  switch (code) {
    case 'BAN':
      return twoPapers([
        { kind: 'CQ', bn: 'সৃজনশীল', en: 'CQ', full: 70 },
        { kind: 'MCQ', bn: 'বহুনির্বাচনি', en: 'MCQ', full: 30 },
      ]);
    case 'ENG':
      return twoPapers([{ kind: 'WRITTEN', bn: 'লিখিত', en: 'Written', full: 100 }]);
    case 'ICT':
      return { components: [MCQ(25), PRACTICAL(25)] };
    case 'PHY':
    case 'CHEM':
    case 'BIO':
    case 'HMATH':
      return { components: WITH_PRACTICAL };
    default:
      return { components: CQ_MCQ };
  }
}

const BN_ORDINALS = [
  'প্রথম',
  'দ্বিতীয়',
  'তৃতীয়',
  'চতুর্থ',
  'পঞ্চম',
  'ষষ্ঠ',
  'সপ্তম',
  'অষ্টম',
  'নবম',
  'দশম',
];

function nctbSubjects(n: number): SubjectDef[] {
  return nctbSubjectList(n).map((sub) => ({ ...sub, ...nctbMarks(sub.code, n) }));
}

function nctbSubjectList(n: number): SubjectDef[] {
  if (n <= 2) return [BAN, ENG, MATH];
  if (n <= 5) return [BAN, ENG, MATH, BGS, SCI, REL];
  if (n <= 8) return [BAN, ENG, MATH, SCI, BGS, ICT, REL];
  return [
    BAN,
    ENG,
    MATH,
    ICT,
    REL,
    // Science group
    { ...PHY, group: 'SCIENCE' },
    { ...CHEM, group: 'SCIENCE' },
    // Biology and Higher Maths are the Science pool: each student takes one as compulsory and
    // the other as the 4th subject (student_subject_choices).
    { ...BIO, group: 'SCIENCE', optional: true },
    { ...HMATH, group: 'SCIENCE', optional: true },
    { ...BGS, code: 'BGS_SCI', group: 'SCIENCE' },
    // Business Studies group
    s('ACC', 'হিসাববিজ্ঞান', 'Accounting', { group: 'BUSINESS' }),
    s('FIN', 'ফিন্যান্স ও ব্যাংকিং', 'Finance and Banking', { group: 'BUSINESS' }),
    s('BENT', 'ব্যবসায় উদ্যোগ', 'Business Entrepreneurship', { group: 'BUSINESS' }),
    { ...SCI, code: 'SCI_BUS', group: 'BUSINESS' },
    // Humanities group
    s('HIST', 'বাংলাদেশের ইতিহাস ও বিশ্বসভ্যতা', 'History of Bangladesh and World Civilisation', {
      group: 'HUMANITIES',
    }),
    s('GEO', 'ভূগোল ও পরিবেশ', 'Geography and Environment', { group: 'HUMANITIES' }),
    s('CIV', 'পৌরনীতি ও নাগরিকতা', 'Civics and Citizenship', { group: 'HUMANITIES' }),
    s('ECON', 'অর্থনীতি', 'Economics', { group: 'HUMANITIES' }),
    { ...SCI, code: 'SCI_HUM', group: 'HUMANITIES' },
  ];
}

const NCTB_CLASS_LEVELS: ClassLevelDef[] = BN_ORDINALS.map((bn, i) => ({
  code: `CLASS_${i + 1}`,
  bn: `${bn} শ্রেণি`,
  en: `Class ${i + 1}`,
  subjects: nctbSubjects(i + 1),
}));

const NCTB_STUDY_GROUPS: NamePair[] = [
  { code: 'SCIENCE', bn: 'বিজ্ঞান', en: 'Science' },
  { code: 'BUSINESS', bn: 'ব্যবসায় শিক্ষা', en: 'Business Studies' },
  { code: 'HUMANITIES', bn: 'মানবিক', en: 'Humanities' },
];

const SCHOOL_LABELS: InstituteTypeDef['labels'] = {
  class_level: ['শ্রেণি', 'Class'],
  subject: ['বিষয়', 'Subject'],
  section: ['শাখা', 'Section'],
  academic_year: ['শিক্ষাবর্ষ', 'Academic Year'],
  shift: ['শিফট', 'Shift'],
  study_group: ['বিভাগ', 'Group'],
  student: ['শিক্ষার্থী', 'Student'],
  roll: ['রোল', 'Roll'],
  // Build program item 1 (QS-2): not বিভাগ, which already names the study group here.
  department: ['স্তর', 'Level'],
};

// ───── Qawmi madrasa (madrasa pack 1a, decision MP-10; departments: build program item 1) ─────
// Four departments (বিভাগ), each with its jamaats (classes): Nurani/Maktab, Nazera, Hifz (its
// jamaat's sections are the Hifz halaqas) and Kitab (the primary classes, then the Darse Nizami,
// each jamaat named after its main kitab), with their kitabs (subjects). Every name, the order,
// the departments, the kitab lists, the full marks (100 a kitab) and the pass marks (33) are
// defaults to VERIFY AGAINST A REAL BEFAQ MARKSHEET and with a real Qawmi madrasa: madrasas differ
// and syllabuses change, and each institute edits its own copy. The marhala of each jamaat is
// listed in docs/madrasa.md (no table yet, MP-4).
const ORAL = (full: number) => part('ORAL', 'ORAL', 'মৌখিক', 'Oral', full);
/** A kitab: one written paper of 100 marks, pass 33 (verify against a real Befaq marksheet). */
const kitab = (code: string, bn: string, en: string, ar: string): SubjectDef => ({
  code,
  bn,
  en,
  ar,
  components: [WRITTEN(100)],
});
/** Heard aloud: one oral part of 100 marks, pass 33 (verify against a real Befaq marksheet). */
const oral = (code: string, bn: string, en: string, ar: string): SubjectDef => ({
  code,
  bn,
  en,
  ar,
  components: [ORAL(100)],
});
const QAWMI_GENERAL: SubjectDef[] = [BAN, ENG, MATH].map((sub) => ({
  ...sub,
  components: [WRITTEN(100)],
}));
const QAWMI_PRIMARY_AR = ['الصف الأول', 'الصف الثاني', 'الصف الثالث', 'الصف الرابع', 'الصف الخامس'];

/** The departments of a Qawmi madrasa, in order (build program item 1; verify, QS-3). */
const QAWMI_DEPARTMENTS: NamePair[] = [
  { code: 'NURANI', bn: 'নূরানী / মক্তব', en: 'Nurani / Maktab', ar: 'القسم النوراني' },
  { code: 'NAZERA', bn: 'নাযেরা', en: 'Nazera', ar: 'قسم الناظرة' },
  { code: 'HIFZ', bn: 'হিফযুল কুরআন', en: 'Hifzul Quran', ar: 'قسم تحفيظ القرآن الكريم' },
  { code: 'KITAB', bn: 'কিতাব', en: 'Kitab', ar: 'قسم الكتب' },
];
/** The Nurani/Maktab primer and the duas and masail learnt beside it (verify, QS-3). */
const QAIDA = oral('QAIDA', 'নূরানী কায়দা', 'Nurani Qaida', 'القاعدة النورانية');
const DUA_MASAIL = oral('DUA_MASAIL', 'দোয়া ও মাসআলা', 'Duas and Masail', 'الأدعية والمسائل');

const QAWMI_CLASS_LEVELS: ClassLevelDef[] = [
  // Nurani / Maktab: the Quran's letters and reading, before the Kitab classes.
  {
    code: 'NURANI_SHISHU',
    bn: 'নূরানী শিশু',
    en: 'Nurani Shishu',
    ar: 'النوراني - الروضة',
    department: 'NURANI',
    subjects: [QAIDA, DUA_MASAIL, ...QAWMI_GENERAL],
  },
  {
    code: 'NURANI_1',
    bn: 'নূরানী ১ম',
    en: 'Nurani 1st',
    ar: 'النوراني - السنة الأولى',
    department: 'NURANI',
    subjects: [oral('AMPARA', 'আমপারা', 'Ampara', 'جزء عم'), DUA_MASAIL, ...QAWMI_GENERAL],
  },
  {
    code: 'NURANI_2',
    bn: 'নূরানী ২য়',
    en: 'Nurani 2nd',
    ar: 'النوراني - السنة الثانية',
    department: 'NURANI',
    subjects: [
      oral('QURAN', 'কুরআন শরীফ', 'Quran Sharif', 'القرآن الكريم'),
      kitab('DINIYAT', 'দীনিয়াত', 'Diniyat', 'الدينيات'),
      ...QAWMI_GENERAL,
    ],
  },
  // Nazera: reading the whole Quran by sight, with tajweed.
  {
    code: 'NAZERA',
    bn: 'নাযেরা জামাত',
    en: 'Nazera Jamaat',
    ar: 'جماعة الناظرة',
    department: 'NAZERA',
    subjects: [
      oral('NAZERA', 'নাযেরা', 'Nazera', 'تلاوة القرآن الكريم نظرا'),
      oral('TAJWEED', 'তাজবীদ', 'Tajweed', 'التجويد'),
      kitab('DINIYAT', 'দীনিয়াত', 'Diniyat', 'الدينيات'),
    ],
  },
  // Hifz: the department is "Hifzul Quran"; the class is a jamaat of its own (a Qawmi teacher:
  // "Hifz" shown in place of the class was wrong).
  {
    code: 'HIFZ',
    bn: 'হিফয জামাত',
    en: 'Hifz Jamaat',
    ar: 'جماعة التحفيظ',
    department: 'HIFZ',
    // Its sections are the Hifz halaqas (the Hifz tracker, madrasa pack 1b).
    tracksHifz: true,
    subjects: [
      oral('HIFZ', 'হিফয', 'Hifz', 'الحفظ'),
      oral('TAJWEED', 'তাজবীদ', 'Tajweed', 'التجويد'),
    ],
  },
  // Kitab: the primary classes, then the Darse Nizami.
  ...QAWMI_PRIMARY_AR.map((ar, i) => ({
    code: `CLASS_${i + 1}`,
    bn: `${BN_ORDINALS[i]} শ্রেণি`,
    en: `Class ${i + 1}`,
    ar,
    department: 'KITAB',
    subjects: [
      oral('QURAN', 'কুরআন শরীফ', 'Quran Sharif', 'القرآن الكريم'),
      kitab('DINIYAT', 'দীনিয়াত', 'Diniyat', 'الدينيات'),
      ...(i >= 2 ? [kitab('URDU', 'উর্দু', 'Urdu', 'اللغة الأردية')] : []),
      ...QAWMI_GENERAL,
    ],
  })),
  {
    code: 'MIZAN',
    department: 'KITAB',
    bn: 'মীযান',
    en: 'Mizan',
    ar: 'الميزان',
    subjects: [
      kitab('MIZANUS_SARF', 'মীযানুস সরফ', 'Mizanus Sarf', 'ميزان الصرف'),
      kitab('MUNSHAIB', 'মুনশাইব', "Munsha'ib", 'منشعب'),
      kitab('PANJ_GANJ', 'পাঞ্জেগাঞ্জ', 'Panj Ganj', 'پنج گنج'),
      kitab('URDU', 'উর্দু', 'Urdu', 'اللغة الأردية'),
      kitab('FARSI', 'ফার্সী', 'Farsi', 'اللغة الفارسية'),
      ...QAWMI_GENERAL,
    ],
  },
  {
    code: 'NAHBEMIR',
    department: 'KITAB',
    bn: 'নাহবেমীর',
    en: 'Nahbemir',
    ar: 'نحو مير',
    subjects: [
      kitab('NAHVEMIR', 'নাহবেমীর', 'Nahv-e-Mir', 'نحو مير'),
      kitab('ILMUS_SIGAH', 'ইলমুস সীগাহ', 'Ilmus Sigah', 'علم الصيغة'),
      kitab('RAWDATUL_ADAB', 'রওযাতুল আদব', 'Rawdatul Adab', 'روضة الأدب'),
      kitab('MALA_BUDDA', 'মালাবুদ্দা মিনহু', 'Mala Budda Minhu', 'ما لا بد منه'),
      ...QAWMI_GENERAL,
    ],
  },
  {
    code: 'HIDAYATUN_NAHU',
    department: 'KITAB',
    bn: 'হেদায়াতুন্নাহু',
    en: 'Hidayatun Nahu',
    ar: 'هداية النحو',
    subjects: [
      kitab('HIDAYATUN_NAHU', 'হেদায়াতুন্নাহু', 'Hidayatun Nahu', 'هداية النحو'),
      kitab('QUDURI', 'কুদূরী', 'Al-Quduri', 'مختصر القدوري'),
      kitab('NURUL_IZAH', 'নূরুল ঈযাহ', 'Nurul Izah', 'نور الإيضاح'),
      kitab('MIRQAT', 'মিরকাত', 'Mirqat', 'مرقاة'),
      kitab('NAFHATUL_ARAB', 'নাফহাতুল আরব', 'Nafhatul Arab', 'نفحة العرب'),
      ...QAWMI_GENERAL.slice(0, 2),
    ],
  },
  {
    code: 'KAFIYA',
    department: 'KITAB',
    bn: 'কাফিয়া',
    en: 'Kafiya',
    ar: 'الكافية',
    subjects: [
      kitab('KAFIYA', 'কাফিয়া', 'Al-Kafiya', 'الكافية'),
      kitab('USULUSH_SHASHI', 'উসূলুশ শাশী', 'Usul al-Shashi', 'أصول الشاشي'),
      kitab('SHARHE_TAHZIB', 'শরহে তাহযীব', 'Sharh al-Tahzib', 'شرح التهذيب'),
      kitab('KANZUD_DAQAIQ', 'কানযুদ দাকায়েক', 'Kanz al-Daqaiq', 'كنز الدقائق'),
      kitab('TARJAMATUL_QURAN', 'তরজমাতুল কুরআন', 'Tarjamatul Quran', 'ترجمة القرآن'),
    ],
  },
  {
    code: 'SHARHE_BEKAYA',
    department: 'KITAB',
    bn: 'শরহে বেকায়া',
    en: 'Sharhe Bekaya',
    ar: 'شرح الوقاية',
    subjects: [
      kitab('SHARHUL_WIQAYA', 'শরহুল বেকায়া', 'Sharh al-Wiqaya', 'شرح الوقاية'),
      kitab('NURUL_ANWAR', 'নূরুল আনওয়ার', 'Nur al-Anwar', 'نور الأنوار'),
      kitab('SHARHE_JAMI', 'শরহে জামী', 'Sharh al-Jami', 'شرح الجامي'),
      kitab('MAQAMAT', 'মাকামাতে হারীরী', 'Maqamat al-Hariri', 'مقامات الحريري'),
      kitab('QUTBI', 'কুতবী', 'Al-Qutbi', 'القطبي'),
    ],
  },
  {
    code: 'JALALAIN',
    department: 'KITAB',
    bn: 'জালালাইন',
    en: 'Jalalain',
    ar: 'الجلالين',
    subjects: [
      kitab('TAFSIR_JALALAIN', 'তাফসীরে জালালাইন', 'Tafsir al-Jalalayn', 'تفسير الجلالين'),
      kitab(
        'HIDAYA_1',
        'হেদায়া (১ম ও ২য় খণ্ড)',
        'Al-Hidaya (vols 1–2)',
        'الهداية (الأول والثاني)',
      ),
      kitab('MUKHTASARUL_MAANI', 'মুখতাসারুল মাআনী', "Mukhtasar al-Ma'ani", 'مختصر المعاني'),
      kitab('AL_FAWZUL_KABIR', 'আল-ফাওযুল কাবীর', 'Al-Fawz al-Kabir', 'الفوز الكبير'),
      kitab('AQIDATUT_TAHAWI', 'আকীদাতুত তহাবী', 'Al-Aqida al-Tahawiyya', 'العقيدة الطحاوية'),
    ],
  },
  {
    code: 'MISHKAT',
    department: 'KITAB',
    bn: 'মেশকাত',
    en: 'Mishkat',
    ar: 'المشكاة',
    subjects: [
      kitab('MISHKAT', 'মিশকাতুল মাসাবীহ', 'Mishkat al-Masabih', 'مشكاة المصابيح'),
      kitab(
        'HIDAYA_3',
        'হেদায়া (৩য় ও ৪র্থ খণ্ড)',
        'Al-Hidaya (vols 3–4)',
        'الهداية (الثالث والرابع)',
      ),
      kitab('SHARHUL_AQAID', 'শরহুল আকাঈদ', "Sharh al-Aqa'id", 'شرح العقائد النسفية'),
      kitab('BAYZAWI', 'তাফসীরে বায়যাভী', 'Tafsir al-Baydawi', 'تفسير البيضاوي'),
      kitab('NUKHBATUL_FIKAR', 'শরহু নুখবাতিল ফিকার', 'Sharh Nukhbat al-Fikar', 'شرح نخبة الفكر'),
    ],
  },
  {
    code: 'DAWRAH',
    department: 'KITAB',
    bn: 'দাওরায়ে হাদীস',
    en: 'Dawrah-e-Hadith',
    ar: 'دورة الحديث',
    subjects: [
      kitab(
        'BUKHARI_1',
        'সহীহ বুখারী (১ম খণ্ড)',
        'Sahih al-Bukhari (vol 1)',
        'صحيح البخاري (الجزء الأول)',
      ),
      kitab(
        'BUKHARI_2',
        'সহীহ বুখারী (২য় খণ্ড)',
        'Sahih al-Bukhari (vol 2)',
        'صحيح البخاري (الجزء الثاني)',
      ),
      kitab('MUSLIM', 'সহীহ মুসলিম', 'Sahih Muslim', 'صحيح مسلم'),
      kitab('TIRMIZI', 'জামে তিরমিযী', 'Jami al-Tirmidhi', 'جامع الترمذي'),
      kitab('ABU_DAWUD', 'সুনানে আবু দাউদ', 'Sunan Abi Dawud', 'سنن أبي داود'),
      kitab('NASAI', 'সুনানে নাসাঈ', "Sunan al-Nasa'i", 'سنن النسائي'),
      kitab('IBN_MAJAH', 'সুনানে ইবনে মাজাহ', 'Sunan Ibn Majah', 'سنن ابن ماجه'),
      kitab('TAHAWI', 'শরহু মাআনিল আসার', "Sharh Ma'ani al-Athar", 'شرح معاني الآثار'),
      kitab('MUWATTA', 'মুয়াত্তা (মালিক ও মুহাম্মাদ)', 'Al-Muwatta', 'الموطأ'),
      kitab('SHAMAIL', 'শামায়েলে তিরমিযী', "Al-Shama'il", 'الشمائل المحمدية'),
    ],
  },
];

// ───── Aliya madrasa (docs/aliya.md; decisions AL-1 to AL-18) ─────
// Institutes under the Bangladesh Madrasah Education Board: Ibtedayi (classes 1–5), Dakhil (6–10)
// and Alim (1st and 2nd year), with GPA results as an NCTB school's. The general subjects are
// NCTB's; the Islamic subjects and Arabic carry Arabic names. Every board rule here is a default
// each institute edits in its own copy:
// - The subject lists of every class are to VERIFY AGAINST A REAL DAKHIL/ALIM MARKSHEET.
// - Full and pass marks, to VERIFY AGAINST A REAL DAKHIL/ALIM MARKSHEET: Dakhil 6–10 take the NCTB
//   school's parts for the same class (the Islamic subjects NCTB's default CQ 70 + MCQ 30), and
//   Ibtedayi and Alim have none yet (as NCTB's classes 1–5, and there is no HSC template to reuse).
// - Which papers combine, to VERIFY AGAINST A REAL DAKHIL/ALIM MARKSHEET: Arabic 1st and 2nd paper
//   are one subject passed on both papers together, as NCTB's English (decision AL-4).
// - The groups (Science and Humanities in Dakhil 9–10 and Alim, no Mujabbid or Business Studies
//   group yet) are to VERIFY AGAINST A REAL DAKHIL/ALIM MARKSHEET.
// - The 4th subject (Biology or Higher Maths, the Science group's pool, as NCTB's) is to VERIFY
//   AGAINST A REAL DAKHIL/ALIM MARKSHEET.
// - The grade bands are NCTB's BD_GPA_5 (the board publishes on the same GPA scale), to VERIFY
//   AGAINST A REAL DAKHIL/ALIM MARKSHEET.
const QURAN_TAJWEED = s('QURAN_TAJWEED', 'কুরআন মাজিদ ও তাজবীদ', 'Quran Majid and Tajweed', {
  ar: 'القرآن المجيد والتجويد',
});
const HADITH = s('HADITH', 'হাদিস শরিফ', 'Hadith Sharif', { ar: 'الحديث الشريف' });
const AQAID_FIQH = s('AQAID_FIQH', 'আকাইদ ও ফিকহ', 'Aqaid and Fiqh', { ar: 'العقائد والفقه' });
const FIQH = s('FIQH', 'ফিকহ ও উসূলুল ফিকহ', 'Fiqh and Usul al-Fiqh', {
  ar: 'الفقه وأصول الفقه',
});
const ARB = s('ARB', 'আরবি', 'Arabic', { ar: 'اللغة العربية' });
const ISLAMIC_HISTORY = s('ISLAMIC_HISTORY', 'ইসলামের ইতিহাস', 'Islamic History', {
  ar: 'التاريخ الإسلامي',
});
const BALAGHA_MANTIQ = s('BALAGHA_MANTIQ', 'বালাগাত ও মানতিক', 'Balagha and Mantiq', {
  ar: 'البلاغة والمنطق',
});
const ECON = s('ECON', 'অর্থনীতি', 'Economics');

/** The Science group's subjects, Biology and Higher Maths in the pool (as NCTB's 9–10). */
const ALIYA_SCIENCE: SubjectDef[] = [
  { ...PHY, group: 'SCIENCE' },
  { ...CHEM, group: 'SCIENCE' },
  { ...BIO, group: 'SCIENCE', optional: true },
  { ...HMATH, group: 'SCIENCE', optional: true },
];

/** Ibtedayi and Dakhil subjects of class n (1–10). */
function aliyaSubjectList(n: number): SubjectDef[] {
  if (n <= 2) return [QURAN_TAJWEED, ARB, BAN, ENG, MATH];
  if (n <= 5) return [QURAN_TAJWEED, AQAID_FIQH, ARB, BAN, ENG, MATH, BGS, SCI];
  if (n <= 8) return [QURAN_TAJWEED, HADITH, AQAID_FIQH, ARB, BAN, ENG, MATH, SCI, BGS, ICT];
  return [
    QURAN_TAJWEED,
    HADITH,
    ARB,
    AQAID_FIQH,
    BAN,
    ENG,
    MATH,
    ICT,
    ...ALIYA_SCIENCE,
    { ...ISLAMIC_HISTORY, group: 'HUMANITIES' },
    { ...BGS, code: 'BGS_HUM', group: 'HUMANITIES' },
    { ...SCI, code: 'SCI_HUM', group: 'HUMANITIES' },
  ];
}

/**
 * A subject's default parts in class n: none in Ibtedayi; in Dakhil, Arabic's two written papers
 * passed together (66 of 200) and NCTB's parts for every other code (CQ 70 + MCQ 30 by default).
 */
function aliyaMarks(code: string, n: number): Partial<SubjectDef> {
  if (n < 6) return {};
  if (code === 'ARB') {
    return twoPapers([{ kind: 'WRITTEN', bn: 'লিখিত', en: 'Written', full: 100 }]);
  }
  return nctbMarks(code, n);
}

/** Alim 1st and 2nd year: no default parts yet (decision AL-3). */
const ALIM_SUBJECTS: SubjectDef[] = [
  QURAN_TAJWEED,
  HADITH,
  FIQH,
  ARB,
  BAN,
  ENG,
  ICT,
  ...ALIYA_SCIENCE,
  { ...ISLAMIC_HISTORY, group: 'HUMANITIES' },
  { ...BALAGHA_MANTIQ, group: 'HUMANITIES' },
  { ...ECON, group: 'HUMANITIES' },
];

const ALIYA_CLASS_AR = [
  ...QAWMI_PRIMARY_AR,
  'الصف السادس',
  'الصف السابع',
  'الصف الثامن',
  'الصف التاسع',
  'الصف العاشر',
];

const ALIYA_CLASS_LEVELS: ClassLevelDef[] = [
  ...ALIYA_CLASS_AR.map((ar, i) => ({
    code: `CLASS_${i + 1}`,
    bn: `${BN_ORDINALS[i]} শ্রেণি`,
    en: `Class ${i + 1}`,
    ar,
    subjects: aliyaSubjectList(i + 1).map((sub) => ({ ...sub, ...aliyaMarks(sub.code, i + 1) })),
  })),
  {
    code: 'ALIM_1',
    bn: 'আলিম ১ম বর্ষ',
    en: 'Alim 1st year',
    ar: 'العالم - السنة الأولى',
    subjects: ALIM_SUBJECTS,
  },
  {
    code: 'ALIM_2',
    bn: 'আলিম ২য় বর্ষ',
    en: 'Alim 2nd year',
    ar: 'العالم - السنة الثانية',
    subjects: ALIM_SUBJECTS,
  },
];

/** Science and Humanities (মানবিক; "সাধারণ / General" on older Dakhil marksheets). */
const ALIYA_STUDY_GROUPS: NamePair[] = [
  { code: 'SCIENCE', bn: 'বিজ্ঞান', en: 'Science' },
  { code: 'HUMANITIES', bn: 'মানবিক', en: 'Humanities' },
];

/**
 * SS-17 (the owner, 28 Dec 2026): every type starts with Attendance, Fees, Exams, Notices and
 * Documents ticked; Admission and Online payments start unticked.
 */
const SIGNUP_MODULES: LockableModule[] = ['ATTENDANCE', 'FEES', 'EXAMS', 'NOTICES', 'DOCUMENTS'];

export const INSTITUTE_TYPES: InstituteTypeDef[] = [
  {
    key: 'COACHING',
    bn: 'কোচিং সেন্টার',
    en: 'Coaching Centre',
    defaultLocale: 'bn',
    attendanceMode: 'PER_SESSION',
    defaultTheme: 'COACHING',
    gradingScheme: 'BD_GPA_5',
    signupModules: SIGNUP_MODULES,
    labels: {
      class_level: ['কোর্স', 'Course'],
      subject: ['বিষয়', 'Subject'],
      section: ['ব্যাচ', 'Batch'],
      academic_year: ['সেশন', 'Session'],
      shift: ['শিফট', 'Shift'],
      study_group: ['বিভাগ', 'Group'],
      student: ['শিক্ষার্থী', 'Student'],
      roll: ['আইডি', 'ID'],
      department: ['স্তর', 'Level'],
    },
    studyGroups: [],
    classLevels: [
      ...[6, 7, 8].map((n) => ({
        code: `CLASS_${n}`,
        bn: `${BN_ORDINALS[n - 1]} শ্রেণি`,
        en: `Class ${n}`,
        subjects: [MATH, ENG, SCI],
      })),
      ...[9, 10].map((n) => ({
        code: `CLASS_${n}`,
        bn: `${BN_ORDINALS[n - 1]} শ্রেণি (এসএসসি)`,
        en: `Class ${n} (SSC)`,
        subjects: [MATH, HMATH, PHY, CHEM, BIO, ENG],
      })),
      {
        code: 'HSC_1',
        bn: 'একাদশ শ্রেণি (এইচএসসি)',
        en: 'HSC 1st Year',
        subjects: [PHY, CHEM, BIO, HMATH, ENG, ICT],
      },
      {
        code: 'HSC_2',
        bn: 'দ্বাদশ শ্রেণি (এইচএসসি)',
        en: 'HSC 2nd Year',
        subjects: [PHY, CHEM, BIO, HMATH, ENG, ICT],
      },
    ],
  },
  {
    key: 'NCTB_SCHOOL_BN',
    bn: 'এনসিটিবি স্কুল (বাংলা ভার্সন)',
    en: 'NCTB School (Bangla Version)',
    defaultLocale: 'bn',
    attendanceMode: 'DAILY',
    defaultTheme: 'SCHOOL',
    gradingScheme: 'BD_GPA_5',
    signupModules: SIGNUP_MODULES,
    labels: SCHOOL_LABELS,
    studyGroups: NCTB_STUDY_GROUPS,
    classLevels: NCTB_CLASS_LEVELS,
  },
  {
    key: 'NCTB_SCHOOL_EN',
    bn: 'এনসিটিবি স্কুল (ইংলিশ ভার্সন)',
    en: 'NCTB School (English Version)',
    defaultLocale: 'en',
    attendanceMode: 'DAILY',
    defaultTheme: 'ENGLISH_MEDIUM',
    gradingScheme: 'BD_GPA_5',
    signupModules: SIGNUP_MODULES,
    labels: SCHOOL_LABELS,
    studyGroups: NCTB_STUDY_GROUPS,
    classLevels: NCTB_CLASS_LEVELS,
  },
  {
    // Added at the owner's request (night run 29 Nov 2026, madrasa pack phase 1); CLAUDE.md's
    // launch types are coaching and NCTB school. Everything Qawmi is data above: verify against a
    // real Befaq marksheet.
    key: 'QAWMI',
    bn: 'কওমি মাদ্রাসা',
    en: 'Qawmi Madrasa',
    defaultLocale: 'bn',
    attendanceMode: 'DAILY',
    defaultTheme: 'MADRASA',
    // Madrasa pack 1c (MP-26): a madrasa sees the Hijri date beside the others from the start.
    showHijri: true,
    // Build program item 1 (QS-6): new years proposed from 1 Shawwal to the end of Shaban.
    academicYearCalendar: 'HIJRI',
    gradingScheme: 'QAWMI_DIVISION',
    // SS-17: a Qawmi madrasa also starts with Hifz, Donations and Boarding.
    signupModules: [...SIGNUP_MODULES, 'HIFZ', 'DONATIONS', 'BOARDING'],
    labels: {
      class_level: ['জামাত', 'Jamaat'],
      subject: ['কিতাব', 'Kitab'],
      section: ['শাখা', 'Section'],
      academic_year: ['শিক্ষাবর্ষ', 'Academic Year'],
      shift: ['শিফট', 'Shift'],
      // Not বিভাগ: that word names the departments here (build program item 1, QS-13).
      study_group: ['গ্রুপ', 'Group'],
      // Not ছাত্র: that is male-only, and girls' madrasas exist (decision MP-3).
      student: ['শিক্ষার্থী', 'Student'],
      roll: ['রোল', 'Roll'],
      // Build program item 1: Nurani, Nazera, Hifz and Kitab are departments (বিভাগ).
      department: ['বিভাগ', 'Department'],
    },
    studyGroups: [],
    departments: QAWMI_DEPARTMENTS,
    classLevels: QAWMI_CLASS_LEVELS,
  },
  {
    // Added at the owner's request (day run 30 Nov 2026, Aliya madrasa support). Everything Aliya
    // is data above, to verify against a real Dakhil/Alim marksheet. The school labels (classes,
    // subjects, groups), the madrasa theme and the Hijri date by default (decisions AL-8, AL-9).
    key: 'ALIYA',
    bn: 'আলিয়া মাদ্রাসা',
    en: 'Aliya Madrasa',
    defaultLocale: 'bn',
    attendanceMode: 'DAILY',
    defaultTheme: 'MADRASA',
    showHijri: true,
    gradingScheme: 'BD_GPA_5',
    signupModules: SIGNUP_MODULES,
    labels: SCHOOL_LABELS,
    studyGroups: ALIYA_STUDY_GROUPS,
    classLevels: ALIYA_CLASS_LEVELS,
  },
];

/**
 * A type's starting set for a self-serve sign-up (SS-17, SS-6b.2), a copy; none for a type the
 * reference data does not have.
 */
export function signupStartingModules(typeKey: string): LockableModule[] {
  return [...(INSTITUTE_TYPES.find((t) => t.key === typeKey)?.signupModules ?? [])];
}

/**
 * Upsert all global reference data. Idempotent. Must run as the schema owner
 * (the app role has read-only access to these tables). An advisory lock serialises concurrent
 * callers (e.g. the db and api test setups running in parallel).
 */
export async function seedTemplates(client: PrismaClient): Promise<void> {
  await client.$transaction(
    async (raw) => {
      const tx = asTransactionClient(raw);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jantrik:seed-templates'))`;
      await upsertTemplates(tx);
    },
    { timeout: 120_000 },
  );
}

async function upsertTemplates(owner: TransactionClient): Promise<void> {
  const schemeIds = new Map<string, string>();
  for (const def of GRADING_SCHEMES) {
    const schemeData = {
      nameBn: def.bn,
      nameEn: def.en,
      roundingMode: def.roundingMode,
      gpaMax: def.gpaMax,
      optionalBonusAbove: def.optionalBonusAbove,
      gpaDecimals: def.gpaDecimals,
      gpaRounding: def.gpaRounding,
      compulsoryFailZero: def.compulsoryFailZero,
      defaultResultMode: def.defaultResultMode ?? null,
    };
    const scheme = await owner.gradingSchemeTemplate.upsert({
      where: { key: def.key },
      create: { key: def.key, ...schemeData },
      update: schemeData,
    });
    schemeIds.set(def.key, scheme.id);
    for (const b of def.bands) {
      const data = {
        minPercent: b.min,
        maxPercent: b.max,
        gradePoint: b.point,
        nameBn: b.names?.[0] ?? null,
        nameEn: b.names?.[1] ?? null,
        nameAr: b.names?.[2] ?? null,
      };
      await owner.gradeBandTemplate.upsert({
        where: {
          gradingSchemeTemplateId_letter: { gradingSchemeTemplateId: scheme.id, letter: b.letter },
        },
        create: { gradingSchemeTemplateId: scheme.id, letter: b.letter, ...data },
        update: data,
      });
    }
  }

  for (const [i, def] of INSTITUTE_TYPES.entries()) {
    const typeData = {
      nameBn: def.bn,
      nameEn: def.en,
      defaultLocale: def.defaultLocale,
      attendanceMode: def.attendanceMode,
      defaultTheme: def.defaultTheme,
      showHijri: def.showHijri ?? false,
      academicYearCalendar: def.academicYearCalendar ?? 'GREGORIAN',
      sortOrder: i,
      defaultGradingSchemeTemplateId: schemeIds.get(def.gradingScheme) ?? null,
    };
    const type = await owner.instituteType.upsert({
      where: { key: def.key },
      create: { key: def.key, ...typeData },
      update: typeData,
    });
    const instituteTypeId = type.id;

    // The lesson evaluation words (build program item 2) and the diary's kinds (item 10b) are the
    // same default for every type; a type's own label of the same key would win.
    for (const [key, [valueBn, valueEn]] of Object.entries({
      ...LESSON_MARK_LABELS,
      ...DIARY_KIND_LABELS,
      ...def.labels,
    })) {
      await owner.templateLabel.upsert({
        where: { instituteTypeId_key: { instituteTypeId, key } },
        create: { instituteTypeId, key, valueBn, valueEn },
        update: { valueBn, valueEn },
      });
    }

    const groupIds = new Map<string, string>();
    for (const [order, g] of def.studyGroups.entries()) {
      const data = { nameBn: g.bn, nameEn: g.en, sortOrder: order };
      const group = await owner.templateStudyGroup.upsert({
        where: { instituteTypeId_code: { instituteTypeId, code: g.code } },
        create: { instituteTypeId, code: g.code, ...data },
        update: data,
      });
      groupIds.set(g.code, group.id);
    }

    const departmentIds = new Map<string, string>();
    for (const [order, d] of (def.departments ?? []).entries()) {
      const data = { nameBn: d.bn, nameEn: d.en, nameAr: d.ar ?? null, sortOrder: order };
      const department = await owner.templateDepartment.upsert({
        where: { instituteTypeId_code: { instituteTypeId, code: d.code } },
        create: { instituteTypeId, code: d.code, ...data },
        update: data,
      });
      departmentIds.set(d.code, department.id);
    }

    for (const [order, c] of def.classLevels.entries()) {
      const templateDepartmentId = c.department ? departmentIds.get(c.department) : null;
      if (templateDepartmentId === undefined) {
        throw new Error(`${def.key}/${c.code}: unknown department ${c.department}`);
      }
      const data = {
        nameBn: c.bn,
        nameEn: c.en,
        nameAr: c.ar ?? null,
        sortOrder: order,
        tracksHifz: c.tracksHifz ?? false,
        templateDepartmentId,
      };
      const level = await owner.templateClassLevel.upsert({
        where: { instituteTypeId_code: { instituteTypeId, code: c.code } },
        create: { instituteTypeId, code: c.code, ...data },
        update: data,
      });
      for (const [subjectOrder, sub] of c.subjects.entries()) {
        const subjectData = {
          nameBn: sub.bn,
          nameEn: sub.en,
          nameAr: sub.ar ?? null,
          isOptional: sub.optional ?? false,
          passRule: sub.passRule ?? 'PER_COMPONENT',
          sortOrder: subjectOrder,
          templateStudyGroupId: sub.group ? (groupIds.get(sub.group) ?? null) : null,
        };
        const subject = await owner.templateSubject.upsert({
          where: {
            templateClassLevelId_code: { templateClassLevelId: level.id, code: sub.code },
          },
          create: { templateClassLevelId: level.id, code: sub.code, ...subjectData },
          update: subjectData,
        });
        await upsertMarks(owner, subject.id, sub);
      }
    }
  }

  // After the types: a preset's institute_type_key references institute_types.key.
  await upsertDocumentPresets(owner);
}

/** JSON with sorted keys: a jsonb read back has its own key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The document presets (sprint 1 P8) exactly as DOCUMENT_PRESETS lists them: new keys created,
 * changed ones updated (an unchanged one is not touched, so seeding twice changes nothing), and a
 * preset whose key left the list deleted (no tenant row points at a preset; templates keep only
 * its key).
 */
async function upsertDocumentPresets(owner: TransactionClient): Promise<void> {
  for (const [order, p] of DOCUMENT_PRESETS.entries()) {
    const data = {
      instituteTypeKey: p.instituteTypeKey,
      kind: p.kind,
      nameBn: p.nameBn,
      nameEn: p.nameEn,
      locale: p.locale,
      page: p.page,
      orientation: p.orientation,
      schemaVersion: 1,
      isDefault: p.isDefault,
      sortOrder: order,
    };
    const json = { sheet: p.sheet, front: p.front, back: p.back };
    const write = {
      ...data,
      sheet: (p.sheet as unknown as Prisma.InputJsonObject | null) ?? Prisma.DbNull,
      front: p.front as unknown as Prisma.InputJsonObject,
      back: (p.back as unknown as Prisma.InputJsonObject | null) ?? Prisma.DbNull,
    };
    const existing = await owner.documentTemplatePreset.findUnique({ where: { key: p.key } });
    if (!existing) {
      await owner.documentTemplatePreset.create({ data: { key: p.key, ...write } });
      continue;
    }
    const same =
      (Object.keys(data) as (keyof typeof data)[]).every((k) => existing[k] === data[k]) &&
      canonical({ sheet: existing.sheet, front: existing.front, back: existing.back }) ===
        canonical(json);
    if (!same) await owner.documentTemplatePreset.update({ where: { key: p.key }, data: write });
  }
  await owner.documentTemplatePreset.deleteMany({
    where: { key: { notIn: DOCUMENT_PRESETS.map((p) => p.key) } },
  });
}

/** A template subject's exam parts and combined pass marks, exactly as defined (stale ones go). */
async function upsertMarks(
  owner: TransactionClient,
  templateSubjectId: string,
  sub: SubjectDef,
): Promise<void> {
  const components = sub.components ?? [];
  await owner.templateSubjectComponent.deleteMany({
    where: { templateSubjectId, key: { notIn: components.map((c) => c.key) } },
  });
  for (const [order, c] of components.entries()) {
    const data = {
      kind: c.kind,
      nameBn: c.bn,
      nameEn: c.en,
      fullMarks: c.full,
      passMarks: c.pass,
      sortOrder: order,
    };
    await owner.templateSubjectComponent.upsert({
      where: { templateSubjectId_key: { templateSubjectId, key: c.key } },
      create: { templateSubjectId, key: c.key, ...data },
      update: data,
    });
  }
  const groups = sub.passGroups ?? [];
  await owner.templateSubjectPassGroup.deleteMany({
    where: { templateSubjectId, kind: { notIn: groups.map((g) => g.kind) } },
  });
  for (const g of groups) {
    await owner.templateSubjectPassGroup.upsert({
      where: { templateSubjectId_kind: { templateSubjectId, kind: g.kind } },
      create: { templateSubjectId, kind: g.kind, passMarks: g.pass },
      update: { passMarks: g.pass },
    });
  }
}
