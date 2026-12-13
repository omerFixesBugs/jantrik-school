/**
 * The report card comment bank (workload item 10a, CB-1, CB-2): comments the class teacher inserts
 * into a remark with one tap. docs/exams.md → The comment bank. Its request schemas:
 * exam-remark-bank-schema.ts (apart, so the browser loads no zod).
 */

export const REMARK_LANGUAGES = ['bn', 'en'] as const;
export type RemarkLanguage = (typeof REMARK_LANGUAGES)[number];

/** A comment's longest text (a remark holds 300). */
export const REMARK_SNIPPET_MAX = 200;
/** The most comments in one language. */
export const REMARK_SNIPPETS_PER_LANGUAGE_MAX = 100;

export interface RemarkSnippetView {
  id: string;
  language: RemarkLanguage;
  text: string;
  sortOrder: number;
  isActive: boolean;
}

/** GET /exams/remark-snippets: every comment, by language then order (the off ones too). */
export interface RemarkBank {
  snippets: RemarkSnippetView[];
}

/**
 * The comments a bank starts with, added once when it has none at all. They are data from then on:
 * the institute edits, reorders or turns them off.
 */
export const DEFAULT_REMARK_SNIPPETS: Readonly<Record<RemarkLanguage, readonly string[]>> = {
  bn: [
    'অত্যন্ত মনোযোগী ও পরিশ্রমী।',
    'নিয়মিত উপস্থিত থাকে।',
    'এই পরীক্ষায় ভালো উন্নতি করেছে।',
    'আচরণ নম্র ও ভদ্র।',
    'শ্রেণিকক্ষে সক্রিয়ভাবে অংশ নেয়।',
    'আরও মনোযোগ দিলে আরও ভালো ফল করবে।',
    'নিয়মিত বাড়ির কাজ করা দরকার।',
    'হাতের লেখা আরও সুন্দর করতে হবে।',
    'দুর্বল বিষয়গুলোতে আরও অনুশীলন দরকার।',
    'উপস্থিতি আরও বাড়াতে হবে।',
  ],
  en: [
    'Very attentive and hardworking.',
    'Attends regularly.',
    'Has made good progress in this exam.',
    'Polite and well behaved.',
    'Takes an active part in class.',
    'Can do even better with more attention.',
    'Needs to do homework regularly.',
    'Handwriting needs to improve.',
    'Needs more practice in weaker subjects.',
    'Attendance needs to improve.',
  ],
};

/**
 * The remark with a comment added: after the text there, with one space between (a remark keeps
 * at most `max` characters, so `null` when it would not fit).
 */
export function insertRemarkSnippet(current: string, snippet: string, max = 300): string | null {
  const base = current.trimEnd();
  const next = base === '' ? snippet : `${base} ${snippet}`;
  return next.length > max ? null : next;
}
