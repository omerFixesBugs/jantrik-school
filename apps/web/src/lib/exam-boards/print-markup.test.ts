import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Board registration's screens and prints (build program item 7), read as source: Tailwind's
// logical classes follow the element's own direction, so in a dir="rtl" cell `text-end` means
// left. Arabic goes to the right (text-start in its RTL element, or text-right); a label in the
// UI language is never marked as Arabic.

const DIR = path.resolve(import.meta.dirname, '../../components/exam-boards');
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ file: f, text: readFileSync(path.join(DIR, f), 'utf8') }));

/** Every JSX opening tag (`<name ...>`, braces and quotes skipped) and the text right after it. */
function openingTags(text: string): { tag: string; after: string; line: number }[] {
  const out: { tag: string; after: string; line: number }[] = [];
  const start = /<([a-z][\w.]*)\b/gi;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    let depth = 0;
    let quote: string | null = null;
    let i = m.index + m[0].length;
    for (; i < text.length; i++) {
      const ch = text[i]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) break;
    }
    const tag = text.slice(m.index, i + 1);
    const next = text.indexOf('<', i + 1);
    out.push({
      tag,
      after: text.slice(i + 1, next === -1 ? undefined : next).trim(),
      line: text.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

const classOf = (tag: string) => /className="([^"]*)"/.exec(tag)?.[1]?.split(/\s+/) ?? [];

describe('board registration markup', () => {
  it('finds the screens and their RTL cells', () => {
    const files = sources.map((s) => s.file);
    expect(files).toEqual(expect.arrayContaining(['print-screen.tsx', 'list-screen.tsx']));
    const rtlCells = sources.flatMap((s) =>
      openingTags(s.text).filter((t) => /^<t[dh]\b/.test(t.tag) && t.tag.includes('dir="rtl"')),
    );
    expect(rtlCells.length).toBeGreaterThanOrEqual(2);
  });

  it('aligns Arabic right: no text-end or text-left in an RTL element; its cells say where', () => {
    for (const { file, text } of sources) {
      for (const t of openingTags(text).filter((x) => x.tag.includes('dir="rtl"'))) {
        const classes = classOf(t.tag);
        const where = `${file}:${t.line}`;
        expect(classes, where).not.toContain('text-end');
        expect(classes, where).not.toContain('text-left');
        if (/^<t[dh]\b/.test(t.tag)) {
          expect(
            classes.includes('text-start') || classes.includes('text-right'),
            `${where} says nothing about its alignment`,
          ).toBe(true);
        }
      }
    }
  });

  it('marks only Arabic as Arabic: never a label in the UI language', () => {
    for (const { file, text } of sources) {
      for (const t of openingTags(text).filter((x) => x.tag.includes('lang="ar"'))) {
        expect(t.after, `${file}:${t.line}`).not.toMatch(/^\{\s*t[A-Za-z]*\(/);
      }
    }
  });

  it("prints the list's table at the list's 9pt (its text-sm is for the screen)", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, '../../app/globals.css'), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    expect(print).toMatch(/\.board-print\.board-list\s*\{[^}]*font-size:\s*9pt/);
    expect(print).toMatch(/\.board-print\.board-list table\s*\{[^}]*font-size:\s*inherit/);
  });
});
