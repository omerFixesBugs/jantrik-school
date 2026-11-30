// The documents API's answers (sprint 1 P8, docs/documents.md). No zod here: the web imports
// these; the request schemas are in api-schema.ts.

import type { PersonRef } from '../attendance.js';
import type { UiLocale } from '../format.js';
import type {
  DocumentData,
  DocumentEnrolment,
  DocumentFacts,
  DocumentImageRef,
  DocumentInstitute,
  DocumentLabelKey,
  DocumentStudent,
} from './data.js';
import type { Layout, Sheet } from './layout.js';
import type { IdCardElsewhere, IdCardPrintStudent, IdCardVersionLayouts } from './register-api.js';
import type { DocumentKind, DocumentOrientation, DocumentPage } from './pages.js';

/** The most students one print holds (decision P8-J); a bigger section prints in parts. */
export const PRINT_MAX_STUDENTS = 100;
/** Photos per POST /documents/photos (decision P8-J). */
export const PHOTOS_PER_REQUEST = 20;
/** POST /documents/photos per person a minute (review round 1 of #41, P8-x12): 100 cards are 5. */
export const PHOTO_REQUEST_LIMIT = { limit: 30, windowSec: 60 } as const;
/** Artwork per template (decision P8-C; uploads arrive with P8b). */
export const ASSETS_PER_TEMPLATE = 8;

/**
 * How often one person may create and save templates (review round 1 of #41, decision P8-x12):
 * per person, in a fixed window, over the API's own request limit. More is 429 with Retry-After.
 */
export const TEMPLATE_WRITE_LIMITS = {
  create: { limit: 30, windowSec: 600 },
  save: { limit: 120, windowSec: 600 },
} as const;

/** The version list's page size by default (at most 100 a page). */
export const VERSIONS_PAGE_SIZE = 50;

/** GET /documents/presets: a ready layout the institute may copy. */
export interface DocumentPresetItem {
  key: string;
  kind: DocumentKind;
  nameBn: string;
  nameEn: string;
  locale: UiLocale;
  page: DocumentPage;
  orientation: DocumentOrientation;
  sheet: Sheet | null;
  /** For the scaled preview on its card. */
  front: Layout;
  back: Layout | null;
  isDefault: boolean;
}

/** GET /documents/templates: one of the institute's templates. */
export interface DocumentTemplateItem {
  id: string;
  kind: DocumentKind;
  name: string;
  locale: UiLocale;
  page: DocumentPage;
  orientation: DocumentOrientation;
  isDefault: boolean;
  version: number;
  archived: boolean;
  sourcePresetKey: string | null;
  updatedAt: string;
}

/** GET /documents/templates/:id: the template with its layout and its artwork's ids. */
export interface DocumentTemplateDetail extends DocumentTemplateItem {
  sheet: Sheet | null;
  front: Layout;
  back: Layout | null;
  schemaVersion: number;
  assets: { id: string }[];
}

/** GET /documents/templates/:id/versions: who saved which version, when. */
export interface DocumentTemplateVersionItem {
  version: number;
  createdAt: string;
  /** The staff member who saved it; null once their account is gone. */
  createdBy: PersonRef | null;
}

/** GET /documents/templates/:id/versions?page&pageSize: newest first. */
export interface DocumentTemplateVersionPage {
  items: DocumentTemplateVersionItem[];
  page: number;
  pageSize: number;
  /** Every version of the template (on every page). */
  total: number;
}

/** GET /documents/templates/:id/versions/:v: one version's layout (P9's reprints). */
export interface DocumentTemplateVersionDetail {
  version: number;
  locale: UiLocale;
  page: DocumentPage;
  orientation: DocumentOrientation;
  sheet: Sheet | null;
  front: Layout;
  back: Layout | null;
  schemaVersion: number;
  createdAt: string;
}

/** What every student of one print shares: the institute, its labels, today, its images. */
export interface DocumentCommon {
  institute: DocumentInstitute;
  labels: Record<DocumentLabelKey, { bn: string; en: string }>;
  document: DocumentFacts;
  images: Pick<DocumentData['images'], 'logo' | 'signature' | 'seal'>;
}

/** One student of a print: only the fields the template's kind may show (P8-M). */
export interface DocumentPerson {
  student: DocumentStudent;
  enrolment: DocumentEnrolment | null;
  guardian: { phone: string | null } | null;
  photo: DocumentImageRef | null;
}

/** One student's DocumentData from the print's common part. */
export function documentDataFor(common: DocumentCommon, person: DocumentPerson): DocumentData {
  return {
    institute: common.institute,
    labels: common.labels,
    document: common.document,
    student: person.student,
    enrolment: person.enrolment,
    guardian: person.guardian,
    images: { ...common.images, photo: person.photo },
  };
}

/** The template a print uses, at its current version. */
export interface PrintTemplate {
  id: string;
  version: number;
  kind: DocumentKind;
  name: string;
  locale: UiLocale;
  page: DocumentPage;
  orientation: DocumentOrientation;
  sheet: Sheet | null;
  front: Layout;
  back: Layout | null;
}

/**
 * The layout an exam paper prints with (sprint 1 P9b): the institute's default template of the
 * kind at its current version, or a ready preset (an admit card without a template of its own).
 */
export interface DocumentLayout extends Omit<PrintTemplate, 'id' | 'version'> {
  /** The institute's template; null when the preset prints. */
  templateId: string | null;
  version: number | null;
  /** The preset printed (`admit-card-bn`); null for the institute's own template. */
  presetKey: string | null;
}

/** A layout as the renderer takes it (a preset's id is `preset:<key>`, its version 0). */
export function layoutTemplate(layout: DocumentLayout): PrintTemplate {
  const { templateId, version, presetKey, ...rest } = layout;
  return { ...rest, id: templateId ?? `preset:${presetKey ?? ''}`, version: version ?? 0 };
}

/**
 * POST /documents/id-cards/print-data: up to 100 students in roll order. A student with a live card
 * (P9a) carries it: its snapshot, serial and QR address; it prints with the layout of the version
 * it was issued with (`versions` holds the older ones). Live cards issued with another design are
 * left out (`elsewhere`).
 */
export interface IdCardPrintData {
  template: PrintTemplate;
  common: DocumentCommon;
  students: IdCardPrintStudent[];
  versions: IdCardVersionLayouts;
  elsewhere: IdCardElsewhere[];
  /** A section's whole size, its part (from 1) and how many parts it has (100 each). */
  total: number;
  part: number;
  parts: number;
}
