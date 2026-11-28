// The fields a document may print (sprint 1 P8, docs/documents.md): one registry of keys, the
// kinds each may appear on, and its format. The format decides the digits, never the template:
// identifiers (codes, rolls, phones, EIIN, blood group) are always ASCII, dates and years follow
// the template's language. A field without a value prints nothing.

import { formatDate, formatIdentifier, formatYear, type UiLocale } from '../format.js';
import { formatBdPhone } from '../phone.js';
import { BLOOD_GROUP_LABEL, type Gender, type Religion } from '../students-values.js';
import type { DocumentData, DocumentLabelKey } from './data.js';
import type { TextSegment } from './layout.js';
import { REGISTERED_KINDS, type DocumentKind } from './pages.js';

/**
 * How a value prints: `text` as stored; `identifier` and `phone` in ASCII digits; `year` and
 * `date` in the template's digits; `label` the institute's own word (tenant_labels); `enum` the
 * value's name in the template's language.
 */
export type FieldFormat = 'text' | 'identifier' | 'phone' | 'year' | 'date' | 'label' | 'enum';

/** Where a field is grouped in the designer's picker. */
export type FieldGroup = 'institute' | 'label' | 'student' | 'enrolment' | 'guardian' | 'document';

export interface FieldDef {
  group: FieldGroup;
  /** The kinds it may appear on; `all`: every kind. */
  kinds: 'all' | readonly DocumentKind[];
  format: FieldFormat;
  read(data: DocumentData, locale: UiLocale): string | number | null;
}

/** Personal details beyond the name and class (decision P8-M): cards and leaving papers. */
const PERSONAL: readonly DocumentKind[] = ['ID_CARD', 'TC', 'TESTIMONIAL'];
/** The leaving papers only: never on an ID card (P8-M). */
const LEAVING: readonly DocumentKind[] = ['TC', 'TESTIMONIAL'];

const GENDER_NAMES: Record<UiLocale, Record<Gender, string>> = {
  bn: { MALE: 'ছেলে', FEMALE: 'মেয়ে', OTHER: 'অন্যান্য' },
  en: { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' },
};
const RELIGION_NAMES: Record<UiLocale, Record<Religion, string>> = {
  bn: {
    ISLAM: 'ইসলাম',
    HINDUISM: 'হিন্দু',
    CHRISTIANITY: 'খ্রিস্টান',
    BUDDHISM: 'বৌদ্ধ',
    OTHER: 'অন্যান্য',
  },
  en: {
    ISLAM: 'Islam',
    HINDUISM: 'Hinduism',
    CHRISTIANITY: 'Christianity',
    BUDDHISM: 'Buddhism',
    OTHER: 'Other',
  },
};

const label =
  (key: DocumentLabelKey) =>
  (d: DocumentData, locale: UiLocale): string | null =>
    d.labels[key]?.[locale] ?? null;

/** Every field a layout may name. Keys `tc.*`, `board.*`, `exam.*` and `seat.*` are P9's. */
const FIELD_DEFS = {
  'institute.name_bn': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.nameBn,
  },
  'institute.name_en': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.nameEn,
  },
  'institute.short_name': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.shortName,
  },
  'institute.address_bn': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.addressBn,
  },
  'institute.address_en': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.addressEn,
  },
  'institute.email': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.email,
  },
  'institute.website': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.website,
  },
  'institute.head_title_bn': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.headTitleBn,
  },
  'institute.head_title_en': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.headTitleEn,
  },
  'institute.head_name_bn': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.headNameBn,
  },
  'institute.head_name_en': {
    group: 'institute',
    kinds: 'all',
    format: 'text',
    read: (d) => d.institute.headNameEn,
  },
  'institute.phone': {
    group: 'institute',
    kinds: 'all',
    format: 'phone',
    read: (d) => d.institute.phone,
  },
  'institute.eiin': {
    group: 'institute',
    kinds: 'all',
    format: 'identifier',
    read: (d) => d.institute.eiin,
  },
  'institute.established_year': {
    group: 'institute',
    kinds: 'all',
    format: 'year',
    read: (d) => d.institute.establishedYear,
  },

  'label.class_level': {
    group: 'label',
    kinds: 'all',
    format: 'label',
    read: label('class_level'),
  },
  'label.section': { group: 'label', kinds: 'all', format: 'label', read: label('section') },
  'label.roll': { group: 'label', kinds: 'all', format: 'label', read: label('roll') },
  'label.student': { group: 'label', kinds: 'all', format: 'label', read: label('student') },
  'label.study_group': {
    group: 'label',
    kinds: 'all',
    format: 'label',
    read: label('study_group'),
  },
  'label.academic_year': {
    group: 'label',
    kinds: 'all',
    format: 'label',
    read: label('academic_year'),
  },
  'label.shift': { group: 'label', kinds: 'all', format: 'label', read: label('shift') },

  'student.name_bn': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.nameBn,
  },
  'student.name_en': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.nameEn,
  },
  'student.father_name_bn': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.fatherNameBn,
  },
  'student.father_name_en': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.fatherNameEn,
  },
  'student.mother_name_bn': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.motherNameBn,
  },
  'student.mother_name_en': {
    group: 'student',
    kinds: 'all',
    format: 'text',
    read: (d) => d.student.motherNameEn,
  },
  'student.code': {
    group: 'student',
    kinds: 'all',
    format: 'identifier',
    read: (d) => d.student.code,
  },
  'student.date_of_birth': {
    group: 'student',
    kinds: PERSONAL,
    format: 'date',
    read: (d) => d.student.dateOfBirth,
  },
  'student.blood_group': {
    group: 'student',
    kinds: PERSONAL,
    format: 'identifier',
    read: (d) => (d.student.bloodGroup ? BLOOD_GROUP_LABEL[d.student.bloodGroup] : null),
  },
  'student.gender': {
    group: 'student',
    kinds: LEAVING,
    format: 'enum',
    read: (d, locale) => (d.student.gender ? GENDER_NAMES[locale][d.student.gender] : null),
  },
  'student.religion': {
    group: 'student',
    kinds: LEAVING,
    format: 'enum',
    read: (d, locale) => (d.student.religion ? RELIGION_NAMES[locale][d.student.religion] : null),
  },
  'student.birth_registration_no': {
    group: 'student',
    kinds: LEAVING,
    format: 'identifier',
    read: (d) => d.student.birthRegistrationNo,
  },
  'student.present_address': {
    group: 'student',
    kinds: LEAVING,
    format: 'text',
    read: (d) => d.student.presentAddress,
  },
  'student.permanent_address': {
    group: 'student',
    kinds: LEAVING,
    format: 'text',
    read: (d) => d.student.permanentAddress,
  },
  'student.child_relation_en': {
    group: 'student',
    kinds: LEAVING,
    format: 'text',
    read: (d) =>
      d.student.gender === 'MALE' ? 'son' : d.student.gender === 'FEMALE' ? 'daughter' : 'child',
  },
  'student.pronoun_en': {
    group: 'student',
    kinds: LEAVING,
    format: 'text',
    read: (d) =>
      d.student.gender === 'MALE' ? 'he' : d.student.gender === 'FEMALE' ? 'she' : 'they',
  },

  'enrolment.year': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.year ?? null,
  },
  'enrolment.class_bn': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.classBn ?? null,
  },
  'enrolment.class_en': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.classEn ?? null,
  },
  'enrolment.section': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.section ?? null,
  },
  'enrolment.group_bn': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.groupBn ?? null,
  },
  'enrolment.group_en': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d) => d.enrolment?.groupEn ?? null,
  },
  'enrolment.shift': {
    group: 'enrolment',
    kinds: 'all',
    format: 'text',
    read: (d, locale) => (locale === 'bn' ? d.enrolment?.shiftBn : d.enrolment?.shiftEn) ?? null,
  },
  'enrolment.roll': {
    group: 'enrolment',
    kinds: 'all',
    format: 'identifier',
    read: (d) => d.enrolment?.roll ?? null,
  },

  'guardian.phone': {
    group: 'guardian',
    kinds: ['ID_CARD'],
    format: 'phone',
    read: (d) => d.guardian?.phone ?? null,
  },

  'document.issue_date': {
    group: 'document',
    kinds: 'all',
    format: 'date',
    read: (d) => d.document.issueDate,
  },
  'document.valid_until': {
    group: 'document',
    kinds: ['ID_CARD'],
    format: 'date',
    read: (d) => d.document.validUntil,
  },
  'document.serial': {
    group: 'document',
    kinds: REGISTERED_KINDS,
    format: 'identifier',
    read: (d) => d.document.serial,
  },
  'document.verify_code': {
    group: 'document',
    kinds: REGISTERED_KINDS,
    format: 'identifier',
    read: (d) => d.document.verifyCode,
  },
  'document.duplicate_mark': {
    group: 'document',
    kinds: ['TC', 'TESTIMONIAL', 'MARKSHEET'],
    format: 'text',
    read: (d) => d.document.duplicateMark,
  },
} as const satisfies Record<string, FieldDef>;

export type DocumentFieldKey = keyof typeof FIELD_DEFS;

/**
 * The registry, as a Map so a lookup by any string (`__proto__`, `constructor`) finds only real
 * keys.
 */
export const DOCUMENT_FIELDS: ReadonlyMap<string, FieldDef> = new Map(
  Object.entries(FIELD_DEFS) as [string, FieldDef][],
);

/** Prefixes P9 defines (TC, board, exam and seat details): refused until then. */
export const RESERVED_FIELD_PREFIXES = ['tc.', 'board.', 'exam.', 'seat.'] as const;

/** Whether `key` is a field `kind` may print. */
export function fieldAllowed(kind: DocumentKind, key: string): boolean {
  const def = DOCUMENT_FIELDS.get(key);
  return !!def && (def.kinds === 'all' || def.kinds.includes(kind));
}

/** The fields of a kind, in registry order (the designer's picker). */
export function fieldsForKind(kind: DocumentKind): DocumentFieldKey[] {
  return [...DOCUMENT_FIELDS.keys()].filter((k) => fieldAllowed(kind, k)) as DocumentFieldKey[];
}

/**
 * One field's value as it prints, or '' when it has none, or when `kind` is given and may not
 * print the field (whatever the data holds).
 */
export function fieldText(
  key: string,
  data: DocumentData,
  locale: UiLocale,
  kind?: DocumentKind,
): string {
  const def = DOCUMENT_FIELDS.get(key);
  if (!def || (kind && !fieldAllowed(kind, key))) return '';
  const raw = def.read(data, locale);
  if (raw === null || raw === undefined || raw === '') return '';
  switch (def.format) {
    case 'identifier':
      return formatIdentifier(raw);
    case 'phone':
      return formatIdentifier(formatBdPhone(String(raw)));
    case 'year':
      return typeof raw === 'number' ? formatYear(raw, locale) : formatIdentifier(raw);
    case 'date':
      return formatDate(String(raw), locale, 'long');
    default:
      return String(raw);
  }
}

/**
 * A text element's content as it prints: static runs as they are (never markup), each field's
 * value in its format, and nothing for a field the template's kind may not print (the API leaves
 * those out of the data too; review round 1 of #41). Used by the print page and the designer's
 * preview alike.
 */
export function resolveText(
  content: readonly TextSegment[],
  data: DocumentData,
  locale: UiLocale,
  kind: DocumentKind,
): string {
  return content.map((c) => ('s' in c ? c.s : fieldText(c.f, data, locale, kind))).join('');
}
