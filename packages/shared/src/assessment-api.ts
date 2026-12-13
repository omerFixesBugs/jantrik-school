// No zod here: the web imports these; the request schemas are in assessment-schema.ts.
import {
  ASSESSMENT_PRESETS,
  type AssessmentComponentSpec,
  type AssessmentPreset,
  type AssessmentSchemeSpec,
} from './assessment.js';
import type { IsoDate } from './dates.js';

/**
 * A scheme's stored content (assessment_schemes.spec): the calculation's spec with each term's
 * and component's names. Keys are lowercase letters, digits and hyphens, unique in the scheme.
 */
export interface AssessmentSchemeContent {
  terms: {
    key: string;
    nameBn: string;
    nameEn: string;
    weight: number;
    components: (AssessmentComponentSpec & { nameBn: string; nameEn: string })[];
  }[];
}

export const ASSESSMENT_KEY_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const ASSESSMENT_NAME_MAX = 80;

/** The calculation's spec of stored content (the names left out). */
export function assessmentSpecOf(content: AssessmentSchemeContent): AssessmentSchemeSpec {
  return {
    terms: content.terms.map((t) => ({
      key: t.key,
      weight: t.weight,
      components: t.components.map(({ nameBn: _bn, nameEn: _en, ...c }) => c),
    })),
  };
}

/** A preset as stored content, for a new scheme copied from it. */
export function presetContent(preset: AssessmentPreset): AssessmentSchemeContent {
  return {
    terms: preset.terms.map((t) => ({
      key: t.key,
      nameBn: t.name.bn,
      nameEn: t.name.en,
      weight: t.weight,
      components: t.components.map(({ name, ...c }) => ({
        ...c,
        nameBn: name.bn,
        nameEn: name.en,
      })),
    })),
  };
}

export function findAssessmentPreset(key: string): AssessmentPreset | undefined {
  return ASSESSMENT_PRESETS.find((p) => p.key === key);
}

/** GET /assessment/schemes, and each scheme the writes return. */
export interface AssessmentSchemeView {
  id: string;
  nameBn: string;
  nameEn: string;
  presetKey: string | null;
  content: AssessmentSchemeContent;
  /** Raised by each edit; a PATCH names the version it edits. */
  version: number;
  retired: boolean;
  /** Assignments using it, every year. */
  assignmentCount: number;
  updatedAt: string;
}

export interface AssessmentSchemesResponse {
  schemes: AssessmentSchemeView[];
}

/** One class level's (or one of its subjects') scheme in a year. */
export interface AssessmentAssignmentView {
  id: string;
  classLevelId: string;
  /** Null: the class's default. */
  subjectId: string | null;
  schemeId: string;
}

/** GET /assessment/assignments?academicYearId= */
export interface AssessmentAssignmentsResponse {
  academicYearId: string;
  assignments: AssessmentAssignmentView[];
}

// ── Entering the small assessments (FA2) ──

/** One assessment (a column of the grid). */
export interface AssessmentInstanceView {
  id: string;
  /** The scheme it was made under (an earlier scheme's stay listed, apart). */
  schemeId: string;
  termKey: string;
  componentKey: string;
  title: string;
  heldOn: IsoDate;
  fullMarks: number;
  /** For saving its marks (baseVersion) and editing it. */
  version: number;
  /** Last saved (its marks or itself), ISO time. */
  updatedAt: string;
  /** Who last changed its marks or itself (a phone recognises its own lost save by it). */
  updatedById: string | null;
}

/** A student's mark in one assessment (hundredths), absent, or a make-up after an absence. */
export interface AssessmentMarkView {
  assessmentId: string;
  studentId: string;
  scoreH: number | null;
  absent: boolean;
  madeUpH: number | null;
}

export interface AssessmentGridStudent {
  studentId: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  roll: number | null;
  /** Left during the year: kept with their marks; null while still here. */
  leftOn: IsoDate | null;
}

/** GET /assessment/grid?sectionId=&subjectId=: one section's subject, as its teacher enters it. */
export interface AssessmentGridView {
  academicYearId: string;
  section: {
    id: string;
    name: string;
    classLevel: { id: string; code: string; nameBn: string; nameEn: string };
  };
  subject: { id: string; code: string; nameBn: string; nameEn: string };
  /** The scheme in use: the subject's own this year, else the class's; null: none (today's). */
  scheme: {
    id: string;
    nameBn: string;
    nameEn: string;
    version: number;
    content: AssessmentSchemeContent;
  } | null;
  /** By date, then title. */
  assessments: AssessmentInstanceView[];
  /**
   * The section's students who take the subject (its group and elective choices), by roll; those
   * who left during the year too (`leftOn`).
   */
  students: AssessmentGridStudent[];
  /** Entered marks only (a blank cell has no entry or neither score nor absent). */
  marks: AssessmentMarkView[];
  /** OWNER or ADMIN, or a teacher of this subject in this section. */
  canEdit: boolean;
}

/**
 * GET /assessment/mine: the section's subjects the caller enters small assessments for this year
 * (a teacher: their own; OWNER and ADMIN: every one), only where a scheme is in use.
 */
export interface AssessmentMineItem {
  section: AssessmentGridView['section'];
  subject: AssessmentGridView['subject'];
  /** Columns made so far. */
  columns: number;
}

/** PUT /assessment/instances/:id/marks */
export interface SaveAssessmentMarksResult {
  assessment: AssessmentInstanceView;
  marks: AssessmentMarkView[];
  /** The same submission again: answered with the saved state, nothing written. */
  replayed: boolean;
}
