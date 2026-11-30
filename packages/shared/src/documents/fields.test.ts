import { describe, expect, it } from 'vitest';
import {
  DOCUMENT_FIELDS,
  fieldAllowed,
  fieldText,
  fieldsForKind,
  resolveText,
  type DocumentData,
} from '../index.js';

// Sprint 1 P8: the format decides the digits, never the template (CLAUDE.md → Digits).

const data = (over: Partial<DocumentData> = {}): DocumentData => ({
  institute: {
    nameBn: 'শাপলা উচ্চ বিদ্যালয়',
    nameEn: 'Shapla High School',
    shortName: null,
    addressBn: null,
    addressEn: null,
    phone: '+8801711223344',
    email: null,
    website: null,
    eiin: '123456',
    headTitleBn: 'প্রধান শিক্ষক',
    headTitleEn: 'Headmaster',
    headNameBn: null,
    headNameEn: null,
    establishedYear: 1965,
  },
  labels: {
    class_level: { bn: 'শ্রেণি', en: 'Class' },
    section: { bn: 'শাখা', en: 'Section' },
    roll: { bn: 'রোল', en: 'Roll' },
    student: { bn: 'শিক্ষার্থী', en: 'Student' },
    study_group: { bn: 'বিভাগ', en: 'Group' },
    academic_year: { bn: 'শিক্ষাবর্ষ', en: 'Academic year' },
    shift: { bn: 'শিফট', en: 'Shift' },
  },
  student: {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'SS-2026-0007',
    nameBn: 'রাফি আহমেদ',
    nameEn: 'Rafi Ahmed',
    fatherNameBn: null,
    fatherNameEn: null,
    motherNameBn: null,
    motherNameEn: null,
    dateOfBirth: '2014-03-09',
    bloodGroup: 'B_POSITIVE',
    gender: 'MALE',
    religion: 'ISLAM',
    birthRegistrationNo: '20141234567890123',
    presentAddress: null,
    permanentAddress: null,
  },
  enrolment: {
    year: '2026',
    classBn: 'ষষ্ঠ শ্রেণি',
    classEn: 'Class 6',
    section: 'A',
    groupBn: null,
    groupEn: null,
    shiftBn: 'প্রভাতী',
    shiftEn: 'Morning',
    roll: 7,
  },
  guardian: { phone: '+8801812345678' },
  document: {
    issueDate: '2026-11-28',
    validUntil: '2026-12-31',
    serial: null,
    verifyCode: null,
    duplicateMark: null,
  },
  images: { photo: null, logo: null, signature: null, seal: null },
  ...over,
});

describe('document fields', () => {
  it('prints identifiers in ASCII and dates in Bangla digits in bn', () => {
    expect(fieldText('enrolment.roll', data(), 'bn')).toBe('7');
    expect(fieldText('student.code', data(), 'bn')).toBe('SS-2026-0007');
    expect(fieldText('institute.eiin', data(), 'bn')).toBe('123456');
    expect(fieldText('student.blood_group', data(), 'bn')).toBe('B+');
    expect(fieldText('guardian.phone', data(), 'bn')).toBe('01812-345678');
    expect(fieldText('document.issue_date', data(), 'bn')).toBe('২৮ নভেম্বর, ২০২৬');
    expect(fieldText('document.issue_date', data(), 'en')).toBe('28 November 2026');
    expect(fieldText('institute.established_year', data(), 'bn')).toBe('১৯৬৫');
    expect(fieldText('institute.established_year', data(), 'en')).toBe('1965');
  });

  it('keeps an identifier typed with Bangla digits in ASCII', () => {
    const d = data();
    d.student.code = 'SS-২০২৬-০০০৭';
    expect(fieldText('student.code', d, 'bn')).toBe('SS-2026-0007');
  });

  it('reads labels and enum names in the template language', () => {
    expect(fieldText('label.roll', data(), 'bn')).toBe('রোল');
    const coaching = data();
    coaching.labels.roll = { bn: 'আইডি', en: 'ID' };
    coaching.labels.class_level = { bn: 'কোর্স', en: 'Course' };
    expect(fieldText('label.roll', coaching, 'en')).toBe('ID');
    expect(fieldText('label.class_level', coaching, 'bn')).toBe('কোর্স');
    expect(fieldText('student.religion', data(), 'bn')).toBe('ইসলাম');
    expect(fieldText('student.gender', data(), 'en')).toBe('Male');
  });

  it.each([
    ['MALE', 'son', 'he'],
    ['FEMALE', 'daughter', 'she'],
    ['OTHER', 'child', 'they'],
    [null, 'child', 'they'],
  ] as const)('relation and pronoun from gender %s', (gender, relation, pronoun) => {
    const d = data();
    d.student.gender = gender;
    expect(fieldText('student.child_relation_en', d, 'en')).toBe(relation);
    expect(fieldText('student.pronoun_en', d, 'en')).toBe(pronoun);
  });

  it('prints nothing for a missing value, never "null"', () => {
    expect(fieldText('student.father_name_bn', data(), 'bn')).toBe('');
    expect(fieldText('enrolment.roll', data({ enrolment: null }), 'bn')).toBe('');
    expect(fieldText('guardian.phone', data({ guardian: null }), 'bn')).toBe('');
    expect(fieldText('document.serial', data(), 'bn')).toBe('');
    expect(fieldText('nothing.here', data(), 'bn')).toBe('');
    expect(fieldText('__proto__', data(), 'bn')).toBe('');
  });

  it('resolves mixed text: static runs as they are, fields in their format', () => {
    const content = [
      { f: 'label.roll' },
      { s: ': ' },
      { f: 'enrolment.roll' },
      { s: ' <b>' },
      { f: 'student.father_name_bn' },
    ] as const;
    expect(resolveText(content, data(), 'bn', 'ID_CARD')).toBe('রোল: 7 <b>');
  });

  // Review round 1 of #41: the renderer checks the kind too, not only the API's data.
  it('prints nothing for a field the kind may not show, even when the data holds it', () => {
    const d = data();
    const brn = [{ f: 'student.birth_registration_no' }] as const;
    expect(resolveText(brn, d, 'bn', 'ID_CARD')).toBe('');
    expect(resolveText(brn, d, 'bn', 'TC')).toBe('20141234567890123');
    expect(resolveText([{ f: 'guardian.phone' }], d, 'bn', 'TC')).toBe('');
    expect(fieldText('student.religion', d, 'bn', 'ID_CARD')).toBe('');
    expect(fieldText('student.religion', d, 'bn', 'TESTIMONIAL')).toBe('ইসলাম');
  });

  it('allows each field only on its kinds', () => {
    expect(fieldAllowed('ID_CARD', 'guardian.phone')).toBe(true);
    expect(fieldAllowed('TC', 'guardian.phone')).toBe(false);
    expect(fieldAllowed('ID_CARD', 'student.birth_registration_no')).toBe(false);
    expect(fieldAllowed('ID_CARD', 'student.present_address')).toBe(false);
    expect(fieldAllowed('TESTIMONIAL', 'student.present_address')).toBe(true);
    expect(fieldAllowed('ADMIT_CARD', 'document.serial')).toBe(false);
    expect(fieldAllowed('MARKSHEET', 'document.serial')).toBe(true);
    expect(fieldAllowed('ID_CARD', 'toString')).toBe(false);
    expect(fieldsForKind('ID_CARD')).toContain('document.valid_until');
    expect(fieldsForKind('TC')).not.toContain('document.valid_until');
  });

  it('exam fields on admit cards and marksheets, seat fields on admit cards only (sprint 1 P9b)', () => {
    const exam = [...DOCUMENT_FIELDS.keys()].filter((k) => k.startsWith('exam.'));
    const seat = [...DOCUMENT_FIELDS.keys()].filter((k) => k.startsWith('seat.'));
    expect(exam.sort()).toEqual(['exam.ends_on', 'exam.name_bn', 'exam.name_en', 'exam.starts_on']);
    expect(seat.sort()).toEqual(['seat.number', 'seat.place', 'seat.room']);
    for (const k of exam) {
      expect(fieldAllowed('ADMIT_CARD', k)).toBe(true);
      expect(fieldAllowed('MARKSHEET', k)).toBe(true);
      for (const other of ['ID_CARD', 'TC', 'TESTIMONIAL'] as const) {
        expect(fieldAllowed(other, k)).toBe(false);
      }
    }
    for (const k of seat) {
      expect(fieldAllowed('ADMIT_CARD', k)).toBe(true);
      for (const other of ['ID_CARD', 'TC', 'TESTIMONIAL', 'MARKSHEET'] as const) {
        expect(fieldAllowed(other, k)).toBe(false);
      }
    }
  });

  it('TC fields only on a TC, board fields only on a testimonial (sprint 1 P9b)', () => {
    expect(fieldAllowed('TC', 'tc.left_on')).toBe(true);
    expect(fieldAllowed('TESTIMONIAL', 'tc.left_on')).toBe(false);
    expect(fieldAllowed('ID_CARD', 'tc.dues_note')).toBe(false);
    expect(fieldAllowed('TESTIMONIAL', 'board.gpa')).toBe(true);
    expect(fieldAllowed('TC', 'board.gpa')).toBe(false);
    expect(fieldAllowed('MARKSHEET', 'board.roll')).toBe(false);
  });
});
