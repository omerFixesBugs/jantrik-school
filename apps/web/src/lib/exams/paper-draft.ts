import {
  QUESTION_PAPER_LIMITS,
  toAsciiDigits,
  type PaperQuestion,
  type QuestionKind,
  type QuestionPaperItemView,
} from '@jantrik/shared';

/**
 * The paper builder's list while it is edited (phase 2 item 2b): every question once, MCQs before
 * CQs (the API keeps that order), each with its marks (null while the field is empty or not a
 * whole number 1–100). Pure, so the builder's moves are unit tested.
 */
export interface DraftItem {
  question: PaperQuestion;
  marks: number | null;
}

/** The saved list as a draft. */
export function draftFrom(items: readonly QuestionPaperItemView[]): DraftItem[] {
  return items.map((i) => ({ question: i.question, marks: i.marks }));
}

/** MCQs first, each section in its order. */
export function ordered(items: readonly DraftItem[]): DraftItem[] {
  return [...section(items, 'MCQ'), ...section(items, 'CQ')];
}

export function section(items: readonly DraftItem[], kind: QuestionKind): DraftItem[] {
  return items.filter((i) => i.question.kind === kind);
}

/**
 * Adds the questions not on the paper yet at the end of their section, each with the question's
 * own marks (MCQ 1, a CQ its parts' sum, P2-2.15), never past the paper's limit.
 */
export function addQuestions(
  items: readonly DraftItem[],
  questions: readonly PaperQuestion[],
): DraftItem[] {
  const have = new Set(items.map((i) => i.question.id));
  const added: DraftItem[] = [];
  for (const q of questions) {
    if (have.has(q.id) || items.length + added.length >= QUESTION_PAPER_LIMITS.items) continue;
    have.add(q.id);
    added.push({ question: q, marks: q.marks });
  }
  return ordered([...items, ...added]);
}

export function removeQuestion(items: readonly DraftItem[], questionId: string): DraftItem[] {
  return items.filter((i) => i.question.id !== questionId);
}

/** Moves a question one place up (-1) or down (1) within its section; at an end nothing moves. */
export function moveQuestion(
  items: readonly DraftItem[],
  questionId: string,
  by: -1 | 1,
): DraftItem[] {
  const item = items.find((i) => i.question.id === questionId);
  if (!item) return [...items];
  const list = section(items, item.question.kind);
  const at = list.indexOf(item);
  const to = at + by;
  if (to < 0 || to >= list.length) return [...items];
  [list[at], list[to]] = [list[to]!, list[at]!];
  const other = section(items, item.question.kind === 'MCQ' ? 'CQ' : 'MCQ');
  return item.question.kind === 'MCQ' ? [...list, ...other] : [...other, ...list];
}

/** "৫" or "5" → 5; empty, zero, a fraction or over 100 → null (the field shows what was typed). */
export function parseMarks(text: string): number | null {
  const v = toAsciiDigits(text.trim());
  if (!/^\d{1,3}$/.test(v)) return null;
  const n = Number(v);
  return n >= 1 && n <= QUESTION_PAPER_LIMITS.itemMarks ? n : null;
}

export function setMarks(
  items: readonly DraftItem[],
  questionId: string,
  marks: number | null,
): DraftItem[] {
  return items.map((i) => (i.question.id === questionId ? { ...i, marks } : i));
}

/** The draft differs from the saved list (order, questions or marks). */
export function changed(
  items: readonly DraftItem[],
  saved: readonly QuestionPaperItemView[],
): boolean {
  if (items.length !== saved.length) return true;
  return items.some(
    (i, n) => i.question.id !== saved[n]!.question.id || i.marks !== saved[n]!.marks,
  );
}

/** What the PUT sends, or null while a mark is missing. */
export function itemsBody(
  items: readonly DraftItem[],
): { questionId: string; marks: number }[] | null {
  if (items.some((i) => i.marks === null)) return null;
  return ordered(items).map((i) => ({ questionId: i.question.id, marks: i.marks! }));
}
