import { describe, expect, it } from 'vitest';
import {
  boardDetailsSchema,
  fieldText,
  formatBoardGpa,
  parseGpa,
  resolveText,
  sameBoardExam,
  tcIssueSchema,
  testimonialIssueSchema,
  type DocumentData,
  type TcDetails,
  type TestimonialDetails,
  type TextSegment,
} from '../index.js';

// Sprint 1 P9b (Tasks 11 and 12): what a TC and a testimonial print beyond the student's data,
// and what their forms accept. The paper never claims what is not true (P9-M).

const base: DocumentData = {
  institute: {
    nameBn: 'শাপলা উচ্চ বিদ্যালয়',
    nameEn: 'Shapla High School',
    shortName: null,
    addressBn: null,
    addressEn: null,
    phone: null,
    email: null,
    website: null,
    eiin: null,
    headTitleBn: null,
    headTitleEn: null,
    headNameBn: null,
    headNameEn: null,
    establishedYear: null,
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
    dateOfBirth: null,
    bloodGroup: null,
    gender: null,
    religion: null,
    birthRegistrationNo: null,
    presentAddress: null,
    permanentAddress: null,
  },
  enrolment: null,
  guardian: null,
  document: {
    issueDate: '2026-11-28',
    validUntil: null,
    serial: 'TC-2026-0001',
    verifyCode: null,
    duplicateMark: null,
  },
  images: { photo: null, logo: null, signature: null, seal: null },
};

const tc = (over: Partial<TcDetails> = {}): DocumentData => ({
  ...base,
  tc: {
    leftOn: '2026-11-20',
    leaveStatus: 'TRANSFERRED',
    leaveReason: null,
    conduct: 'সন্তোষজনক',
    lastClass: 'নবম শ্রেণি',
    lastExam: null,
    remarks: null,
    balancePaisa: 0,
    duesReason: null,
    ...over,
  },
});

const testimonial = (over: Partial<TestimonialDetails['board']> = {}): DocumentData => ({
  ...base,
  testimonial: {
    board: {
      exam: 'মাধ্যমিক স্কুল সার্টিফিকেট',
      board: 'ঢাকা',
      roll: '123456',
      registrationNo: '2024123456',
      session: '2024-2025',
      year: 2026,
      gpaH: 500,
      resultText: null,
      ...over,
    },
    conduct: 'ভালো',
    remarks: null,
  },
});

describe('transfer certificate fields', () => {
  it('"All dues paid" only at a zero balance; nothing with dues owed or without FEES', () => {
    expect(fieldText('tc.dues_note', tc(), 'bn', 'TC')).toBe('সকল পাওনা পরিশোধিত। ');
    expect(fieldText('tc.dues_note', tc(), 'en', 'TC')).toBe('All dues paid. ');
    expect(fieldText('tc.dues_note', tc({ balancePaisa: 150000 }), 'bn', 'TC')).toBe('');
    expect(fieldText('tc.dues_note', tc({ balancePaisa: null }), 'en', 'TC')).toBe('');
  });

  it('the leaving date in the template’s digits; the reason typed, else the status in words', () => {
    expect(fieldText('tc.left_on', tc(), 'bn', 'TC')).toBe('২০ নভেম্বর, ২০২৬');
    expect(fieldText('tc.left_on', tc(), 'en', 'TC')).toBe('20 November 2026');
    expect(fieldText('tc.leave_reason', tc(), 'bn', 'TC')).toBe('অন্য প্রতিষ্ঠানে বদলি');
    expect(fieldText('tc.leave_reason', tc({ leaveReason: 'বাবার বদলি' }), 'bn', 'TC')).toBe(
      'বাবার বদলি',
    );
    expect(fieldText('tc.leave_status', tc({ leaveStatus: 'GRADUATED' }), 'en', 'TC')).toBe(
      'Completed studies',
    );
  });

  it('never on another kind, and nothing without a TC in the data', () => {
    expect(fieldText('tc.last_class', tc(), 'bn', 'TESTIMONIAL')).toBe('');
    expect(fieldText('tc.last_class', base, 'bn', 'TC')).toBe('');
    expect(fieldText('tc.last_class', tc(), 'bn', 'TC')).toBe('নবম শ্রেণি');
  });

  it('a sentence of the preset reads whole either way', () => {
    const content: TextSegment[] = [
      { s: 'ত্যাগের কারণ: ' },
      { f: 'tc.leave_reason' },
      { s: '। ' },
      { f: 'tc.dues_note' },
      { s: 'অভিভাবকের আবেদনে…' },
    ];
    expect(resolveText(content, tc(), 'bn', 'TC')).toBe(
      'ত্যাগের কারণ: অন্য প্রতিষ্ঠানে বদলি। সকল পাওনা পরিশোধিত। অভিভাবকের আবেদনে…',
    );
    expect(resolveText(content, tc({ balancePaisa: 5000 }), 'bn', 'TC')).toBe(
      'ত্যাগের কারণ: অন্য প্রতিষ্ঠানে বদলি। অভিভাবকের আবেদনে…',
    );
  });
});

describe('testimonial fields', () => {
  it('GPA in the template’s digits; identifiers in ASCII; the year and session in its digits', () => {
    expect(fieldText('board.gpa', testimonial(), 'bn', 'TESTIMONIAL')).toBe('৫.০০');
    expect(fieldText('board.gpa', testimonial({ gpaH: 383 }), 'en', 'TESTIMONIAL')).toBe('3.83');
    expect(fieldText('board.result', testimonial(), 'bn', 'TESTIMONIAL')).toBe('জিপিএ ৫.০০');
    expect(fieldText('board.roll', testimonial(), 'bn', 'TESTIMONIAL')).toBe('123456');
    expect(fieldText('board.registration_no', testimonial(), 'bn', 'TESTIMONIAL')).toBe(
      '2024123456',
    );
    expect(fieldText('board.year', testimonial(), 'bn', 'TESTIMONIAL')).toBe('২০২৬');
    expect(fieldText('board.session', testimonial(), 'bn', 'TESTIMONIAL')).toBe('২০২৪-২০২৫');
  });

  it('a result in words instead of a GPA', () => {
    const d = testimonial({ gpaH: null, resultText: 'প্রথম বিভাগ' });
    expect(fieldText('board.result', d, 'bn', 'TESTIMONIAL')).toBe('প্রথম বিভাগ');
    expect(fieldText('board.gpa', d, 'bn', 'TESTIMONIAL')).toBe('');
  });
});

describe('the GPA', () => {
  it.each([
    ['৫.০০', 500],
    ['5', 500],
    ['4.5', 450],
    ['3.83', 383],
    [' ৪.২৫ ', 425],
    ['0', 0],
  ])('%s → %s hundredths', (typed, h) => {
    expect(parseGpa(typed)).toBe(h);
  });

  it.each(['5.01', '6', '4.567', 'A+', '', '-1', '4,50'])('refuses %s', (typed) => {
    expect(parseGpa(typed)).toBeNull();
  });

  it('prints with two decimals', () => {
    expect(formatBoardGpa(500, 'bn')).toBe('৫.০০');
    expect(formatBoardGpa(450, 'en')).toBe('4.50');
    expect(formatBoardGpa(5, 'en')).toBe('0.05');
  });
});

describe('the forms', () => {
  const board = {
    exam: '  মাধ্যমিক   স্কুল সার্টিফিকেট ',
    board: 'ঢাকা',
    roll: '১২৩ ৪৫৬',
    registrationNo: '২০২৪১২৩৪৫৬',
    session: '২০২৪–২০২৫',
    year: '২০২৬',
    gpa: '৫.০০',
  };

  it('Bangla digits in roll, registration, session, year and GPA: stored ASCII, GPA in hundredths', () => {
    expect(boardDetailsSchema.parse(board)).toEqual({
      exam: 'মাধ্যমিক স্কুল সার্টিফিকেট',
      board: 'ঢাকা',
      roll: '123456',
      registrationNo: '2024123456',
      session: '2024-2025',
      year: 2026,
      gpaH: 500,
      resultText: null,
    });
  });

  it('a GPA or the result in words is required; a bad GPA is refused', () => {
    expect(boardDetailsSchema.safeParse({ ...board, gpa: '' }).success).toBe(false);
    expect(boardDetailsSchema.safeParse({ ...board, gpa: undefined }).success).toBe(false);
    expect(
      boardDetailsSchema.safeParse({ ...board, gpa: null, resultText: 'প্রথম বিভাগ' }).success,
    ).toBe(true);
    expect(boardDetailsSchema.safeParse({ ...board, gpa: '5.5' }).success).toBe(false);
  });

  it('lengths and shapes', () => {
    expect(boardDetailsSchema.safeParse({ ...board, exam: 'x'.repeat(121) }).success).toBe(false);
    expect(boardDetailsSchema.safeParse({ ...board, roll: '12<34' }).success).toBe(false);
    expect(boardDetailsSchema.safeParse({ ...board, roll: '1'.repeat(21) }).success).toBe(false);
    expect(boardDetailsSchema.safeParse({ ...board, year: '1949' }).success).toBe(false);
    expect(boardDetailsSchema.safeParse({ ...board, session: '24-25' }).success).toBe(false);
    const ok = {
      studentId: '00000000-0000-4000-8000-000000000001',
      templateId: '00000000-0000-4000-8000-000000000002',
      board,
      conduct: 'ভালো',
    };
    expect(testimonialIssueSchema.safeParse(ok).success).toBe(true);
    expect(testimonialIssueSchema.safeParse({ ...ok, conduct: ' ' }).success).toBe(false);
    expect(testimonialIssueSchema.safeParse({ ...ok, remarks: 'x'.repeat(501) }).success).toBe(
      false,
    );
    expect(testimonialIssueSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('a TC: the leaving date in Bangla digits, the expected balance null without FEES', () => {
    const parsed = tcIssueSchema.parse({
      studentId: '00000000-0000-4000-8000-000000000001',
      templateId: '00000000-0000-4000-8000-000000000002',
      leaving: { status: 'TRANSFERRED', leftOn: '২০২৬-১১-২০', reason: '' },
      conduct: 'সন্তোষজনক',
      lastClass: 'নবম শ্রেণি',
      expectedBalancePaisa: null,
      duesReason: '  ',
    });
    expect(parsed).toMatchObject({
      leaving: { status: 'TRANSFERRED', leftOn: '2026-11-20', reason: null },
      lastExam: null,
      remarks: null,
      duesReason: null,
      expectedBalancePaisa: null,
    });
    expect(
      tcIssueSchema.safeParse({ ...parsed, leaving: { ...parsed.leaving, status: 'ACTIVE' } })
        .success,
    ).toBe(false);
    expect(tcIssueSchema.safeParse({ ...parsed, expectedBalancePaisa: -1 }).success).toBe(false);
    expect(tcIssueSchema.safeParse({ ...parsed, duesReason: 'x'.repeat(501) }).success).toBe(false);
  });
});

describe('one live testimonial per exam and year', () => {
  it('compares the exam without case or extra spaces', () => {
    expect(
      sameBoardExam({ exam: 'SSC  Exam', year: 2026 }, { exam: ' ssc exam', year: 2026 }),
    ).toBe(true);
    expect(sameBoardExam({ exam: 'SSC', year: 2026 }, { exam: 'SSC', year: 2025 })).toBe(false);
    expect(sameBoardExam({ exam: 'SSC', year: 2026 }, { exam: 'Dakhil', year: 2026 })).toBe(false);
  });
});
