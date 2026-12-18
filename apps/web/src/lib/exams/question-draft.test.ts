import type { QuestionView } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  draftBody,
  draftFrom,
  draftProblems,
  newDraft,
  partMarks,
  withTemplate,
  type QuestionDraft,
} from './question-draft';

// The question editor's working copy (phase 2 item 2a): its checks and the body it sends.

const mcq = (over: Partial<QuestionDraft> = {}): QuestionDraft => ({
  ...newDraft('bn', ''),
  stem: 'কোনটি মৌলিক সংখ্যা?',
  options: ['৪', '৬', '৭', '৯'],
  answer: 2,
  ...over,
});

const cq = (over: Partial<QuestionDraft> = {}): QuestionDraft => ({
  ...newDraft('bn', ''),
  kind: 'CQ',
  stem: 'একটি আয়তক্ষেত্রের দৈর্ঘ্য ৮ মিটার।',
  parts: [
    { text: 'আয়তক্ষেত্র কী?', marks: '১' },
    { text: 'ক্ষেত্রফল বোঝাও।', marks: '২' },
    { text: 'ক্ষেত্রফল নির্ণয় কর।', marks: '৩' },
    { text: 'পরিসীমার সাথে তুলনা কর।', marks: '৪' },
  ],
  ...over,
});

describe('question draft', () => {
  it('a full MCQ has no problems and sends options, the answer and no statements', () => {
    expect(draftProblems(mcq())).toEqual({});
    expect(draftBody(mcq({ chapterId: '', tags: ' ঢা. বো. ২০২৩ , ,গুরুত্বপূর্ণ' }))).toEqual({
      kind: 'MCQ',
      chapterId: null,
      language: 'bn',
      stem: 'কোনটি মৌলিক সংখ্যা?',
      explanation: null,
      difficulty: 'MEDIUM',
      // Tags go with ASCII digits (review of #161).
      tags: ['ঢা. বো. 2023', 'গুরুত্বপূর্ণ'],
      statements: null,
      options: ['৪', '৬', '৭', '৯'],
      answer: 2,
    });
  });

  it('an MCQ points at the empty fields and the missing answer', () => {
    const d = mcq({ stem: ' ', options: ['a', '', 'c', 'd'], answer: null });
    expect(draftProblems(d)).toEqual({
      stem: 'required',
      'options.1': 'required',
      answer: 'answer',
    });
  });

  it('multiple completion: the statements are checked and sent only when it is on', () => {
    const off = mcq({ statements: ['', '', ''] });
    expect(draftProblems(off)).toEqual({});
    const on = mcq({ multi: true, statements: ['i', '', 'iii'] });
    expect(draftProblems(on)).toEqual({ 'statements.1': 'required' });
    expect(draftBody(mcq({ multi: true, statements: [' i ', 'ii'] })).statements).toEqual([
      'i',
      'ii',
    ]);
  });

  it('a CQ takes Bangla digits for marks and refuses marks outside 1 to 20', () => {
    expect(draftProblems(cq())).toEqual({});
    expect(draftBody(cq()).parts).toEqual([
      { text: 'আয়তক্ষেত্র কী?', marks: 1 },
      { text: 'ক্ষেত্রফল বোঝাও।', marks: 2 },
      { text: 'ক্ষেত্রফল নির্ণয় কর।', marks: 3 },
      { text: 'পরিসীমার সাথে তুলনা কর।', marks: 4 },
    ]);
    expect(partMarks('২০')).toBe(20);
    expect(partMarks('0')).toBeNull();
    expect(partMarks('21')).toBeNull();
    expect(partMarks('2.5')).toBeNull();
    const free = cq({ cqTemplate: 'FREE', parts: [{ text: 'লেখ', marks: '' }] });
    expect(draftProblems(free)).toEqual({ 'parts.0.marks': 'marks' });
  });

  it('NCTB brings back the 1-2-3-4 parts and keeps the texts; free keeps the parts', () => {
    const free = withTemplate(cq(), 'FREE');
    expect(free.parts).toEqual(cq().parts);
    const one = { ...free, parts: [{ text: 'শুধু একটি', marks: '10' }] };
    expect(withTemplate(one, 'FOUR_LEVELS').parts).toEqual([
      { text: 'শুধু একটি', marks: '1' },
      { text: '', marks: '2' },
      { text: '', marks: '3' },
      { text: '', marks: '4' },
    ]);
  });

  it('tags: at most ten, each of 40 characters or less', () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `t${i}`).join(',');
    expect(draftProblems(mcq({ tags: eleven }))).toEqual({ tags: 'tags' });
    expect(draftProblems(mcq({ tags: 'x'.repeat(41) }))).toEqual({ tags: 'tagTooLong' });
  });

  it('a saved question comes back as it was', () => {
    const saved: QuestionView = {
      id: 'q1',
      subjectId: 's1',
      chapterId: 'c1',
      kind: 'MCQ',
      language: 'ar',
      stem: 'ما هو؟',
      statements: ['a', 'b', 'c'],
      options: ['1', '2', '3', '4'],
      answer: 3,
      explanation: null,
      cqTemplate: null,
      parts: null,
      marks: 1,
      picture: null,
      difficulty: 'HARD',
      tags: ['x', 'y'],
      createdBy: { id: 'u', name: 'U', nameBn: null },
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
      archivedAt: null,
      version: 2,
    };
    const d = draftFrom(saved);
    expect(d).toMatchObject({
      kind: 'MCQ',
      language: 'ar',
      chapterId: 'c1',
      multi: true,
      statements: ['a', 'b', 'c'],
      answer: 3,
      difficulty: 'HARD',
      tags: 'x, y',
    });
    expect(draftBody(d)).toMatchObject({ statements: ['a', 'b', 'c'], tags: ['x', 'y'] });
    // Stored tags have ASCII digits; the Bangla form shows them in Bangla digits.
    const board = { ...saved, tags: ['ঢা. বো. 2023', 'x'] };
    expect(draftFrom(board, 'bn').tags).toBe('ঢা. বো. ২০২৩, x');
    expect(draftFrom(board, 'en').tags).toBe('ঢা. বো. 2023, x');
    expect(draftBody(draftFrom(board, 'bn')).tags).toEqual(['ঢা. বো. 2023', 'x']);
  });
});
