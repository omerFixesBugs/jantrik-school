import { describe, expect, it } from 'vitest';
import {
  BOARD_REGISTRATION_MAX,
  BOARD_ROLL_MAX,
  boardDetailsSchema,
  boardIdentifier,
  testimonialBatchSchema,
} from '../index.js';

// Workload item 3 (review round 2 of #106): the batch grid checks each board number with
// boardIdentifier (no zod in the browser); the API with the schema's own rule. They must agree,
// or the grid passes a row the API refuses (one bad row is a 400 for the whole batch).

const board = (roll: string, registrationNo: string, exam = 'এসএসসি') => ({
  exam,
  board: 'ঢাকা',
  roll,
  registrationNo,
  session: '২০২৪-২০২৫',
  year: 2026,
  gpa: '৫.০০',
});
const ids = ['0f6e8f4e-6f2a-4a8e-9a43-0d7a1f0c2a01', '0f6e8f4e-6f2a-4a8e-9a43-0d7a1f0c2a02'];
const batch = (rows: ReturnType<typeof board>[]) =>
  testimonialBatchSchema.safeParse({
    templateId: '0f6e8f4e-6f2a-4a8e-9a43-0d7a1f0c2a99',
    conduct: 'ভালো',
    remarks: null,
    rows: rows.map((b, i) => ({ studentId: ids[i], board: b })),
  });

describe('the batch grid and the API read a board number the same way', () => {
  const samples = [
    '123456',
    '১২৩৪৫৬',
    ' 12 34 56 ',
    'ab-12/3',
    '-123',
    '/1',
    '',
    '   ',
    '١٢٣',
    'ß12',
    '12.5',
    '1'.repeat(BOARD_ROLL_MAX),
    '1'.repeat(BOARD_ROLL_MAX + 1),
    '1'.repeat(BOARD_REGISTRATION_MAX),
    '1'.repeat(BOARD_REGISTRATION_MAX + 1),
  ];

  it.each(samples)('%j', (value) => {
    const roll = boardDetailsSchema.safeParse(board(value, '2024123456'));
    expect(roll.success ? roll.data.roll : null).toBe(boardIdentifier(value, BOARD_ROLL_MAX));
    const reg = boardDetailsSchema.safeParse(board('123456', value));
    expect(reg.success ? reg.data.registrationNo : null).toBe(
      boardIdentifier(value, BOARD_REGISTRATION_MAX),
    );
  });
});

describe('a batch never gives one board number to two students', () => {
  const messages = (r: ReturnType<typeof batch>) =>
    r.success ? [] : r.error.issues.map((i) => i.message);

  it('refuses one registration number twice in a year, however it was typed', () => {
    const r = batch([board('101', '2024-1'), board('102', ' ২০২৪-১ ')]);
    expect(messages(r)).toEqual(['A registration number twice']);
  });

  it('refuses one roll twice in the same exam and year', () => {
    const r = batch([board('101', '20241'), board('১০১', '20242')]);
    expect(messages(r)).toEqual(['A roll twice in one exam']);
  });

  it('takes distinct numbers, and one roll in two different exams', () => {
    expect(batch([board('101', '20241'), board('102', '20242')]).success).toBe(true);
    expect(batch([board('101', '20241'), board('101', '20242', 'এইচএসসি')]).success).toBe(true);
  });
});
