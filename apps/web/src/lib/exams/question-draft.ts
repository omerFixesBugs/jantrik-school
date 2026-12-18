import {
  QUESTION_LIMITS,
  newCqParts,
  parseQuestionTags,
  questionTagLabel,
  toAsciiDigits,
  type CqTemplate,
  type QuestionDifficulty,
  type QuestionKind,
  type QuestionLanguage,
  type QuestionView,
} from '@jantrik/shared';

// The question editor's working copy (phase 2 item 2a, /exams/questions): what the form holds,
// the problems it shows before sending, and the body the API takes. The server's schemas
// (question-bank-schema.ts) decide; these checks only spare a round trip and point at the field.

export interface DraftPart {
  text: string;
  /** As typed (Bangla digits too); a number once checked. */
  marks: string;
}

export interface QuestionDraft {
  kind: QuestionKind;
  language: QuestionLanguage;
  /** '' = no chapter. */
  chapterId: string;
  stem: string;
  /** MCQ multiple-completion: statements i, ii, iii before the options. */
  multi: boolean;
  statements: string[];
  options: string[];
  answer: number | null;
  cqTemplate: CqTemplate;
  parts: DraftPart[];
  explanation: string;
  difficulty: QuestionDifficulty;
  /** The tags as typed, comma separated. */
  tags: string;
}

const draftParts = (template: CqTemplate): DraftPart[] =>
  newCqParts(template).map((p) => ({ text: p.text, marks: String(p.marks) }));

export function newDraft(language: QuestionLanguage, chapterId: string): QuestionDraft {
  return {
    kind: 'MCQ',
    language,
    chapterId,
    stem: '',
    multi: false,
    statements: ['', '', ''],
    options: ['', '', '', ''],
    answer: null,
    cqTemplate: 'FOUR_LEVELS',
    parts: draftParts('FOUR_LEVELS'),
    explanation: '',
    difficulty: 'MEDIUM',
    tags: '',
  };
}

/** A saved question as the form holds it (its tags with the UI's digits). */
export function draftFrom(q: QuestionView, locale: 'bn' | 'en' = 'en'): QuestionDraft {
  const blank = newDraft(q.language, q.chapterId ?? '');
  return {
    ...blank,
    kind: q.kind,
    stem: q.stem,
    multi: (q.statements?.length ?? 0) > 0,
    statements: q.statements?.length ? [...q.statements] : blank.statements,
    options: q.options ? [...q.options] : blank.options,
    answer: q.answer,
    cqTemplate: q.cqTemplate ?? 'FOUR_LEVELS',
    parts: q.parts ? q.parts.map((p) => ({ text: p.text, marks: String(p.marks) })) : blank.parts,
    explanation: q.explanation ?? '',
    difficulty: q.difficulty,
    tags: q.tags.map((tag) => questionTagLabel(tag, locale)).join(', '),
  };
}

/**
 * Another CQ template: NCTB takes the four parts of 1-2-3-4 marks (the texts typed so far kept);
 * free parts keep the parts and their marks as they are.
 */
export function withTemplate(d: QuestionDraft, template: CqTemplate): QuestionDraft {
  if (template === d.cqTemplate) return d;
  const parts =
    template === 'FOUR_LEVELS'
      ? draftParts('FOUR_LEVELS').map((p, i) => ({ ...p, text: d.parts[i]?.text ?? '' }))
      : d.parts;
  return { ...d, cqTemplate: template, parts };
}

/** A part's marks as typed, or null when not a whole number of 1 to 20. */
export function partMarks(text: string): number | null {
  const ascii = toAsciiDigits(text).trim();
  if (!/^\d{1,2}$/.test(ascii)) return null;
  const n = Number(ascii);
  return n >= QUESTION_LIMITS.partMarksMin && n <= QUESTION_LIMITS.partMarksMax ? n : null;
}

export type DraftProblem = 'required' | 'tooLong' | 'marks' | 'answer' | 'tags' | 'tagTooLong';

/** Fields with a problem, keyed `stem`, `options.2`, `parts.1.marks`, `answer`, `tags` … */
export function draftProblems(d: QuestionDraft): Record<string, DraftProblem> {
  const out: Record<string, DraftProblem> = {};
  const text = (key: string, value: string, max: number) => {
    if (value.trim() === '') out[key] = 'required';
    else if (value.trim().length > max) out[key] = 'tooLong';
  };
  text('stem', d.stem, QUESTION_LIMITS.stem);
  if (d.explanation.trim().length > QUESTION_LIMITS.explanation) out.explanation = 'tooLong';
  if (d.kind === 'MCQ') {
    if (d.multi)
      d.statements.forEach((s, i) => text(`statements.${i}`, s, QUESTION_LIMITS.statement));
    d.options.forEach((o, i) => text(`options.${i}`, o, QUESTION_LIMITS.option));
    if (d.answer === null) out.answer = 'answer';
  } else {
    d.parts.forEach((p, i) => {
      text(`parts.${i}.text`, p.text, QUESTION_LIMITS.part);
      if (partMarks(p.marks) === null) out[`parts.${i}.marks`] = 'marks';
    });
  }
  const tags = parseQuestionTags(d.tags);
  if (tags.length > QUESTION_LIMITS.tags) out.tags = 'tags';
  else if (tags.some((tag) => tag.length > QUESTION_LIMITS.tag)) out.tags = 'tagTooLong';
  return out;
}

/** The fields every write sends (create adds `subjectId`, an edit `version`). */
export function draftBody(d: QuestionDraft): Record<string, unknown> {
  const common = {
    kind: d.kind,
    chapterId: d.chapterId || null,
    language: d.language,
    stem: d.stem.trim(),
    explanation: d.explanation.trim() || null,
    difficulty: d.difficulty,
    tags: parseQuestionTags(d.tags),
  };
  if (d.kind === 'MCQ') {
    return {
      ...common,
      statements: d.multi ? d.statements.map((s) => s.trim()) : null,
      options: d.options.map((o) => o.trim()),
      answer: d.answer,
    };
  }
  return {
    ...common,
    cqTemplate: d.cqTemplate,
    parts: d.parts.map((p) => ({ text: p.text.trim(), marks: partMarks(p.marks) })),
  };
}

/** What the preview shows of a draft (marks not yet valid show as blank). */
export function draftPreview(d: QuestionDraft) {
  return {
    kind: d.kind,
    language: d.language,
    stem: d.stem,
    statements: d.kind === 'MCQ' && d.multi ? d.statements : null,
    options: d.kind === 'MCQ' ? d.options : null,
    answer: d.kind === 'MCQ' ? d.answer : null,
    parts:
      d.kind === 'CQ' ? d.parts.map((p) => ({ text: p.text, marks: partMarks(p.marks) })) : null,
    explanation: d.explanation.trim() || null,
  };
}
