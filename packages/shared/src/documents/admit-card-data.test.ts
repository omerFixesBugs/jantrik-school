import { describe, expect, it } from 'vitest';
import type { AdmitCards } from '../exams-api.js';
import { admitCardData, admitRoutineRows, ROUTINE_HEADINGS } from './admit-card-data.js';
import type { DocumentCommon } from './api.js';
import { fieldText, resolveText } from './fields.js';

// Sprint 1 P9b, Task 13: an admit card entry of GET /exams/:id/admit-cards becomes the values its
// template prints (DocumentData), so the designer's admit card layout prints the exam, the seat
// and the routine. Admit cards are never registered (P9-F): no serial, no code.

const common: DocumentCommon = {
  institute: {
    nameBn: 'শাপলা উচ্চ বিদ্যালয়',
    nameEn: 'Shapla High School',
    shortName: null,
    addressBn: 'ঢাকা',
    addressEn: 'Dhaka',
    phone: '01711000000',
    email: null,
    website: null,
    eiin: '123456',
    headTitleBn: 'প্রধান শিক্ষক',
    headTitleEn: 'Headmaster',
    headNameBn: null,
    headNameEn: null,
    establishedYear: 1990,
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
  document: {
    issueDate: '2026-10-21',
    validUntil: '2026-12-31',
    serial: null,
    verifyCode: null,
    duplicateMark: null,
  },
  images: {
    logo: { fileId: 'logo-1', sha256: 'a'.repeat(64) },
    signature: { fileId: 'sign-1', sha256: 'b'.repeat(64) },
    seal: null,
  },
};

const card: AdmitCards['cards'][number] = {
  candidateId: 'cand-1',
  student: {
    id: 'stu-1',
    studentCode: 'SHS-2026-0102',
    nameBn: 'আরিফ হোসেন',
    nameEn: 'Arif Hossain',
    photoId: 'photo-1',
  },
  photo: { fileId: 'photo-1', sha256: 'c'.repeat(64) },
  classLevel: { id: 'cl-6', code: 'CLASS_6', nameBn: 'ষষ্ঠ শ্রেণি', nameEn: 'Class 6' },
  section: { id: 'sec-1', name: 'ক' },
  studyGroup: null,
  roll: 12,
  seat: { roomName: 'কক্ষ ১০১', seatNo: 7 },
  routine: [
    {
      subject: { id: 'sub-1', code: 'BAN', nameBn: 'বাংলা', nameEn: 'Bangla' },
      examDate: '2026-11-02',
      startTime: '10:00',
    },
    {
      subject: { id: 'sub-2', code: 'MATH', nameBn: 'গণিত', nameEn: 'Mathematics' },
      examDate: null,
      startTime: null,
    },
  ],
};

const exam: AdmitCards['exam'] = {
  id: 'exam-1',
  nameBn: 'বার্ষিক পরীক্ষা ২০২৬',
  nameEn: 'Annual exam 2026',
  startsOn: '2026-11-02',
  endsOn: '2026-11-12',
  academicYear: '2026',
};

describe('admitCardData', () => {
  const data = admitCardData({ exam, common }, card);

  it('takes the institute, labels, today and images from the print, the photo from the card', () => {
    expect(data.institute).toBe(common.institute);
    expect(data.labels).toBe(common.labels);
    expect(data.document).toEqual(common.document);
    expect(data.images).toEqual({ ...common.images, photo: card.photo });
  });

  it('the student and the class they sit the exam in (the roster’s, not today’s enrolment)', () => {
    expect(data.student).toMatchObject({
      id: 'stu-1',
      code: 'SHS-2026-0102',
      nameBn: 'আরিফ হোসেন',
      nameEn: 'Arif Hossain',
      // No guardian or personal details on an admit card.
      fatherNameBn: null,
      dateOfBirth: null,
      birthRegistrationNo: null,
      presentAddress: null,
    });
    expect(data.enrolment).toEqual({
      year: '2026',
      classBn: 'ষষ্ঠ শ্রেণি',
      classEn: 'Class 6',
      section: 'ক',
      groupBn: null,
      groupEn: null,
      shiftBn: null,
      shiftEn: null,
      roll: 12,
    });
    expect(data.guardian).toBeNull();
  });

  it('the exam, the seat and the routine', () => {
    expect(data.exam).toEqual({
      nameBn: 'বার্ষিক পরীক্ষা ২০২৬',
      nameEn: 'Annual exam 2026',
      startsOn: '2026-11-02',
      endsOn: '2026-11-12',
    });
    expect(data.seat).toEqual({ room: 'কক্ষ ১০১', number: 7 });
    expect(data.routine).toEqual([
      { subjectBn: 'বাংলা', subjectEn: 'Bangla', date: '2026-11-02', time: '10:00' },
      { subjectBn: 'গণিত', subjectEn: 'Mathematics', date: null, time: null },
    ]);
  });

  it('is never registered: no serial and no code', () => {
    expect(data.document.serial).toBeNull();
    expect(data.document.verifyCode).toBeNull();
    expect(fieldText('document.serial', data, 'bn', 'ADMIT_CARD')).toBe('');
  });

  it('student.name: the name in the template’s language, else the other one (as the old card)', () => {
    expect(fieldText('student.name', data, 'bn', 'ADMIT_CARD')).toBe('আরিফ হোসেন');
    expect(fieldText('student.name', data, 'en', 'ADMIT_CARD')).toBe('Arif Hossain');
    const latinOnly = admitCardData(
      { exam, common },
      { ...card, student: { ...card.student, nameBn: null } },
    );
    expect(fieldText('student.name', latinOnly, 'bn', 'ADMIT_CARD')).toBe('Arif Hossain');
    expect(fieldText('student.name_bn', latinOnly, 'bn', 'ADMIT_CARD')).toBe('');
  });

  it('a card without a seat prints no seat', () => {
    const unseated = admitCardData({ exam, common }, { ...card, seat: null, routine: [] });
    expect(unseated.seat).toBeNull();
    expect(fieldText('seat.room', unseated, 'bn', 'ADMIT_CARD')).toBe('');
    expect(fieldText('seat.number', unseated, 'bn', 'ADMIT_CARD')).toBe('');
    expect(fieldText('seat.place', unseated, 'bn', 'ADMIT_CARD')).toBe('');
    expect(admitRoutineRows(unseated, 'bn')).toEqual([]);
  });
});

describe('the exam and seat fields', () => {
  const data = admitCardData({ exam, common }, card);

  it('print on admit cards, in the template’s digits (the seat number as a count)', () => {
    expect(fieldText('exam.name_bn', data, 'bn', 'ADMIT_CARD')).toBe('বার্ষিক পরীক্ষা ২০২৬');
    expect(fieldText('exam.name_en', data, 'en', 'ADMIT_CARD')).toBe('Annual exam 2026');
    expect(fieldText('seat.room', data, 'bn', 'ADMIT_CARD')).toBe('কক্ষ ১০১');
    expect(fieldText('seat.number', data, 'bn', 'ADMIT_CARD')).toBe('৭');
    expect(fieldText('seat.number', data, 'en', 'ADMIT_CARD')).toBe('7');
    expect(fieldText('seat.place', data, 'bn', 'ADMIT_CARD')).toBe('কক্ষ ১০১, আসন ৭');
    expect(fieldText('seat.place', data, 'en', 'ADMIT_CARD')).toBe('কক্ষ ১০১, seat 7');
    expect(fieldText('exam.starts_on', data, 'bn', 'ADMIT_CARD')).toMatch(/[০-৯]/);
    // The roll stays ASCII (an identifier).
    expect(
      resolveText(
        [{ f: 'label.roll' }, { s: ': ' }, { f: 'enrolment.roll' }],
        data,
        'bn',
        'ADMIT_CARD',
      ),
    ).toBe('রোল: 12');
  });

  it('the exam prints on a marksheet too; the seat only on an admit card', () => {
    expect(fieldText('exam.name_en', data, 'en', 'MARKSHEET')).toBe('Annual exam 2026');
    expect(fieldText('seat.number', data, 'bn', 'MARKSHEET')).toBe('');
    expect(fieldText('exam.name_bn', data, 'bn', 'ID_CARD')).toBe('');
    expect(fieldText('seat.room', data, 'bn', 'TC')).toBe('');
  });
});

describe('admitRoutineRows', () => {
  const data = admitCardData({ exam, common }, card);

  it('each paper: the date and time in the template’s language, the subject in it, a dash for none', () => {
    const bn = admitRoutineRows(data, 'bn');
    expect(bn).toHaveLength(2);
    expect(bn[0]!.subject).toBe('বাংলা');
    expect(bn[0]!.date).toMatch(/[০-৯]/);
    expect(bn[0]!.time).toMatch(/[০-৯]/);
    expect(bn[1]).toEqual({ date: '—', time: '—', subject: 'গণিত' });
    const en = admitRoutineRows(data, 'en');
    expect(en[0]!.subject).toBe('Bangla');
    expect(en[0]!.date).not.toMatch(/[০-৯]/);
    expect(en[1]!.subject).toBe('Mathematics');
  });

  it('falls back to the other language’s subject name', () => {
    const only = admitCardData(
      { exam, common },
      {
        ...card,
        routine: [
          {
            subject: { id: 's', code: 'X', nameBn: 'আরবি', nameEn: '' },
            examDate: null,
            startTime: null,
          },
        ],
      },
    );
    expect(admitRoutineRows(only, 'en')[0]!.subject).toBe('আরবি');
  });

  it('has its headings in both languages', () => {
    expect(ROUTINE_HEADINGS.bn).toEqual({ date: 'তারিখ', time: 'সময়', subject: 'বিষয়' });
    expect(ROUTINE_HEADINGS.en).toEqual({ date: 'Date', time: 'Time', subject: 'Subject' });
  });
});
