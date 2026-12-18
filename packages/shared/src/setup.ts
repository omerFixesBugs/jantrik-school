import { z } from 'zod';
import type { IsoDate } from './dates.js';
import { isoDateSchema } from './dates-schema.js';
import { toAsciiDigits } from './digits.js';
import { isPlainText } from './documents/layout.js';
import { addYears, LABEL_KEYS, labelKeyProblem, type LabelKey } from './setup-values.js';

// Institute setup (OWNER/ADMIN): academic years, class levels, sections, shifts, subjects, study
// groups and labels. Things in use are deactivated, never deleted (409 IN_USE).

const nameSchema = z.string().trim().min(1).max(80);
/**
 * An Arabic letter: the letters (Lo) of the Arabic blocks and presentation forms, the same ranges
 * as the database CHECK (migration 20261129100000), so the two never disagree. Digits, punctuation,
 * tatweel and the Arabic letter mark are not letters.
 */
export const ARABIC_LETTER =
  /[\u0620-\u063f\u0641-\u064a\u066e\u066f\u0671-\u06d3\u06d5\u06ee\u06ef\u06fa-\u06fc\u06ff\u0750-\u077f\u08a0-\u08c8\ufb50-\ufbb1\ufbd3-\ufd3d\ufd50-\ufd8f\ufd92-\ufdc7\ufdf0-\ufdfb\ufe70-\ufe74\ufe76-\ufefc]/;
/**
 * What an Arabic name never holds: format characters (Cf: the bidi marks and controls, zero-width
 * spaces and joiners, the byte order mark, the Arabic letter mark), line and paragraph separators
 * (Zl, Zp) and controls (Cc). They only hide or reorder text.
 */
const HIDDEN_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/**
 * An optional Arabic name (madrasa pack 1a, MP-11): a Qawmi jamaat or kitab (الميزان). Display
 * only. At most 120 characters with an Arabic letter; no control, format (bidi marks, zero-width,
 * byte order mark) or separator characters, before trimming (the database CHECK refuses them too);
 * empty clears it.
 */
export const nameArSchema = z
  .string()
  // Before trimming: trim() would quietly drop a byte order mark or a line separator at the ends.
  .refine((v) => !HIDDEN_IN_NAME.test(v) && isPlainText(v, false), {
    message: 'Invisible or control characters are not allowed',
  })
  .trim()
  .max(120)
  .refine((v) => v === '' || ARABIC_LETTER.test(v), { message: 'Arabic script only' })
  .transform((v) => (v === '' ? null : v))
  .nullable();
const sortOrderSchema = z.number().int().min(0).max(9999);
/** Machine code (CLASS_6, SCIENCE): letters, digits, _ and -, stored uppercase. */
const codeSchema = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .transform((c) => toAsciiDigits(c).toUpperCase().replace(/\s+/g, '_'))
  .pipe(z.string().regex(/^[A-Z0-9_-]+$/, 'Letters, digits, _ and - only'));
/** Local wall-clock time "HH:MM" (Bangla digits accepted). */
export const timeOfDaySchema = z
  .string()
  .trim()
  .transform((t) => toAsciiDigits(t))
  .pipe(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'));

// ─────────────────────────── Academic years ───────────────────────────

const academicYearFields = z.object({
  name: z.string().trim().min(1).max(40),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
});
const yearRange = <T extends { startDate: IsoDate; endDate: IsoDate }>(y: T) =>
  y.endDate > y.startDate && y.endDate <= addYears(y.startDate, 2);

/** POST /setup/academic-years. `copySectionsFrom`: copy that year's sections (no students). */
export const createAcademicYearSchema = academicYearFields
  .extend({ copySectionsFrom: z.uuid().nullish() })
  .refine(yearRange, { message: 'End must be after start, within 2 years', path: ['endDate'] });
export const updateAcademicYearSchema = academicYearFields.refine(yearRange, {
  message: 'End must be after start, within 2 years',
  path: ['endDate'],
});
export type AcademicYearInput = z.input<typeof createAcademicYearSchema>;

// ─────────────────────────── Class levels, groups, shifts ───────────────────────────

// Update schemas are built from fields without defaults: under .partial() a default would still
// fill in, so a PATCH of only { isActive } would silently reset sortOrder to 0.
const codeNameFields = { code: codeSchema, nameBn: nameSchema, nameEn: nameSchema };
export const createStudyGroupSchema = z.object({
  ...codeNameFields,
  sortOrder: sortOrderSchema.default(0),
});
export const updateStudyGroupSchema = z
  .object({ ...codeNameFields, sortOrder: sortOrderSchema })
  .partial()
  .extend({ isActive: z.boolean().optional() });

/**
 * Departments (বিভাগ, build program item 1): a grouping of class levels any institute may use (a
 * Qawmi madrasa's Nurani, Nazera, Hifz and Kitab). Code, names, an optional Arabic name, order.
 */
export const createDepartmentSchema = createStudyGroupSchema.extend({
  nameAr: nameArSchema.optional(),
});
export const updateDepartmentSchema = updateStudyGroupSchema.extend({
  nameAr: nameArSchema.optional(),
});

/**
 * Class levels also take an optional Arabic name (a Qawmi jamaat), whether their sections are
 * Hifz halaqas (madrasa pack 1b: any institute, any class) and their department (item 1; null:
 * none).
 */
export const createClassLevelSchema = createStudyGroupSchema.extend({
  nameAr: nameArSchema.optional(),
  tracksHifz: z.boolean().optional(),
  departmentId: z.uuid().nullable().optional(),
});
export const updateClassLevelSchema = updateStudyGroupSchema.extend({
  nameAr: nameArSchema.optional(),
  tracksHifz: z.boolean().optional(),
  departmentId: z.uuid().nullable().optional(),
});

const shiftFields = z.object({
  nameBn: nameSchema,
  nameEn: nameSchema,
  startTime: timeOfDaySchema,
  endTime: timeOfDaySchema,
  sortOrder: sortOrderSchema,
});
export const createShiftSchema = shiftFields
  .extend({ sortOrder: sortOrderSchema.default(0) })
  .refine((s) => s.endTime > s.startTime, {
    message: 'End must be after start',
    path: ['endTime'],
  });
export const updateShiftSchema = shiftFields
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine((s) => !s.startTime || !s.endTime || s.endTime > s.startTime, {
    message: 'End must be after start',
    path: ['endTime'],
  });

// ─────────────────────────── Sections, subjects ───────────────────────────

const capacitySchema = z.number().int().min(1).max(1000).nullable();

export const createSectionSchema = z.object({
  academicYearId: z.uuid(),
  classLevelId: z.uuid(),
  name: z.string().trim().min(1).max(40),
  shiftId: z.uuid().nullable().default(null),
  capacity: capacitySchema.default(null),
  sortOrder: sortOrderSchema.default(0),
});
/** The year and class level of a section never change (students are enrolled into them). */
export const updateSectionSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  shiftId: z.uuid().nullable().optional(),
  capacity: capacitySchema.optional(),
  sortOrder: sortOrderSchema.optional(),
  isActive: z.boolean().optional(),
});
export const sectionsQuerySchema = z.object({ academicYearId: z.uuid() });

/** POST /setup/academic-years/:id/copy-teachers (P5): by class and section name. */
export const copyTeachersSchema = z
  .object({
    fromAcademicYearId: z.uuid(),
    classTeachers: z.boolean().default(true),
    subjectTeachers: z.boolean().default(true),
  })
  .refine((v) => v.classTeachers || v.subjectTeachers, { message: 'Pick at least one' });

export interface TeacherCopyResult {
  /** section_teachers rows copied (class teachers and the other teachers of a section). */
  sectionTeachers: number;
  subjectTeachers: number;
  /** Not copied: no section of that name in the new year, no longer active staff, a deactivated
   * subject, or already there. */
  skipped: number;
}

export const createSubjectSchema = z.object({
  classLevelId: z.uuid(),
  studyGroupId: z.uuid().nullable().default(null),
  code: codeSchema,
  nameBn: nameSchema,
  nameEn: nameSchema,
  /** An optional Arabic name (a kitab: ميزان الصرف). */
  nameAr: nameArSchema.optional(),
  isOptional: z.boolean().default(false),
  sortOrder: sortOrderSchema.default(0),
});
export const updateSubjectSchema = z.object({
  studyGroupId: z.uuid().nullable().optional(),
  code: codeSchema.optional(),
  nameBn: nameSchema.optional(),
  nameEn: nameSchema.optional(),
  nameAr: nameArSchema.optional(),
  isOptional: z.boolean().optional(),
  sortOrder: sortOrderSchema.optional(),
  isActive: z.boolean().optional(),
});
export const subjectsQuerySchema = z.object({ classLevelId: z.uuid() });

// ─────────────────────────── Labels ───────────────────────────

export const updateLabelsSchema = z.object({
  labels: z
    .array(
      z.object({
        key: z.enum(LABEL_KEYS),
        bn: z.string().trim().min(1).max(40),
        en: z.string().trim().min(1).max(40),
      }),
    )
    .min(1)
    .max(LABEL_KEYS.length)
    .refine((l) => new Set(l.map((x) => x.key)).size === l.length, 'Duplicate label')
    .superRefine((l, ctx) => {
      // A mark's short form fits a grid cell (build program item 2).
      l.forEach((x, i) => {
        for (const lang of ['bn', 'en'] as const) {
          const problem = labelKeyProblem(x.key, x[lang]);
          if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [i, lang] });
        }
      });
    }),
});
export type UpdateLabelsInput = z.input<typeof updateLabelsSchema>;

// ─────────────────────────── Responses ───────────────────────────

export interface SetupAcademicYear {
  id: string;
  name: string;
  startDate: IsoDate;
  endDate: IsoDate;
  isCurrent: boolean;
  sectionCount: number;
  enrolmentCount: number;
  /** Class routine versions of the year (build program item 9): any > 0 keeps it. */
  routineVersionCount: number;
}

export interface SetupClassLevel {
  id: string;
  code: string;
  nameBn: string;
  nameEn: string;
  /** Optional Arabic name (display only). */
  nameAr: string | null;
  sortOrder: number;
  isActive: boolean;
  /** Its sections are Hifz halaqas (the Hifz tracker, module HIFZ). */
  tracksHifz: boolean;
  /** Its department (বিভাগ), if any. */
  departmentId: string | null;
  /**
   * Anything > 0 means it cannot be deleted, only deactivated. `boardMarhalas`: the exam board
   * marhalas (build program item 7) that name it as their class; `admissionLeads`: the admission
   * CRM's leads (P2-3) asking about it.
   */
  usage: {
    sections: number;
    subjects: number;
    enrolments: number;
    boardMarhalas: number;
    admissionLeads: number;
  };
}

/** GET /setup/departments: every staff member reads them; OWNER/ADMIN change them. */
export interface SetupDepartment {
  id: string;
  code: string;
  nameBn: string;
  nameEn: string;
  /** Optional Arabic name (display only). */
  nameAr: string | null;
  sortOrder: number;
  isActive: boolean;
  /** Class levels in it: anything > 0 means it cannot be deleted, only deactivated. */
  usage: { classLevels: number };
}

export interface SetupStudyGroup {
  id: string;
  code: string;
  nameBn: string;
  nameEn: string;
  sortOrder: number;
  isActive: boolean;
  usage: { subjects: number; enrolments: number };
}

export interface SetupShift {
  id: string;
  nameBn: string;
  nameEn: string;
  /** "HH:MM", local wall-clock time. */
  startTime: string;
  endTime: string;
  sortOrder: number;
  isActive: boolean;
  /** routinePeriods: the class routine's bell periods of the shift, past versions' too. */
  usage: { sections: number; routinePeriods: number };
}

export interface SetupSection {
  id: string;
  academicYearId: string;
  classLevelId: string;
  shiftId: string | null;
  name: string;
  capacity: number | null;
  sortOrder: number;
  isActive: boolean;
  /**
   * routine: the class routine's cells of the section (every version); diary: its class diary
   * entries (withdrawn ones too); assessments: its class tests, homework… (flexible assessment).
   */
  usage: {
    enrolments: number;
    attendance: number;
    teachers: number;
    subjectTeachers: number;
    routine: number;
    diary: number;
    assessments: number;
  };
}

export interface SetupSubject {
  id: string;
  classLevelId: string;
  studyGroupId: string | null;
  code: string;
  nameBn: string;
  nameEn: string;
  /** Optional Arabic name (display only). */
  nameAr: string | null;
  isOptional: boolean;
  sortOrder: number;
  isActive: boolean;
  /**
   * subjectTeachers / choices: exams (who enters marks, students' elective choices); routine: the
   * class routine's cells (every version); diary: the class diary's entries (withdrawn ones too);
   * assessments: its class tests, homework… (flexible assessment); questions: its question bank's
   * chapters and questions (archived ones too; phase 2 item 2a).
   */
  usage: {
    attendance: number;
    subjectTeachers: number;
    choices: number;
    routine: number;
    diary: number;
    assessments: number;
    questions: number;
  };
}

export interface SetupLabel {
  key: LabelKey;
  bn: string;
  en: string;
  /** The institute type's template value (what "reset" goes back to). */
  defaultBn: string;
  defaultEn: string;
}

/** 409 IN_USE body: why something cannot be deleted. */
export interface InUseError {
  code: 'IN_USE';
  usage: Record<string, number>;
}
