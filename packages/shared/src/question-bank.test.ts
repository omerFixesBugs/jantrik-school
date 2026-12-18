import { describe, expect, it } from 'vitest';
import {
  cqPartLevel,
  formatQuestionNumber,
  newCqParts,
  parseQuestionTags,
  questionDir,
  questionTagLabel,
  questionMarks,
} from './question-bank.js';
import {
  createQuestionSchema,
  questionListQuerySchema,
  saveQuestionChaptersSchema,
  updateQuestionSchema,
} from './question-bank-schema.js';

// Phase 2 item 2a: the question bank's shapes (P2-2.3 to P2-2.9). The database CHECKs repeat the
// structural ones (packages/db/test/question-bank-rls.test.ts).

const SUBJECT = '01900000-0000-7000-8000-000000000001';
const CHAPTER = '01900000-0000-7000-8000-000000000002';

const mcq = (over: Record<string, unknown> = {}) => ({
  subjectId: SUBJECT,
  kind: 'MCQ',
  language: 'bn',
  stem: 'বাংলাদেশের রাজধানী কোনটি?',
  options: ['ঢাকা', 'চট্টগ্রাম', 'খুলনা', 'রাজশাহী'],
  answer: 0,
  ...over,
});

const cq = (over: Record<string, unknown> = {}) => ({
  subjectId: SUBJECT,
  kind: 'CQ',
  language: 'bn',
  stem: 'রহিম সাহেব একটি জমিতে ধান চাষ করেন।',
  cqTemplate: 'FOUR_LEVELS',
  parts: [
    { text: 'সালোকসংশ্লেষণ কী?', marks: 1 },
    { text: 'ক্লোরোফিল কেন সবুজ?', marks: 2 },
    { text: 'উদ্দীপকের প্রক্রিয়াটি ব্যাখ্যা করো।', marks: 3 },
    { text: 'ফলন বাড়াতে কী করা উচিত? বিশ্লেষণ করো।', marks: 4 },
  ],
  ...over,
});

const ok = (input: unknown) => createQuestionSchema.safeParse(input).success;

describe('createQuestionSchema: MCQ (P2-2.4)', () => {
  it('takes a plain MCQ with defaults: no chapter, medium, no tags, no statements', () => {
    const out = createQuestionSchema.parse(mcq());
    expect(out).toMatchObject({
      kind: 'MCQ',
      chapterId: null,
      difficulty: 'MEDIUM',
      tags: [],
      statements: null,
      explanation: null,
      answer: 0,
    });
  });

  it('needs exactly four options and one answer, 0 to 3', () => {
    expect(ok(mcq({ options: ['a', 'b', 'c'] }))).toBe(false);
    expect(ok(mcq({ options: ['a', 'b', 'c', 'd', 'e'] }))).toBe(false);
    expect(ok(mcq({ options: ['a', 'b', 'c', '  '] }))).toBe(false);
    expect(ok(mcq({ answer: 4 }))).toBe(false);
    expect(ok(mcq({ answer: -1 }))).toBe(false);
    expect(ok(mcq({ answer: 1.5 }))).toBe(false);
    expect(ok(mcq({ answer: undefined }))).toBe(false);
    expect(ok(mcq({ answer: 3 }))).toBe(true);
  });

  it('multiple completion: 2 to 5 statements, one line each', () => {
    expect(ok(mcq({ statements: ['i', 'ii', 'iii'] }))).toBe(true);
    expect(ok(mcq({ statements: ['only one'] }))).toBe(false);
    expect(ok(mcq({ statements: ['1', '2', '3', '4', '5', '6'] }))).toBe(false);
    expect(ok(mcq({ statements: ['a\nb', 'c'] }))).toBe(false);
  });

  it('an MCQ has no CQ fields, and a CQ no MCQ fields', () => {
    expect(ok(mcq({ parts: cq().parts }))).toBe(false);
    expect(ok(mcq({ cqTemplate: 'FREE' }))).toBe(false);
    expect(ok(cq({ options: mcq().options }))).toBe(false);
    expect(ok(cq({ answer: 0 }))).toBe(false);
    expect(ok({ ...mcq(), kind: 'SHORT' })).toBe(false);
  });
});

describe('createQuestionSchema: CQ (P2-2.5)', () => {
  it('the NCTB template: exactly four parts of 1, 2, 3 and 4 marks', () => {
    expect(ok(cq())).toBe(true);
    const parts = cq().parts;
    expect(ok(cq({ parts: parts.slice(0, 3) }))).toBe(false);
    expect(ok(cq({ parts: [...parts].reverse() }))).toBe(false);
    expect(ok(cq({ parts: parts.map((p) => ({ ...p, marks: 2 })) }))).toBe(false);
    expect(ok(cq({ parts: [...parts, { text: 'আরও', marks: 1 }] }))).toBe(false);
  });

  it('free parts: 1 to 10, each 1 to 20 whole marks', () => {
    const part = (marks: number) => ({ text: 'প্রশ্ন', marks });
    expect(ok(cq({ cqTemplate: 'FREE', parts: [part(10)] }))).toBe(true);
    expect(ok(cq({ cqTemplate: 'FREE', parts: [part(1), part(20), part(5)] }))).toBe(true);
    expect(ok(cq({ cqTemplate: 'FREE', parts: [] }))).toBe(false);
    expect(ok(cq({ cqTemplate: 'FREE', parts: Array.from({ length: 11 }, () => part(1)) }))).toBe(
      false,
    );
    expect(ok(cq({ cqTemplate: 'FREE', parts: [part(0)] }))).toBe(false);
    expect(ok(cq({ cqTemplate: 'FREE', parts: [part(21)] }))).toBe(false);
    expect(ok(cq({ cqTemplate: 'FREE', parts: [part(2.5)] }))).toBe(false);
    expect(ok(cq({ cqTemplate: 'FREE', parts: [{ text: ' ', marks: 2 }] }))).toBe(false);
    expect(ok(cq({ cqTemplate: 'OTHER' }))).toBe(false);
  });
});

describe('createQuestionSchema: text, language and tags (P2-2.3, P2-2.6, P2-2.9)', () => {
  it('keeps line breaks in the stem (a pasted \\r\\n too), trims the ends', () => {
    const out = createQuestionSchema.parse(mcq({ stem: '  প্রথম লাইন\r\nদ্বিতীয় লাইন  ' }));
    expect(out.stem).toBe('প্রথম লাইন\nদ্বিতীয় লাইন');
  });

  it('refuses an empty stem, a control or a direction override, and a stem too long', () => {
    expect(ok(mcq({ stem: '   ' }))).toBe(false);
    expect(ok(mcq({ stem: `a${String.fromCharCode(7)}b` }))).toBe(false);
    expect(ok(mcq({ stem: `a${String.fromCharCode(0x202e)}b` }))).toBe(false);
    expect(ok(mcq({ stem: 'x'.repeat(4000) }))).toBe(true);
    expect(ok(mcq({ stem: 'x'.repeat(4001) }))).toBe(false);
  });

  it('Bangla, English or Arabic; Arabic is right-to-left', () => {
    expect(ok(mcq({ language: 'ar', stem: 'ما هو الفعل؟' }))).toBe(true);
    expect(ok(mcq({ language: 'ur' }))).toBe(false);
    expect(questionDir('ar')).toBe('rtl');
    expect(questionDir('bn')).toBe('ltr');
  });

  it('tags: trimmed, inner spaces made one, each once, at most 10 of up to 40 characters', () => {
    const out = createQuestionSchema.parse(mcq({ tags: ['  ঢা.  বো. ২০২৩ ', 'board'] }));
    // Stored with ASCII digits (review of #161).
    expect(out.tags).toEqual(['ঢা. বো. 2023', 'board']);
    expect(ok(mcq({ tags: ['a', ' a '] }))).toBe(false);
    expect(ok(mcq({ tags: [''] }))).toBe(false);
    expect(ok(mcq({ tags: ['x'.repeat(41)] }))).toBe(false);
    expect(ok(mcq({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }))).toBe(false);
    expect(ok(mcq({ difficulty: 'HARD', chapterId: CHAPTER }))).toBe(true);
    expect(ok(mcq({ difficulty: 'IMPOSSIBLE' }))).toBe(false);
  });

  it('an edit carries the version and never the subject', () => {
    const { subjectId: _subject, ...rest } = mcq();
    expect(updateQuestionSchema.safeParse({ ...rest, version: 3 }).success).toBe(true);
    expect(updateQuestionSchema.safeParse(rest).success).toBe(false);
    expect(
      updateQuestionSchema.safeParse({ ...rest, version: 1, subjectId: SUBJECT }).success,
    ).toBe(false);
    const { subjectId: _s, ...cqRest } = cq();
    expect(
      updateQuestionSchema.safeParse({ ...cqRest, version: 1, parts: cqRest.parts.slice(1) })
        .success,
    ).toBe(false);
  });
});

describe('question list and chapters', () => {
  it('the filters: an empty search is none; chapter "none"; archived defaults to the live ones', () => {
    expect(questionListQuerySchema.parse({ q: '  ' })).toEqual({ archived: 'false', page: 1 });
    expect(questionListQuerySchema.parse({ chapterId: 'none', page: '2' })).toMatchObject({
      chapterId: 'none',
      page: 2,
    });
    expect(questionListQuerySchema.safeParse({ chapterId: 'some' }).success).toBe(false);
    expect(questionListQuerySchema.safeParse({ archived: 'yes' }).success).toBe(false);
    // The search: plain text on one line (review of #161), Bangla digits made ASCII.
    expect(questionListQuerySchema.safeParse({ q: 'a\u0000b' }).success).toBe(false);
    expect(questionListQuerySchema.safeParse({ q: 'a\nb' }).success).toBe(false);
    expect(questionListQuerySchema.parse({ q: ' ঢা. বো. ২০২৩ ' }).q).toBe('ঢা. বো. 2023');
  });

  it('a chapter list: names 1–100 once each, an id once, new ones without an id', () => {
    const parse = (chapters: unknown[]) =>
      saveQuestionChaptersSchema.safeParse({ subjectId: SUBJECT, version: 'v1', chapters });
    expect(parse([{ name: 'অধ্যায় ১' }, { id: CHAPTER, name: ' অধ্যায় ২ ' }]).success).toBe(true);
    expect(parse([]).success).toBe(true);
    expect(parse([{ name: 'এক' }, { name: 'এক' }]).success).toBe(false);
    expect(
      parse([
        { id: CHAPTER, name: 'এক' },
        { id: CHAPTER, name: 'দুই' },
      ]).success,
    ).toBe(false);
    expect(parse([{ name: 'x'.repeat(101) }]).success).toBe(false);
    expect(parse([{ name: 'a\nb' }]).success).toBe(false);
    expect(parse(Array.from({ length: 101 }, (_, i) => ({ name: `c${i}` }))).success).toBe(false);
    // The list's version it started from is required (409 STALE otherwise; review of #161).
    expect(saveQuestionChaptersSchema.safeParse({ subjectId: SUBJECT, chapters: [] }).success).toBe(
      false,
    );
  });
});

describe('helpers', () => {
  it('marks: an MCQ is 1, a CQ the sum of its parts', () => {
    expect(questionMarks({ kind: 'MCQ', parts: null })).toBe(1);
    expect(questionMarks({ kind: 'CQ', parts: newCqParts('FOUR_LEVELS') })).toBe(10);
    expect(questionMarks({ kind: 'CQ', parts: [{ text: 'a', marks: 7 }] })).toBe(7);
  });

  it("an NCTB part's level by position; free parts have none", () => {
    expect([0, 1, 2, 3].map((i) => cqPartLevel('FOUR_LEVELS', i))).toEqual([
      'KNOWLEDGE',
      'COMPREHENSION',
      'APPLICATION',
      'HIGHER',
    ]);
    expect(cqPartLevel('FREE', 0)).toBeNull();
    expect(cqPartLevel('FOUR_LEVELS', 4)).toBeNull();
  });

  it('tags typed with commas (Arabic comma too): normalised, empty ones dropped, each once', () => {
    expect(parseQuestionTags(' ঢা. বো. ২০২৩, গুরুত্বপূর্ণ ,, গুরুত্বপূর্ণ،مهم ')).toEqual([
      'ঢা. বো. 2023',
      'গুরুত্বপূর্ণ',
      'مهم',
    ]);
    expect(parseQuestionTags('')).toEqual([]);
    // Shown with the UI's digits.
    expect(questionTagLabel('ঢা. বো. 2023', 'bn')).toBe('ঢা. বো. ২০২৩');
    expect(questionTagLabel('ঢা. বো. 2023', 'en')).toBe('ঢা. বো. 2023');
  });

  it("numbers in a question's text: Bangla digits for Bangla, ASCII for English and Arabic", () => {
    expect(formatQuestionNumber(10, 'bn')).toBe('১০');
    expect(formatQuestionNumber(10, 'en')).toBe('10');
    expect(formatQuestionNumber(10, 'ar')).toBe('10');
  });
});
