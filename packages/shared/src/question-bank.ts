/**
 * The question bank (phase 2 item 2a, exam tools part 1; docs/plans/phase2.md → Item 2,
 * docs/plans/exam-tools.md part 1): a subject's MCQ and creative questions, grouped by chapter,
 * which 2b's paper builder picks from. Its request schemas: question-bank-schema.ts (apart, so the
 * browser loads no zod).
 */

import { toAsciiDigits, toBanglaDigits } from './digits.js';
import { formatCount } from './format.js';

export const QUESTION_KINDS = ['MCQ', 'CQ'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const QUESTION_DIFFICULTIES = ['EASY', 'MEDIUM', 'HARD'] as const;
export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number];

/** A question's language (P2-2.6): Arabic (a madrasa's kitab) shows right-to-left. */
export const QUESTION_LANGUAGES = ['bn', 'en', 'ar'] as const;
export type QuestionLanguage = (typeof QUESTION_LANGUAGES)[number];

/** The direction a question's text is written in. */
export const questionDir = (language: QuestionLanguage): 'rtl' | 'ltr' =>
  language === 'ar' ? 'rtl' : 'ltr';

/**
 * A creative question's shape, chosen per question (ET-2, P2-2.5): FOUR_LEVELS, NCTB's four parts
 * of 1-2-3-4 marks at the four levels, or FREE parts with their own marks. Never by institute type
 * (CLAUDE.md rule 2: the key names the shape, not an institute type).
 */
export const CQ_TEMPLATES = ['FOUR_LEVELS', 'FREE'] as const;
export type CqTemplate = (typeof CQ_TEMPLATES)[number];

/** NCTB's levels, in the order of its four parts. */
export const CQ_LEVELS = ['KNOWLEDGE', 'COMPREHENSION', 'APPLICATION', 'HIGHER'] as const;
export type CqLevel = (typeof CQ_LEVELS)[number];

/** NCTB's parts: knowledge 1, comprehension 2, application 3, higher ability 4. */
export const CQ_LEVEL_MARKS = [1, 2, 3, 4] as const;

/** The limits the schemas, the editor and the database CHECKs share. */
export const QUESTION_LIMITS = {
  stem: 4000,
  option: 500,
  statement: 500,
  part: 1000,
  explanation: 2000,
  chapterName: 100,
  chapters: 100,
  tag: 40,
  tags: 10,
  search: 100,
  mcqOptions: 4,
  statementsMin: 2,
  statementsMax: 5,
  freePartsMax: 10,
  partMarksMin: 1,
  partMarksMax: 20,
} as const;

/** Questions per page of the list. */
export const QUESTION_PAGE_SIZE = 50;

/** A creative question's part: its text and marks (an NCTB part's level is its position). */
export interface CqPart {
  text: string;
  marks: number;
}

/** A question's picture (a diagram), never its bytes: GET /question-bank/questions/:id/picture. */
export interface QuestionPictureRef {
  /** The stored file's id: also the web's cache key (a replaced picture has a new id). */
  id: string;
  width: number;
  height: number;
}

export interface QuestionPersonRef {
  id: string;
  name: string;
  nameBn: string | null;
}

/** A question as the API returns it. */
export interface QuestionView {
  id: string;
  subjectId: string;
  /** Null: not in a chapter yet (P2-2.7). */
  chapterId: string | null;
  kind: QuestionKind;
  language: QuestionLanguage;
  /** The MCQ's question, or the CQ's stimulus (উদ্দীপক). Plain text with line breaks. */
  stem: string;
  /** MCQ multiple-completion: the numbered statements (i, ii, iii) before the options; else null. */
  statements: string[] | null;
  /** MCQ: the four options (ক খ গ ঘ); CQ: null. */
  options: string[] | null;
  /** MCQ: the right option, 0–3; CQ: null. */
  answer: number | null;
  explanation: string | null;
  /** CQ only. */
  cqTemplate: CqTemplate | null;
  /** CQ: its parts in order; MCQ: null. */
  parts: CqPart[] | null;
  /** MCQ 1; CQ the sum of its parts. */
  marks: number;
  picture: QuestionPictureRef | null;
  difficulty: QuestionDifficulty;
  tags: string[];
  createdBy: QuestionPersonRef;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** Sent back with an edit: an edit from an older copy is refused (409 STALE, P2-2.2). */
  version: number;
}

/** GET /question-bank/questions. */
export interface QuestionList {
  questions: QuestionView[];
  /** Questions matching the filters, on every page. */
  total: number;
  page: number;
  pageSize: number;
}

export interface QuestionChapterView {
  id: string;
  name: string;
  sortOrder: number;
  /** Its questions that are not archived. */
  questionCount: number;
}

/** GET (and PUT) /question-bank/chapters?subjectId=. */
export interface QuestionChapters {
  subjectId: string;
  chapters: QuestionChapterView[];
  /** The subject's questions in no chapter (not archived). */
  unchaptered: number;
  /**
   * The list as it is (its ids, names and order, fingerprinted): a PUT sends back the one it
   * started from, and a list changed meanwhile is refused (409 STALE), so no save drops another
   * teacher's chapter or brings back an old name (review of #161).
   */
  version: string;
}

export interface QuestionBankSubject {
  id: string;
  code: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
  /** Its questions that are not archived. */
  questionCount: number;
}

export interface QuestionBankClass {
  id: string;
  nameBn: string;
  nameEn: string;
  nameAr: string | null;
  subjects: QuestionBankSubject[];
}

/**
 * GET /question-bank/subjects: the classes and subjects the caller writes questions for (OWNER and
 * ADMIN every active subject; a teacher those they teach this year, P2-2.1), in the classes' order.
 */
export interface QuestionBankSubjects {
  classes: QuestionBankClass[];
}

/** A question's marks: one for an MCQ, its parts' sum for a CQ. */
export function questionMarks(q: { kind: QuestionKind; parts: readonly CqPart[] | null }): number {
  return q.kind === 'MCQ' ? 1 : (q.parts ?? []).reduce((sum, p) => sum + p.marks, 0);
}

/** An NCTB part's level by its position (0–3); free parts have none. */
export function cqPartLevel(template: CqTemplate | null, index: number): CqLevel | null {
  return template === 'FOUR_LEVELS' ? (CQ_LEVELS[index] ?? null) : null;
}

/** The empty parts a new CQ of a template starts with. */
export function newCqParts(template: CqTemplate): CqPart[] {
  return template === 'FOUR_LEVELS'
    ? CQ_LEVEL_MARKS.map((marks) => ({ text: '', marks }))
    : [{ text: '', marks: 5 }];
}

/** MCQ options' labels, as printed: ক খ গ ঘ in Bangla, a b c d in English, أ ب ج د in Arabic. */
export const MCQ_OPTION_LABELS: Readonly<Record<QuestionLanguage, readonly string[]>> = {
  bn: ['ক', 'খ', 'গ', 'ঘ'],
  en: ['a', 'b', 'c', 'd'],
  ar: ['أ', 'ب', 'ج', 'د'],
};

/** A CQ's parts' labels (ক খ গ ঘ …), up to the ten free parts. */
export const CQ_PART_LABELS: Readonly<Record<QuestionLanguage, readonly string[]>> = {
  bn: ['ক', 'খ', 'গ', 'ঘ', 'ঙ', 'চ', 'ছ', 'জ', 'ঝ', 'ঞ'],
  en: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'],
  ar: ['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح', 'ط', 'ي'],
};

/** The multiple-completion statements' numbers, as NCTB prints them in every version. */
export const MCQ_STATEMENT_LABELS = ['i', 'ii', 'iii', 'iv', 'v'] as const;

/** The line printed after a multiple-completion MCQ's statements, before its options. */
export const MCQ_STATEMENTS_PROMPT: Readonly<Record<QuestionLanguage, string>> = {
  bn: 'নিচের কোনটি সঠিক?',
  en: 'Which of the following is correct?',
  ar: 'أيٌّ ممّا يلي صحيح؟',
};

/** A number in a question's own text (its marks, its place): Bangla digits for Bangla. */
export const formatQuestionNumber = (n: number, language: QuestionLanguage): string =>
  formatCount(n, language === 'bn' ? 'bn' : 'en');

/**
 * A tag as stored: ASCII digits (a Bangla keyboard's too, so "ঢা. বো. ২০২৩" and "ঢা. বো. 2023" are
 * one tag; review of #161), trimmed, inner spaces made one. Tags are free text (P2-2.9), the board
 * exam year among them. Shown with `questionTagLabel`.
 */
export const normalizeQuestionTag = (tag: string): string =>
  toAsciiDigits(tag).trim().replace(/\s+/gu, ' ');

/** A stored tag as the UI shows it: Bangla digits in the Bangla UI (CLAUDE.md digits). */
export const questionTagLabel = (tag: string, locale: 'bn' | 'en'): string =>
  locale === 'bn' ? toBanglaDigits(tag) : tag;

/**
 * Tags typed in one box, separated by commas (an Arabic or Bangla comma too): normalised, the
 * empty ones dropped, each once.
 */
export function parseQuestionTags(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.split(/[,،]/u)) {
    const tag = normalizeQuestionTag(raw);
    if (tag !== '' && !out.includes(tag)) out.push(tag);
  }
  return out;
}
