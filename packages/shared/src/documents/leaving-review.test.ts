import { describe, expect, it } from 'vitest';
import {
  boardDetailsSchema,
  foldText,
  sameBoardExam,
  tcDuesReasonOk,
  tcDuesReview,
  tcIssueSchema,
  testimonialIssueSchema,
} from '../index.js';

// Review round 1 of #57 (sprint 1 P9b): the dues the person acknowledged, the reason's length as
// the server counts it, the same exam however it is written, consecutive sessions, alumni years,
// and no hidden characters in what a TC or a testimonial records.

describe('the dues the person acknowledged (item 2)', () => {
  it('nothing to acknowledge without FEES; pending until the dues step; changed when it moved', () => {
    expect(tcDuesReview(null, undefined)).toBe('NONE');
    expect(tcDuesReview({ paisa: 150000 }, undefined)).toBe('PENDING');
    expect(tcDuesReview({ paisa: 150000 }, 150000)).toBe('OK');
    expect(tcDuesReview({ paisa: 0 }, 0)).toBe('OK');
    expect(tcDuesReview({ paisa: 100000 }, 150000)).toBe('CHANGED');
    expect(tcDuesReview({ paisa: 0 }, 150000)).toBe('CHANGED');
  });

  it('the reason counts as the server counts it: inner spaces folded', () => {
    expect(foldText('  পরে    দেবে  \t ')).toBe('পরে দেবে');
    expect(tcDuesReasonOk(150000, 'পরে      দেবে')).toBe(false);
    expect(tcDuesReasonOk(150000, 'অভিভাবক পরে দেবেন')).toBe(true);
    expect(tcDuesReasonOk(0, '')).toBe(true);
    expect(tcDuesReasonOk(null, '')).toBe(true);
  });
});

describe('the same exam (nit)', () => {
  const at = (exam: string, year = 2026, registrationNo = '2024123456') => ({
    exam,
    year,
    registrationNo,
  });

  it('however the name is written: S.S.C., SSC, এসএসসি', () => {
    expect(sameBoardExam(at('S.S.C.'), at('SSC', 2026, '9'))).toBe(true);
    expect(sameBoardExam(at('এসএসসি'), at('ssc', 2026, '9'))).toBe(true);
    expect(sameBoardExam(at('H.S.C'), at('এইচএসসি', 2026, '9'))).toBe(true);
    expect(sameBoardExam(at('SSC'), at('HSC', 2026, '9'))).toBe(false);
  });

  it('the same registration number in the same year is the same exam, whatever its name', () => {
    expect(sameBoardExam(at('মাধ্যমিক স্কুল সার্টিফিকেট'), at('SSC'))).toBe(true);
    expect(sameBoardExam(at('মাধ্যমিক'), at('SSC', 2027))).toBe(false);
  });
});

describe('sessions and years (nit)', () => {
  const board = {
    exam: 'SSC',
    board: 'ঢাকা',
    roll: '123456',
    registrationNo: '2024123456',
    session: '2024-2025',
    year: '2026',
    gpa: '5.00',
  };
  const ok = (over: Record<string, unknown>) =>
    boardDetailsSchema.safeParse({ ...board, ...over }).success;

  it('a session is one year or two consecutive ones', () => {
    expect(ok({ session: '2024' })).toBe(true);
    expect(ok({ session: '2024-25' })).toBe(true);
    expect(ok({ session: '২০২৪-২০২৫' })).toBe(true);
    expect(ok({ session: '1999-00' })).toBe(true);
    expect(ok({ session: '2024-202' })).toBe(false);
    expect(ok({ session: '2025-2024' })).toBe(false);
    expect(ok({ session: '2024-2026' })).toBe(false);
    expect(ok({ session: '2024-27' })).toBe(false);
  });

  it('alumni: years from 1950', () => {
    expect(ok({ year: '1950', session: '1948-1949' })).toBe(true);
    expect(ok({ year: '1949' })).toBe(false);
    expect(ok({ year: '2101' })).toBe(false);
  });
});

describe('hidden characters (nit)', () => {
  const tc = {
    studentId: '00000000-0000-4000-8000-000000000001',
    templateId: '00000000-0000-4000-8000-000000000002',
    conduct: 'ভালো',
    lastClass: 'নবম শ্রেণি',
    expectedBalancePaisa: null,
  };
  const testimonial = {
    studentId: tc.studentId,
    templateId: tc.templateId,
    board: {
      exam: 'SSC',
      board: 'ঢাকা',
      roll: '123456',
      registrationNo: '2024123456',
      session: '2024-2025',
      year: '2026',
      gpa: '5.00',
    },
    conduct: 'ভালো',
  };

  it.each([
    ['a NUL', 'ভালো\u0000'],
    ['a C1 control', 'ভালো\u0085'],
    ['a bidi override', '‮ভালো'],
    ['an isolate', 'ভালো⁦x'],
    ['a lone surrogate', 'ভালো\ud800'],
  ])('refuses %s in every typed text', (_, bad) => {
    expect(tcIssueSchema.safeParse({ ...tc, conduct: bad }).success).toBe(false);
    expect(tcIssueSchema.safeParse({ ...tc, lastExam: bad }).success).toBe(false);
    expect(tcIssueSchema.safeParse({ ...tc, remarks: bad }).success).toBe(false);
    expect(tcIssueSchema.safeParse({ ...tc, duesReason: bad }).success).toBe(false);
    expect(
      tcIssueSchema.safeParse({
        ...tc,
        leaving: { status: 'TRANSFERRED', leftOn: '2026-11-20', reason: bad },
      }).success,
    ).toBe(false);
    expect(
      testimonialIssueSchema.safeParse({
        ...testimonial,
        board: { ...testimonial.board, exam: bad },
      }).success,
    ).toBe(false);
    expect(
      testimonialIssueSchema.safeParse({
        ...testimonial,
        board: { ...testimonial.board, gpa: null, resultText: bad },
      }).success,
    ).toBe(false);
    expect(testimonialIssueSchema.safeParse({ ...testimonial, remarks: bad }).success).toBe(false);
  });

  it('keeps ZWNJ and ZWJ (Bangla) and line breaks in remarks', () => {
    expect(tcIssueSchema.safeParse({ ...tc, conduct: 'র‍্যাব' }).success).toBe(true);
    const parsed = tcIssueSchema.parse({ ...tc, remarks: 'এক\nদুই' });
    expect(parsed.remarks).toBe('এক\nদুই');
  });
});
