import { describe, expect, it } from 'vitest';
import { DEFAULT_REMARK_SNIPPETS, insertRemarkSnippet } from './exam-remark-bank.js';

describe('insertRemarkSnippet (workload item 10a)', () => {
  it('starts an empty remark with the comment', () => {
    expect(insertRemarkSnippet('', 'নিয়মিত।')).toBe('নিয়মিত।');
    expect(insertRemarkSnippet('   ', 'নিয়মিত।')).toBe('নিয়মিত।');
  });

  it('adds after the text with one space, dropping trailing spaces first', () => {
    expect(insertRemarkSnippet('মনোযোগী।  ', 'নিয়মিত।')).toBe('মনোযোগী। নিয়মিত।');
  });

  it('fits exactly at the limit and refuses one character past it', () => {
    expect(insertRemarkSnippet('x'.repeat(295), 'abcd')).toHaveLength(300);
    expect(insertRemarkSnippet('x'.repeat(295), 'abcde')).toBeNull();
    expect(insertRemarkSnippet('ab', 'cd', 4)).toBeNull();
    expect(insertRemarkSnippet('ab', 'cd', 5)).toBe('ab cd');
  });

  it('every default comment fits on its own and is unique per language', () => {
    for (const list of [DEFAULT_REMARK_SNIPPETS.bn, DEFAULT_REMARK_SNIPPETS.en]) {
      expect(new Set(list).size).toBe(list.length);
      for (const text of list) expect(insertRemarkSnippet('', text)).toBe(text);
    }
  });
});
