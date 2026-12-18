/**
 * Question papers (phase 2 item 2b, exam tools part 1; docs/plans/phase2.md → Item 2 → 2b): a
 * paper built from the question bank for one exam subject, its marks check against the exam
 * subject's parts (P2-2.14, P2-2.15), its MCQ sets ক–ঘ (P2-2.16), the lock (P2-2.17, P2-2.18) and the
 * print (P2-2.20). Its request schemas: question-papers-schema.ts.
 */

import type { IsoDate } from './dates.js';
import type { ComponentKind, ExamKind, ExamStatus } from './exams.js';
import { formatCount } from './format.js';
import type {
  CqPart,
  CqTemplate,
  QuestionDifficulty,
  QuestionKind,
  QuestionLanguage,
  QuestionPersonRef,
  QuestionPictureRef,
} from './question-bank.js';

export const QUESTION_PAPER_STATUSES = ['DRAFT', 'LOCKED'] as const;
export type QuestionPaperStatus = (typeof QUESTION_PAPER_STATUSES)[number];

/** The language a paper's own words print in (its questions keep theirs). */
export const QUESTION_PAPER_LANGUAGES = ['bn', 'en'] as const;
export type QuestionPaperLanguage = (typeof QUESTION_PAPER_LANGUAGES)[number];

/** The MCQ sets, as NCTB and the OMR sheet's set bubbles name them (ET-3). */
export const PAPER_SET_CODES = ['ক', 'খ', 'গ', 'ঘ'] as const;
export type PaperSetCode = (typeof PAPER_SET_CODES)[number];

/** The limits the schemas, the builder and the database CHECKs share. */
export const QUESTION_PAPER_LIMITS = {
  title: 200,
  instructions: 2000,
  minutes: 600,
  items: 200,
  itemMarks: 100,
  answerCount: 100,
  coveredParts: 20,
  partKey: 40,
  draw: 100,
  unlockReason: 500,
} as const;

/**
 * Which section of a paper counts against a part of each kind (P2-2.14): MCQs against MCQ parts,
 * creative questions against CQ and WRITTEN parts; practical, oral and other parts are not on paper.
 */
export const PAPER_SECTION_OF_PART: Readonly<Record<ComponentKind, QuestionKind | null>> = {
  MCQ: 'MCQ',
  CQ: 'CQ',
  WRITTEN: 'CQ',
  PRACTICAL: null,
  ORAL: null,
  OTHER: null,
};

/** An exam subject's part as the check reads it. */
export interface PaperPartRef {
  key: string;
  kind: ComponentKind;
  fullMarks: number;
}

/** An exam subject's part as the builder shows it. */
export interface PaperPartView extends PaperPartRef {
  nameBn: string;
  nameEn: string;
}

/** Why a paper does not fit its parts yet (each blocks the lock). */
export type PaperProblemCode =
  /** No question yet. */
  | 'EMPTY'
  /** It covers no part a paper can hold (or none of the exam subject's parts any more). */
  | 'NO_PARTS'
  /** A part it covers is no longer one of the exam subject's (`key`). */
  | 'PART_GONE'
  /** `by` more MCQ marks are needed (one-mark MCQs: that many more). */
  | 'MCQ_SHORT'
  /** `by` MCQ marks too many. */
  | 'MCQ_OVER'
  /** MCQs, but no MCQ part covered. */
  | 'MCQ_NOT_COVERED'
  /** `by` more CQ marks are needed (with the choice rule). */
  | 'CQ_SHORT'
  /** `by` CQ marks too many. */
  | 'CQ_OVER'
  /** CQs, but no CQ or written part covered. */
  | 'CQ_NOT_COVERED'
  /** "Answer any K": the CQs carry different marks, so the answered total is not one number. */
  | 'CQ_UNEVEN'
  /** "Answer any K" with fewer than K CQs (`by`: how many more). */
  | 'CQ_CHOICE_TOO_MANY'
  /**
   * `by` CQs carry marks other than their parts' sum: the print shows each part's marks, so the
   * question's must add up to what the paper counts.
   */
  | 'CQ_MARKS_NOT_PARTS';

export interface PaperProblem {
  code: PaperProblemCode;
  /** The marks or questions short or over (always positive). */
  by?: number;
  /** PART_GONE: the part's key. */
  key?: string;
}

/** The paper against its parts (P2-2.15): the totals and what is missing. */
export interface PaperCheck {
  mcq: {
    /** The covered MCQ parts' full marks. */
    target: number;
    count: number;
    /** The MCQs' marks. */
    total: number;
  };
  cq: {
    /** The covered CQ and written parts' full marks. */
    target: number;
    count: number;
    /** How many a student answers: K of "any K", else all of them. */
    answerCount: number;
    /** What a student's answers add up to; null when uneven marks make it no one number. */
    total: number | null;
  };
  problems: PaperProblem[];
  /** No problem: the paper may be locked. */
  ready: boolean;
}

/** The parts a paper can cover (MCQ, CQ, WRITTEN), in the exam subject's order. */
export function paperParts<T extends PaperPartRef>(parts: readonly T[]): T[] {
  return parts.filter((p) => PAPER_SECTION_OF_PART[p.kind] !== null);
}

/**
 * The marks check (P2-2.15): MCQ marks equal the covered MCQ parts' full marks; the CQs a student
 * answers ("any K", else all) add up to the covered CQ and written parts' (with "any K" every CQ
 * carries the same marks, so every choice adds up the same); each CQ carries its parts' sum, as
 * the print shows them. Pure: the builder shows it live, the API decides the lock and the print
 * with it.
 */
export function paperCheck(input: {
  /** Every part of the exam subject. */
  parts: readonly PaperPartRef[];
  /** The keys the paper covers. */
  covered: readonly string[];
  /** `partsMarks`: a CQ's parts' sum (null or left out: not checked). */
  items: readonly { section: QuestionKind; marks: number; partsMarks?: number | null }[];
  /** "Answer any K"; null: every CQ. */
  cqAnswerCount: number | null;
}): PaperCheck {
  const problems: PaperProblem[] = [];
  const byKey = new Map(input.parts.map((p) => [p.key, p]));
  const covered: PaperPartRef[] = [];
  for (const key of input.covered) {
    const part = byKey.get(key);
    if (!part || PAPER_SECTION_OF_PART[part.kind] === null)
      problems.push({ code: 'PART_GONE', key });
    else covered.push(part);
  }
  if (covered.length === 0) problems.push({ code: 'NO_PARTS' });
  const target = (section: QuestionKind) =>
    covered
      .filter((p) => PAPER_SECTION_OF_PART[p.kind] === section)
      .reduce((sum, p) => sum + p.fullMarks, 0);
  const mcqs = input.items.filter((i) => i.section === 'MCQ');
  const cqs = input.items.filter((i) => i.section === 'CQ');
  if (input.items.length === 0) problems.push({ code: 'EMPTY' });

  const mcq = { target: target('MCQ'), count: mcqs.length, total: sum(mcqs.map((i) => i.marks)) };
  const mcqCovered = covered.some((p) => PAPER_SECTION_OF_PART[p.kind] === 'MCQ');
  if (mcqs.length > 0 && !mcqCovered) problems.push({ code: 'MCQ_NOT_COVERED' });
  if (mcqCovered && mcq.total < mcq.target) {
    problems.push({ code: 'MCQ_SHORT', by: mcq.target - mcq.total });
  }
  if (mcqCovered && mcq.total > mcq.target) {
    problems.push({ code: 'MCQ_OVER', by: mcq.total - mcq.target });
  }

  const answerCount = input.cqAnswerCount ?? cqs.length;
  const cqTarget = target('CQ');
  const cqCovered = covered.some((p) => PAPER_SECTION_OF_PART[p.kind] === 'CQ');
  let cqTotal: number | null = sum(cqs.map((i) => i.marks));
  if (input.cqAnswerCount !== null && cqs.length > 0) {
    const marks = new Set(cqs.map((i) => i.marks));
    if (input.cqAnswerCount > cqs.length) {
      problems.push({ code: 'CQ_CHOICE_TOO_MANY', by: input.cqAnswerCount - cqs.length });
      cqTotal = null;
    } else if (marks.size > 1) {
      problems.push({ code: 'CQ_UNEVEN' });
      cqTotal = null;
    } else {
      cqTotal = input.cqAnswerCount * cqs[0]!.marks;
    }
  }
  if (cqs.length > 0 && !cqCovered) problems.push({ code: 'CQ_NOT_COVERED' });
  if (cqCovered && cqTotal !== null && cqTotal < cqTarget) {
    problems.push({ code: 'CQ_SHORT', by: cqTarget - cqTotal });
  }
  if (cqCovered && cqTotal !== null && cqTotal > cqTarget) {
    problems.push({ code: 'CQ_OVER', by: cqTotal - cqTarget });
  }
  const notParts = cqs.filter((i) => i.partsMarks != null && i.partsMarks !== i.marks).length;
  if (notParts > 0) problems.push({ code: 'CQ_MARKS_NOT_PARTS', by: notParts });
  return {
    mcq,
    cq: { target: cqTarget, count: cqs.length, answerCount, total: cqTotal },
    problems,
    ready: problems.length === 0,
  };
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

// ─────────────────────────── Sets (P2-2.16) ───────────────────────────

/** A paper's MCQ as the shuffle reads it: its item and its right option (0–3, as written). */
export interface McqForSet {
  id: string;
  answer: number;
}

/** One set's order: what question_paper_sets keeps. */
export interface PaperSetLayout {
  setCode: PaperSetCode;
  /** The shuffle's seed (null: set ক, the builder's own order). */
  seed: string | null;
  /** The MCQ items' ids in this set's order. */
  order: string[];
  /**
   * Per position, the options as printed: `optionOrders[i][k]` is the option (as written) printed
   * in place k.
   */
  optionOrders: number[][];
  /** Per position, the right option's printed place (0–3): the set's answer key. */
  answers: number[];
}

/** FNV-1a over the seed's UTF-16 units: a 32-bit start for the generator. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small deterministic generator in [0, 1). */
function generator(seed: string): () => number {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with the given generator: a new array, the input untouched. */
function shuffled<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const OPTION_PLACES: readonly number[] = [0, 1, 2, 3];

/**
 * One set's MCQs shuffled from a seed (P2-2.16): the questions' order and each one's four options,
 * with the key after the shuffle. The same seed always gives the same set. Only the options move:
 * a multiple-completion's statements are not the shuffle's (they print in their own order).
 */
export function shuffleMcqSet(
  mcqs: readonly McqForSet[],
  seed: string,
): Pick<PaperSetLayout, 'order' | 'optionOrders' | 'answers'> {
  const random = generator(seed);
  const order = shuffled(mcqs, random);
  const optionOrders = order.map(() => shuffled(OPTION_PLACES, random));
  return {
    order: order.map((q) => q.id),
    optionOrders,
    answers: order.map((q, i) => optionOrders[i]!.indexOf(q.answer)),
  };
}

/**
 * A paper's sets (P2-2.16): set ক in the builder's order with the options as written, and up to
 * three more shuffled, each from `${seed}:${code}`. A paper without MCQs has set ক only.
 */
export function paperSets(
  mcqs: readonly McqForSet[],
  count: number,
  seed: string,
): PaperSetLayout[] {
  const sets = mcqs.length === 0 ? 1 : Math.min(Math.max(count, 1), PAPER_SET_CODES.length);
  return PAPER_SET_CODES.slice(0, sets).map((setCode, i) =>
    i === 0
      ? {
          setCode,
          seed: null,
          order: mcqs.map((q) => q.id),
          optionOrders: mcqs.map(() => [...OPTION_PLACES]),
          answers: mcqs.map((q) => q.answer),
        }
      : { setCode, seed: `${seed}:${setCode}`, ...shuffleMcqSet(mcqs, `${seed}:${setCode}`) },
  );
}

/**
 * An MCQ as a set prints it: its options in the set's order and the right one's new place. Its
 * statements (multiple completion) stay as written.
 */
export function mcqInSet<
  Q extends { options: readonly string[]; answer: number; statements: readonly string[] | null },
>(q: Q, optionOrder: readonly number[]): Q & { options: string[]; answer: number } {
  return {
    ...q,
    options: optionOrder.map((k) => q.options[k]!),
    answer: optionOrder.indexOf(q.answer),
  };
}

// ─────────────────────────── Views ───────────────────────────

/** A paper in a list. */
export interface QuestionPaperSummary {
  id: string;
  examId: string;
  examSubjectId: string;
  title: string;
  status: QuestionPaperStatus;
  /** The part keys it covers. */
  coveredParts: string[];
  mcqCount: number;
  cqCount: number;
  lockedAt: string | null;
  lockedBy: QuestionPersonRef | null;
  createdBy: QuestionPersonRef;
  updatedAt: string;
  version: number;
}

/** The exam subject a paper is for, as its screens head it. */
export interface PaperExamSubject {
  id: string;
  exam: {
    id: string;
    nameBn: string;
    nameEn: string;
    kind: ExamKind;
    startsOn: IsoDate;
    endsOn: IsoDate;
    status: ExamStatus;
  };
  classLevel: { id: string; nameBn: string; nameEn: string };
  subject: { id: string; code: string; nameBn: string; nameEn: string };
  /** Its parts a paper can cover (MCQ, CQ, WRITTEN), in order. */
  parts: PaperPartView[];
}

/** What the caller may do with a paper (the API decides again on each request). */
export interface QuestionPaperActions {
  edit: boolean;
  lock: boolean;
  unlock: boolean;
  print: boolean;
  delete: boolean;
}

/** GET /exams/:id/subjects/:examSubjectId/papers. */
export interface QuestionPaperList {
  examSubject: PaperExamSubject;
  papers: QuestionPaperSummary[];
  /** The caller may add a paper (the exam is not archived and has parts a paper can cover). */
  canCreate: boolean;
}

/** A paper's question: the bank's (a draft) or as it was locked. */
export interface PaperQuestion {
  id: string;
  chapterId: string | null;
  kind: QuestionKind;
  language: QuestionLanguage;
  stem: string;
  statements: string[] | null;
  options: string[] | null;
  answer: number | null;
  cqTemplate: CqTemplate | null;
  parts: CqPart[] | null;
  /** MCQ 1, CQ its parts' sum (the bank's). */
  marks: number;
  difficulty: QuestionDifficulty;
  picture: QuestionPictureRef | null;
  /** Archived in the bank since it was added. */
  archived: boolean;
  version: number;
}

export interface QuestionPaperItemView {
  id: string;
  section: QuestionKind;
  marks: number;
  question: PaperQuestion;
}

/** GET (and every write of) /exams/:id/subjects/:examSubjectId/papers/:paperId. */
export interface QuestionPaperView extends QuestionPaperSummary {
  language: QuestionPaperLanguage;
  mcqMinutes: number | null;
  cqMinutes: number | null;
  instructions: string | null;
  cqAnswerCount: number | null;
  setCount: number;
  examSubject: PaperExamSubject;
  /** In paper order: every MCQ, then every CQ. */
  items: QuestionPaperItemView[];
  check: PaperCheck;
  /** The locked paper's sets; none while a draft. */
  sets: PaperSetCode[];
  /**
   * The questions as the caller saw them (each one's id, version, marks and picture),
   * fingerprinted: a lock sends it back with the paper's version, so the head locks what they
   * reviewed (P2-2.17).
   */
  questionsVersion: string;
  /**
   * A lock now would make the last lock's sets again: its MCQs are the ones that seed was drawn
   * for (P2-2.18). The head may ask for new sets instead (`newSets`).
   */
  keepsSets: boolean;
  can: QuestionPaperActions;
}

/** POST …/papers/:paperId/draw: questions picked at random (nothing saved). */
export interface DrawnQuestions {
  questions: PaperQuestion[];
  /** How many could have been drawn (the filters, less those excluded). */
  available: number;
}

/** GET /exams/papers: the tab's list, an exam at a time. */
export interface QuestionPaperOverview {
  exams: {
    id: string;
    nameBn: string;
    nameEn: string;
    kind: ExamKind;
    startsOn: IsoDate;
    endsOn: IsoDate;
    status: ExamStatus;
    classes: {
      id: string;
      nameBn: string;
      nameEn: string;
      subjects: {
        examSubjectId: string;
        subject: { id: string; code: string; nameBn: string; nameEn: string };
        parts: PaperPartView[];
        papers: Pick<QuestionPaperSummary, 'id' | 'title' | 'status' | 'lockedAt'>[];
      }[];
    }[];
  }[];
}

/** One MCQ as a set prints it. */
export interface PrintedMcq {
  number: number;
  language: QuestionLanguage;
  stem: string;
  statements: string[] | null;
  /** In the set's order. */
  options: string[];
  marks: number;
  picture: QuestionPictureRef | null;
  itemId: string;
}

export interface PrintedCq {
  number: number;
  language: QuestionLanguage;
  stem: string;
  parts: CqPart[];
  marks: number;
  picture: QuestionPictureRef | null;
  itemId: string;
}

/** GET …/papers/:paperId/print?set=: a locked paper as one set prints (P2-2.20), audited. */
export interface QuestionPaperPrint {
  paperId: string;
  title: string;
  language: QuestionPaperLanguage;
  setCode: PaperSetCode;
  /** The sets the paper has (the print page's picker). */
  sets: PaperSetCode[];
  version: number;
  lockedAt: string;
  institute: {
    nameBn: string | null;
    nameEn: string | null;
    addressBn: string | null;
    addressEn: string | null;
    eiin: string | null;
    /** The logo's file (GET /institute/profile/logo), null without one. */
    logoFileId: string | null;
  };
  exam: { nameBn: string; nameEn: string; academicYear: string };
  classLevel: { nameBn: string; nameEn: string };
  subject: { code: string; nameBn: string; nameEn: string };
  mcq: { minutes: number | null; fullMarks: number; questions: PrintedMcq[] };
  cq: {
    minutes: number | null;
    fullMarks: number;
    answerCount: number;
    questions: PrintedCq[];
  };
  instructions: string | null;
  /** The set's key: per MCQ number, the right option's printed place (0–3). */
  key: { number: number; answer: number; language: QuestionLanguage }[];
}

// ─────────────────────────── The print's words ───────────────────────────

/** A paper's own words, in its language (not the screen's: an English version's paper prints in English). */
export const PAPER_PRINT_WORDS: Readonly<
  Record<
    QuestionPaperLanguage,
    {
      set: string;
      time: string;
      fullMarks: string;
      subject: string;
      class: string;
      mcq: string;
      cq: string;
      key: string;
      answerAll: string;
      answerAny: (k: string, n: string) => string;
      rightMargin: string;
    }
  >
> = {
  bn: {
    set: 'সেট',
    time: 'সময়',
    fullMarks: 'পূর্ণমান',
    subject: 'বিষয়',
    class: 'শ্রেণি',
    mcq: 'বহুনির্বাচনি অভীক্ষা',
    cq: 'সৃজনশীল প্রশ্ন',
    key: 'উত্তরমালা',
    answerAll: 'সকল প্রশ্নের উত্তর দিতে হবে।',
    answerAny: (k, n) => `যেকোনো ${k}টি প্রশ্নের উত্তর দাও (মোট ${n}টি)।`,
    rightMargin: 'ডান পাশের সংখ্যা প্রশ্নের পূর্ণমান জ্ঞাপক।',
  },
  en: {
    set: 'Set',
    time: 'Time',
    fullMarks: 'Full marks',
    subject: 'Subject',
    class: 'Class',
    mcq: 'Multiple choice questions',
    cq: 'Creative questions',
    key: 'Answer key',
    answerAll: 'Answer all the questions.',
    answerAny: (k, n) => `Answer any ${k} of the ${n} questions.`,
    rightMargin: 'The figures in the right margin indicate full marks.',
  },
};

/** "২ ঘণ্টা ৩০ মিনিট" / "2 hours 30 minutes": a paper's time in its language. */
export function formatPaperMinutes(minutes: number, language: QuestionPaperLanguage): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const n = (x: number) => formatCount(x, language);
  if (language === 'bn') {
    return [h > 0 ? `${n(h)} ঘণ্টা` : '', m > 0 ? `${n(m)} মিনিট` : ''].filter(Boolean).join(' ');
  }
  return [
    h > 0 ? `${h} hour${h === 1 ? '' : 's'}` : '',
    m > 0 ? `${m} minute${m === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}
