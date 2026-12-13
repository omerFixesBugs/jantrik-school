// No zod here: the web imports these; the request schemas are in assessment-schema.ts.
import {
  ASSESSMENT_PRESETS,
  type AssessmentComponentSpec,
  type AssessmentPreset,
  type AssessmentSchemeSpec,
} from './assessment.js';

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
