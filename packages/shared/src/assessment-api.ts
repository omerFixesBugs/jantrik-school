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

// ── Teacher overrides (FA3b, docs/plans/fa3b-overrides-preview.md) ──

export type AssessmentOverrideStatus = 'PROPOSED' | 'APPROVED' | 'REJECTED';

/**
 * A teacher's copy keeps the scheme's terms and parts: the same keys in the same order, the same
 * kinds and absent rules (they decide what is entered). Only the numbers may differ.
 */
export function overrideFits(
  base: AssessmentSchemeContent,
  copy: AssessmentSchemeContent,
): boolean {
  return (
    base.terms.length === copy.terms.length &&
    base.terms.every((term, i) => {
      const other = copy.terms[i]!;
      return (
        other.key === term.key &&
        other.components.length === term.components.length &&
        term.components.every((c, j) => {
          const o = other.components[j]!;
          return o.key === c.key && o.kind === c.kind && o.absentRule === c.absentRule;
        })
      );
    })
  );
}

/**
 * The scheme with the copy's numbers (term weights; a part's weight, full marks, instances,
 * aggregation and best N); everything else is the scheme's. Only for a copy that fits.
 */
export function overrideContent(
  base: AssessmentSchemeContent,
  copy: AssessmentSchemeContent,
): AssessmentSchemeContent {
  return {
    terms: base.terms.map((term, i) => {
      const other = copy.terms[i]!;
      return {
        ...term,
        weight: other.weight,
        components: term.components.map((c, j) => {
          const o = other.components[j]!;
          return {
            ...c,
            weight: o.weight,
            fullMarks: o.fullMarks,
            instances: o.instances,
            aggregation: o.aggregation,
            bestN: o.bestN,
          };
        }),
      };
    }),
  };
}

interface PersonName {
  name: string;
  nameBn: string | null;
}

interface NamedSchemeRef {
  id: string;
  nameBn: string;
  nameEn: string;
  version: number;
  content: AssessmentSchemeContent;
}

/** One override, as the teacher and the office see it. */
export interface AssessmentOverrideView {
  id: string;
  academicYearId: string;
  classLevel: { id: string; code: string; nameBn: string | null; nameEn: string | null };
  section: { id: string; name: string };
  subject: { id: string; code: string; nameBn: string | null; nameEn: string | null };
  /** The scheme it copies, as it is now. */
  base: NamedSchemeRef;
  /** The copy (its own scheme). */
  schemeId: string;
  content: AssessmentSchemeContent;
  status: AssessmentOverrideStatus;
  /** Raised by each change; an edit, decision or withdrawal names the version it acts on. */
  version: number;
  note: string | null;
  decisionNote: string | null;
  proposedBy: PersonName | null;
  proposedAt: string;
  decidedBy: PersonName | null;
  decidedAt: string | null;
  /** False: the subject has another scheme now, or its terms or parts changed (blocks publish). */
  fits: boolean;
  /** A published result used it: it cannot be withdrawn until that result is unpublished. */
  inUse: boolean;
}

export interface AssessmentOverridesResponse {
  overrides: AssessmentOverrideView[];
}

/** GET /assessment/overrides/section: a section's subject, its scheme and any override. */
export interface AssessmentSectionSchemeView {
  /** The subject's scheme this year (its own, else the class's); null: none. */
  scheme: NamedSchemeRef | null;
  override: AssessmentOverrideView | null;
}

// ── The recalculation preview (FA3b-2) ──

/** A result in the preview: the student's whole result, or one subject's. */
export interface SchemePreviewResult {
  /** Every part entered (a student not complete stays blocked at publish, whatever changes). */
  complete: boolean;
  /** Hundredths. */
  obtainedH: number;
  fullMarks: number;
  passed: boolean;
  /** Null in MARKS mode or while incomplete. */
  letter: string | null;
  /** The student's GPA (hundredths); null for a subject, and outside GPA mode. */
  gpaH: number | null;
}

/** A student whose result changes: before → after, and the subjects that change. */
export interface SchemePreviewStudent {
  studentId: string;
  studentCode: string;
  nameBn: string | null;
  nameEn: string | null;
  sectionId: string;
  roll: number | null;
  before: SchemePreviewResult;
  after: SchemePreviewResult;
  subjects: { subjectId: string; before: SchemePreviewResult; after: SchemePreviewResult }[];
}

/**
 * What a change would do to one exam class's results, not yet published: nothing is stored or
 * locked. `before` is the publish check's live result; `after`, what publishing would store once
 * the change is applied.
 */
export interface SchemePreview {
  examClassId: string;
  students: SchemePreviewStudent[];
  /** Students whose result stays the same. */
  unchanged: number;
  /**
   * What would block a publish after the change and does not now (e.g. an override now out of
   * date, a new part with no class tests yet), and the warnings it brings (a part where nothing
   * counted, a subject whose scheme lacks this term), as the publish check names them.
   */
  blockers: SchemePreviewIssue[];
  warnings: SchemePreviewIssue[];
}

export interface SchemePreviewIssue {
  code: string;
  subjectId: string | null;
  sectionId: string | null;
  termKey: string | null;
  count: number;
}
