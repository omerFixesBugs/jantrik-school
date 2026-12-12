import { z } from 'zod';

// Ready Excel lists for the government's forms (workload item 4, 13 Dec 2026): the education
// board's registration data (SSC/HSC), the stipend (upobritti) list and the BANBEIS survey's
// counts, from fields Jantrik already holds. Every layout here is a draft: **verify against a real
// sample** of the board's, the stipend office's and BANBEIS's own sheets before relying on it
// (the README sheet of each file says so). Headers are Bangla / English; the values are as the
// forms are filled in, in English (names, dates DD/MM/YYYY, IDs ASCII).

export const ROSTER_EXPORT_KINDS = ['board-registration', 'stipend', 'banbeis'] as const;
export type RosterExportKind = (typeof ROSTER_EXPORT_KINDS)[number];

/** GET /roster-exports/:kind: a class (and section) of a year, or the whole institute. */
export const rosterExportQuerySchema = z.strictObject({
  /** The year whose enrolment is listed; the current year when not given. */
  academicYearId: z.uuid().optional(),
  classLevelId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
});
export type RosterExportQuery = z.output<typeof rosterExportQuerySchema>;

/** The fields one student's row may carry, in the order a list may use them. */
export const ROSTER_FIELDS = [
  'studentCode',
  'className',
  'section',
  'group',
  'roll',
  'nameEn',
  'nameBn',
  'fatherNameEn',
  'fatherNameBn',
  'motherNameEn',
  'motherNameBn',
  'dateOfBirth',
  'gender',
  'religion',
  'birthRegistrationNo',
  'guardianName',
  'guardianPhone',
  'attendancePercent',
  'presentAddress',
  'permanentAddress',
] as const;
export type RosterField = (typeof ROSTER_FIELDS)[number];

/** Each field's column header: Bangla / English. */
export const ROSTER_HEADERS: Record<RosterField, string> = {
  studentCode: 'শিক্ষার্থী আইডি / Student ID',
  className: 'শ্রেণি / Class',
  section: 'শাখা / Section',
  group: 'বিভাগ / Group',
  roll: 'রোল / Roll',
  nameEn: 'নাম (ইংরেজি) / Name (English)',
  nameBn: 'নাম (বাংলা) / Name (Bangla)',
  fatherNameEn: 'পিতার নাম (ইংরেজি) / Father (English)',
  fatherNameBn: 'পিতার নাম (বাংলা) / Father (Bangla)',
  motherNameEn: 'মাতার নাম (ইংরেজি) / Mother (English)',
  motherNameBn: 'মাতার নাম (বাংলা) / Mother (Bangla)',
  dateOfBirth: 'জন্ম তারিখ / Date of birth',
  gender: 'লিঙ্গ / Gender',
  religion: 'ধর্ম / Religion',
  birthRegistrationNo: 'জন্ম নিবন্ধন নম্বর / Birth registration no.',
  guardianName: 'অভিভাবকের নাম / Guardian',
  guardianPhone: 'অভিভাবকের মোবাইল / Guardian mobile',
  attendancePercent: 'উপস্থিতি (%) / Attendance (%)',
  presentAddress: 'বর্তমান ঠিকানা / Present address',
  permanentAddress: 'স্থায়ী ঠিকানা / Permanent address',
};

/**
 * The student lists' columns (draft layouts: verify against a real sample). The board's
 * registration: identity as on the birth registration, the group, both addresses. The stipend
 * list: identity, the guardian's mobile (the stipend is paid to it) and the year's attendance
 * (when the institute takes attendance in Jantrik).
 */
export const ROSTER_COLUMNS: Record<
  Exclude<RosterExportKind, 'banbeis'>,
  readonly RosterField[]
> = {
  'board-registration': [
    'studentCode',
    'className',
    'section',
    'group',
    'roll',
    'nameEn',
    'nameBn',
    'fatherNameEn',
    'fatherNameBn',
    'motherNameEn',
    'motherNameBn',
    'dateOfBirth',
    'gender',
    'religion',
    'birthRegistrationNo',
    'guardianPhone',
    'presentAddress',
    'permanentAddress',
  ],
  stipend: [
    'studentCode',
    'className',
    'section',
    'roll',
    'nameBn',
    'nameEn',
    'gender',
    'dateOfBirth',
    'birthRegistrationNo',
    'fatherNameBn',
    'motherNameBn',
    'guardianName',
    'guardianPhone',
    'attendancePercent',
    'presentAddress',
  ],
};

/** The BANBEIS counts' columns, one row per class (draft: verify against a real sample). */
export const BANBEIS_HEADERS = [
  'শ্রেণি / Class',
  'শাখা / Sections',
  'মোট / Total',
  'ছাত্র / Boys',
  'ছাত্রী / Girls',
  'অন্যান্য / Other gender',
  'লিঙ্গ লেখা নেই / Gender not recorded',
  'ইসলাম / Islam',
  'হিন্দু / Hinduism',
  'বৌদ্ধ / Buddhism',
  'খ্রিষ্টান / Christianity',
  'অন্যান্য ধর্ম / Other religion',
  'ধর্ম লেখা নেই / Religion not recorded',
] as const;

/** The first sheet of every file: what it is, and that its layout must be checked. */
export const ROSTER_README_LINES = [
  'এই ফাইলের কলাম ও ক্রম একটি খসড়া: ব্যবহারের আগে বোর্ড, উপবৃত্তি অফিস বা ব্যানবেইসের আসল নমুনার সাথে মিলিয়ে নিন।',
  'Draft layout: verify the columns and their order against a real sample of the board’s, the stipend office’s or BANBEIS’s own sheet before using it.',
  'শুধু জান্ত্রিকে থাকা তথ্য; খালি ঘর মানে তথ্যটি জান্ত্রিকে নেই। / Only what Jantrik holds; an empty cell means Jantrik does not have it.',
] as const;
