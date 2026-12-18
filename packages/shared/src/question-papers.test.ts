import { describe, expect, it } from 'vitest';
import {
  PAPER_SET_CODES,
  formatPaperMinutes,
  mcqInSet,
  paperCheck,
  paperParts,
  paperSets,
  shuffleMcqSet,
  type McqForSet,
  type PaperPartRef,
} from './question-papers.js';
import {
  createQuestionPaperSchema,
  drawQuestionsSchema,
  saveQuestionPaperItemsSchema,
  unlockQuestionPaperSchema,
  updateQuestionPaperSchema,
} from './question-papers-schema.js';

// Phase 2 item 2b: the paper's marks check against its exam subject's parts (P2-2.14, P2-2.15)
// and the MCQ sets' shuffle (P2-2.16): every question once, the key right after the options move,
// a multiple-completion's statements untouched, and the same seed giving the same set.

const NCTB: PaperPartRef[] = [
  { key: 'CQ', kind: 'CQ', fullMarks: 70 },
  { key: 'MCQ', kind: 'MCQ', fullMarks: 30 },
];
const mcqs = (n: number, marks = 1) =>
  Array.from({ length: n }, () => ({ section: 'MCQ' as const, marks }));
const cqs = (n: number, marks = 10) =>
  Array.from({ length: n }, () => ({ section: 'CQ' as const, marks }));
const codes = (c: ReturnType<typeof paperCheck>) => c.problems.map((p) => p.code);

describe('paperCheck (P2-2.15)', () => {
  it('an NCTB paper fits: 30 one-mark MCQs and 7 of 8 creative questions of 10', () => {
    const check = paperCheck({
      parts: NCTB,
      covered: ['CQ', 'MCQ'],
      items: [...mcqs(30), ...cqs(8)],
      cqAnswerCount: 7,
    });
    expect(check).toEqual({
      mcq: { target: 30, count: 30, total: 30 },
      cq: { target: 70, count: 8, answerCount: 7, total: 70 },
      problems: [],
      ready: true,
    });
  });

  it('says what is missing and what is over', () => {
    const short = paperCheck({
      parts: NCTB,
      covered: ['CQ', 'MCQ'],
      items: [...mcqs(25), ...cqs(6)],
      cqAnswerCount: null,
    });
    expect(short.problems).toEqual([
      { code: 'MCQ_SHORT', by: 5 },
      { code: 'CQ_SHORT', by: 10 },
    ]);
    expect(short.ready).toBe(false);
    const over = paperCheck({
      parts: NCTB,
      covered: ['CQ', 'MCQ'],
      items: [...mcqs(31), ...cqs(8)],
      cqAnswerCount: null,
    });
    expect(over.problems).toEqual([
      { code: 'MCQ_OVER', by: 1 },
      { code: 'CQ_OVER', by: 10 },
    ]);
  });

  it('an MCQ worth two counts two', () => {
    const check = paperCheck({
      parts: NCTB,
      covered: ['MCQ'],
      items: mcqs(15, 2),
      cqAnswerCount: null,
    });
    expect(check.mcq).toEqual({ target: 30, count: 15, total: 30 });
    expect(check.ready).toBe(true);
  });

  it('"answer any K": the CQs carry the same marks, and K of them make the part', () => {
    const uneven = paperCheck({
      parts: NCTB,
      covered: ['CQ'],
      items: [...cqs(7), { section: 'CQ', marks: 5 }],
      cqAnswerCount: 7,
    });
    expect(codes(uneven)).toEqual(['CQ_UNEVEN']);
    expect(uneven.cq.total).toBeNull();
    const tooFew = paperCheck({
      parts: NCTB,
      covered: ['CQ'],
      items: cqs(5),
      cqAnswerCount: 7,
    });
    expect(tooFew.problems).toEqual([{ code: 'CQ_CHOICE_TOO_MANY', by: 2 }]);
    // Uneven marks are fine when every question is answered: their sum is the total.
    const all = paperCheck({
      parts: [{ key: 'WRITTEN', kind: 'WRITTEN', fullMarks: 25 }],
      covered: ['WRITTEN'],
      items: [...cqs(1, 10), ...cqs(1, 15)],
      cqAnswerCount: null,
    });
    expect(all.ready).toBe(true);
    expect(all.cq).toEqual({ target: 25, count: 2, answerCount: 2, total: 25 });
  });

  it('a CQ carries its parts’ marks: the print shows the parts, so the item may not differ', () => {
    const check = paperCheck({
      parts: NCTB,
      covered: ['CQ'],
      items: [
        ...cqs(6).map((c) => ({ ...c, partsMarks: 10 })),
        { section: 'CQ', marks: 10, partsMarks: 12 },
        { section: 'CQ', marks: 10, partsMarks: 8 },
      ],
      cqAnswerCount: 7,
    });
    expect(check.problems).toEqual([{ code: 'CQ_MARKS_NOT_PARTS', by: 2 }]);
    expect(check.ready).toBe(false);
    // An MCQ's marks may differ from its one; an item with no parts to read is not flagged.
    const free = paperCheck({
      parts: NCTB,
      covered: ['CQ', 'MCQ'],
      items: [
        ...mcqs(15, 2).map((m) => ({ ...m, partsMarks: null })),
        ...cqs(7).map((c) => ({ ...c, partsMarks: 10 })),
      ],
      cqAnswerCount: null,
    });
    expect(free.ready).toBe(true);
  });

  it('a paper covers only some parts: 1st paper of a two-paper subject (P2-2.14)', () => {
    const parts: PaperPartRef[] = [
      { key: 'P1_CQ', kind: 'CQ', fullMarks: 70 },
      { key: 'P1_MCQ', kind: 'MCQ', fullMarks: 30 },
      { key: 'P2_CQ', kind: 'CQ', fullMarks: 70 },
      { key: 'P2_MCQ', kind: 'MCQ', fullMarks: 30 },
      { key: 'PRACTICAL', kind: 'PRACTICAL', fullMarks: 25 },
    ];
    expect(paperParts(parts).map((p) => p.key)).toEqual(['P1_CQ', 'P1_MCQ', 'P2_CQ', 'P2_MCQ']);
    const check = paperCheck({
      parts,
      covered: ['P1_CQ', 'P1_MCQ'],
      items: [...mcqs(30), ...cqs(7)],
      cqAnswerCount: null,
    });
    expect(check.ready).toBe(true);
    expect(check.mcq.target).toBe(30);
    expect(check.cq.target).toBe(70);
  });

  it('a part gone, no part, an empty paper and a section with no part are problems', () => {
    expect(
      codes(paperCheck({ parts: NCTB, covered: ['GONE'], items: [], cqAnswerCount: null })),
    ).toEqual(['PART_GONE', 'NO_PARTS', 'EMPTY']);
    // A practical part cannot be covered by a paper.
    expect(
      codes(
        paperCheck({
          parts: [{ key: 'PRACTICAL', kind: 'PRACTICAL', fullMarks: 25 }],
          covered: ['PRACTICAL'],
          items: mcqs(1),
          cqAnswerCount: null,
        }),
      ),
    ).toEqual(['PART_GONE', 'NO_PARTS', 'MCQ_NOT_COVERED']);
    expect(
      codes(
        paperCheck({
          parts: NCTB,
          covered: ['MCQ'],
          items: [...mcqs(30), ...cqs(1)],
          cqAnswerCount: null,
        }),
      ),
    ).toEqual(['CQ_NOT_COVERED']);
  });
});

describe('the sets (P2-2.16)', () => {
  const paper: McqForSet[] = Array.from({ length: 30 }, (_, i) => ({
    id: `q${i + 1}`,
    answer: i % 4,
  }));

  it('every question exactly once, and the key right after the options move', () => {
    for (const seed of ['a', 'paper-1:2', 'অর্ধবার্ষিক', '']) {
      const set = shuffleMcqSet(paper, seed);
      expect([...set.order].sort()).toEqual(paper.map((q) => q.id).sort());
      expect(set.optionOrders).toHaveLength(paper.length);
      for (const [i, id] of set.order.entries()) {
        const q = paper.find((x) => x.id === id)!;
        const options = set.optionOrders[i]!;
        expect([...options].sort()).toEqual([0, 1, 2, 3]);
        // The printed place of the key holds the option that was right as written.
        expect(options[set.answers[i]!]).toBe(q.answer);
      }
    }
  });

  it('the same seed gives the same set; another seed another', () => {
    expect(shuffleMcqSet(paper, 'seed-1')).toEqual(shuffleMcqSet(paper, 'seed-1'));
    expect(shuffleMcqSet(paper, 'seed-1').order).not.toEqual(shuffleMcqSet(paper, 'seed-2').order);
  });

  it('set ক keeps the builder’s order; খ গ ঘ are shuffled and differ', () => {
    const sets = paperSets(paper, 4, 'paper-7');
    expect(sets.map((s) => s.setCode)).toEqual([...PAPER_SET_CODES]);
    expect(sets[0]).toEqual({
      setCode: 'ক',
      seed: null,
      order: paper.map((q) => q.id),
      optionOrders: paper.map(() => [0, 1, 2, 3]),
      answers: paper.map((q) => q.answer),
    });
    for (const s of sets.slice(1)) {
      expect(s.seed).toBe(`paper-7:${s.setCode}`);
      expect(s).toMatchObject(shuffleMcqSet(paper, `paper-7:${s.setCode}`));
    }
    const orders = new Set(sets.map((s) => s.order.join()));
    expect(orders.size).toBe(4);
    expect(paperSets(paper, 2, 'x').map((s) => s.setCode)).toEqual(['ক', 'খ']);
    // No MCQ: set ক alone, however many were asked for.
    expect(paperSets([], 4, 'x').map((s) => s.setCode)).toEqual(['ক']);
  });

  it('a multiple-completion MCQ keeps its statements in order; only the options move', () => {
    const q = {
      stem: 'নিচের তথ্যগুলো লক্ষ করো:',
      statements: ['পানি তরল', 'বরফ কঠিন', 'বাষ্প গ্যাস'],
      options: ['i ও ii', 'i ও iii', 'ii ও iii', 'i, ii ও iii'],
      answer: 3,
    };
    const printed = mcqInSet(q, [2, 3, 0, 1]);
    expect(printed.statements).toEqual(q.statements);
    expect(printed.options).toEqual(['ii ও iii', 'i, ii ও iii', 'i ও ii', 'i ও iii']);
    expect(printed.options[printed.answer]).toBe('i, ii ও iii');
    expect(q.options[0]).toBe('i ও ii');
  });
});

describe('the print and the schemas', () => {
  it('a paper’s time in its own language', () => {
    expect(formatPaperMinutes(150, 'bn')).toBe('২ ঘণ্টা ৩০ মিনিট');
    expect(formatPaperMinutes(30, 'bn')).toBe('৩০ মিনিট');
    expect(formatPaperMinutes(60, 'en')).toBe('1 hour');
    expect(formatPaperMinutes(125, 'en')).toBe('2 hours 5 minutes');
  });

  it('a new paper’s details; the parts default to all', () => {
    const paper = createQuestionPaperSchema.parse({ title: '  বার্ষিক পরীক্ষা — গণিত ' });
    expect(paper).toEqual({
      title: 'বার্ষিক পরীক্ষা — গণিত',
      language: 'bn',
      mcqMinutes: null,
      cqMinutes: null,
      instructions: null,
      cqAnswerCount: null,
      setCount: 4,
      coveredParts: undefined,
    });
    expect(createQuestionPaperSchema.safeParse({ title: 'x', setCount: 5 }).success).toBe(false);
    expect(createQuestionPaperSchema.safeParse({ title: 'a\u202eb' }).success).toBe(false);
    expect(
      updateQuestionPaperSchema.safeParse({ title: 'x', version: 1, coveredParts: ['CQ', 'CQ'] })
        .success,
    ).toBe(false);
    expect(updateQuestionPaperSchema.safeParse({ title: 'x', coveredParts: ['CQ'] }).success).toBe(
      false,
    );
  });

  it('items: each question once, marks 1 to 100; a draw and an unlock reason', () => {
    const id = '01900000-0000-7000-8000-000000000001';
    expect(
      saveQuestionPaperItemsSchema.safeParse({ version: 1, items: [{ questionId: id, marks: 1 }] })
        .success,
    ).toBe(true);
    expect(
      saveQuestionPaperItemsSchema.safeParse({
        version: 1,
        items: [
          { questionId: id, marks: 1 },
          { questionId: id.toUpperCase(), marks: 1 },
        ],
      }).success,
    ).toBe(false);
    expect(
      saveQuestionPaperItemsSchema.safeParse({ version: 1, items: [{ questionId: id, marks: 0 }] })
        .success,
    ).toBe(false);
    expect(drawQuestionsSchema.parse({ kind: 'MCQ', count: 5 })).toEqual({
      kind: 'MCQ',
      count: 5,
      chapterIds: [],
      exclude: [],
    });
    expect(unlockQuestionPaperSchema.safeParse({ reason: '   ' }).success).toBe(false);
  });
});
