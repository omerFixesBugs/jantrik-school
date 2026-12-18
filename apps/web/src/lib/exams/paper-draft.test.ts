import type { PaperQuestion, QuestionPaperItemView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  addQuestions,
  changed,
  draftFrom,
  itemsBody,
  moveQuestion,
  parseMarks,
  removeQuestion,
  setMarks,
} from './paper-draft';

// The paper builder's list (phase 2 item 2b): MCQs before CQs, every question once, the moves
// within a section, the marks typed.

const question = (id: string, kind: 'MCQ' | 'CQ'): PaperQuestion => ({
  id,
  chapterId: null,
  kind,
  language: 'bn',
  stem: `প্রশ্ন ${id}`,
  statements: null,
  options: kind === 'MCQ' ? ['ক', 'খ', 'গ', 'ঘ'] : null,
  answer: kind === 'MCQ' ? 0 : null,
  cqTemplate: kind === 'CQ' ? 'FOUR_LEVELS' : null,
  parts: kind === 'CQ' ? [1, 2, 3, 4].map((marks) => ({ text: `অংশ ${marks}`, marks })) : null,
  marks: kind === 'MCQ' ? 1 : 10,
  difficulty: 'MEDIUM',
  picture: null,
  archived: false,
  version: 1,
});

const ids = (items: { question: { id: string } }[]) => items.map((i) => i.question.id);

describe('paper draft', () => {
  it('adds questions once, MCQs before CQs, with their own marks', () => {
    const items = addQuestions([], [question('c1', 'CQ'), question('m1', 'MCQ')]);
    expect(ids(items)).toEqual(['m1', 'c1']);
    expect(items.map((i) => i.marks)).toEqual([1, 10]);
    const again = addQuestions(items, [question('m1', 'MCQ'), question('m2', 'MCQ')]);
    expect(ids(again)).toEqual(['m1', 'm2', 'c1']);
  });

  it('moves a question within its section only; at an end nothing moves', () => {
    const items = addQuestions(
      [],
      [question('m1', 'MCQ'), question('m2', 'MCQ'), question('c1', 'CQ'), question('c2', 'CQ')],
    );
    expect(ids(moveQuestion(items, 'm2', -1))).toEqual(['m2', 'm1', 'c1', 'c2']);
    expect(ids(moveQuestion(items, 'm2', 1))).toEqual(['m1', 'm2', 'c1', 'c2']);
    expect(ids(moveQuestion(items, 'c1', -1))).toEqual(['m1', 'm2', 'c1', 'c2']);
    expect(ids(moveQuestion(items, 'c1', 1))).toEqual(['m1', 'm2', 'c2', 'c1']);
    expect(ids(removeQuestion(items, 'm1'))).toEqual(['m2', 'c1', 'c2']);
  });

  it('reads marks in Bangla or ASCII digits, 1–100 only', () => {
    expect(parseMarks('৫')).toBe(5);
    expect(parseMarks(' 12 ')).toBe(12);
    expect(parseMarks('100')).toBe(100);
    for (const bad of ['', '0', '101', '2.5', '-1', 'x']) expect(parseMarks(bad)).toBeNull();
  });

  it('sends nothing while a mark is missing; knows when it differs from the saved list', () => {
    const saved: QuestionPaperItemView[] = [
      { id: 'i1', section: 'MCQ', marks: 1, question: question('m1', 'MCQ') },
      { id: 'i2', section: 'CQ', marks: 10, question: question('c1', 'CQ') },
    ];
    const draft = draftFrom(saved);
    expect(changed(draft, saved)).toBe(false);
    expect(itemsBody(draft)).toEqual([
      { questionId: 'm1', marks: 1 },
      { questionId: 'c1', marks: 10 },
    ]);
    const blank = setMarks(draft, 'c1', null);
    expect(changed(blank, saved)).toBe(true);
    expect(itemsBody(blank)).toBeNull();
    expect(changed(setMarks(draft, 'c1', 10), saved)).toBe(false);
  });
});
