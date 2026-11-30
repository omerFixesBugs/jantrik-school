import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Madrasa pack 1a (MP-3): screens a Qawmi office uses for its kitabs say the institute's own word
// for "subject" (the `subject` label: কিতাব / Kitab), not a fixed বিষয় / Subject. These keys take
// a {subject} parameter; a key here that says the word itself fails.

const root = path.resolve(import.meta.dirname, '../..');
const read = (file: string) =>
  JSON.parse(readFileSync(path.join(root, 'messages', file), 'utf8')) as Record<string, unknown>;
const at = (json: Record<string, unknown>, key: string) =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], json) as string;

const SWEPT: [file: string, key: string][] = [
  ['{locale}.json', 'setup.tabSubjects'],
  ['{locale}.json', 'setup.addSubject'],
  ['{locale}.json', 'setup.noSubjects'],
  ['{locale}.json', 'setup.subjectsHint'],
  ['exams/setup.{locale}.json', 'setup.tab.marks'],
  ['exams/setup.{locale}.json', 'setup.tab.teachers'],
];

describe.each([
  ['bn', 'বিষয়'],
  ['en', 'ubject'],
])('%s: subject words follow the institute label', (locale, word) => {
  it.each(SWEPT)('%s → %s takes {subject}', (file, key) => {
    const text = at(read(file.replace('{locale}', locale)), key);
    expect(text).toContain('{subject}');
    expect(text.replaceAll('{subject}', '')).not.toContain(word);
  });
});

// Re-review of #47 (N2): the `subject` label is new, so while /me/context loads, and on an
// institute whose labels predate it, `label('subject', fallback)` shows the fallback. An English
// literal there put "Subject" / "নতুন Subject" on the Bangla screen; the fallback is a message.
describe('the subject label falls back to a translated word', () => {
  it.each([
    ['bn', 'বিষয়'],
    ['en', 'Subject'],
  ])('%s: setup.subject is the plain word', (locale, word) => {
    expect(at(read(`${locale}.json`), 'setup.subject')).toBe(word);
  });

  it('no screen passes an English literal as the fallback', () => {
    const src = path.join(root, 'src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) =>
      /\.tsx?$/.test(f),
    );
    const literal = /label\(\s*'subject',\s*['"`]/;
    const offenders = files.filter((f) => literal.test(readFileSync(path.join(src, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
