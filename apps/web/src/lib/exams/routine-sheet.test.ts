import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ExamRoutinePreview } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { applyBlock, previewFor, unplacedReasonKey, type Shown } from './routine-sheet';

// The routine sheet's decisions (review of #181): apply stays off with a plain reason when the
// last exam's date sheet places nothing, a pattern's "out of days" gives advice that can help,
// and a preview made in the other mode is never shown under this one.

const preview = (over: Partial<ExamRoutinePreview> = {}): ExamRoutinePreview => ({
  version: 'v',
  examDays: ['2026-12-01'],
  slots: [],
  unplaced: [],
  conflicts: [],
  unscheduled: 0,
  replaces: 0,
  withMarks: [],
  ...over,
});
const slot = { paperId: 'a', date: '2026-12-01', startTime: '10:00' } as const;

/** A routine text of the sheet, in a language, by its key under `exams.setupPanel.routine`. */
function text(locale: 'bn' | 'en', key: string): unknown {
  const file = path.resolve(import.meta.dirname, `../../../messages/exams/setup.${locale}.json`);
  const messages = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  return ['setupPanel', 'routine', ...key.split('.')].reduce<unknown>(
    (node, k) => (node as Record<string, unknown> | undefined)?.[k],
    messages,
  );
}

describe('applyBlock', () => {
  it('keeps apply off when papers are left over, or papers with marks would move', () => {
    const left = preview({ slots: [slot], unplaced: [{ paperId: 'b', reason: 'WINDOW_FULL' }] });
    expect(applyBlock(left, 'rules')).toBe('unplaced');
    expect(applyBlock(left, 'pattern')).toBe('unplaced');
    expect(applyBlock(preview({ slots: [slot], withMarks: ['a'] }), 'pattern')).toBe('withMarks');
  });

  it('lets papers not in the pattern through, but not a pattern that places nothing', () => {
    const some = preview({
      slots: [slot],
      unplaced: [{ paperId: 'b', reason: 'NOT_IN_PATTERN' }],
    });
    expect(applyBlock(some, 'pattern')).toBeNull();
    const none = preview({ unplaced: [{ paperId: 'b', reason: 'NOT_IN_PATTERN' }] });
    expect(applyBlock(none, 'pattern')).toBe('nothingInPattern');
    expect(text('bn', 'applyBlocked.nothingInPattern')).toEqual(expect.any(String));
    expect(text('en', 'applyBlocked.nothingInPattern')).toEqual(expect.any(String));
  });
});

describe('unplacedReasonKey', () => {
  it('gives a pattern’s WINDOW_FULL its own advice (no start time or papers a day can help)', () => {
    expect(unplacedReasonKey('WINDOW_FULL', 'rules')).toBe('reason.WINDOW_FULL');
    expect(unplacedReasonKey('WINDOW_FULL', 'pattern')).toBe('reasonPattern.WINDOW_FULL');
    expect(unplacedReasonKey('NOT_IN_PATTERN', 'pattern')).toBe('reason.NOT_IN_PATTERN');
    expect(unplacedReasonKey('NO_EXAM_DAYS', 'pattern')).toBe('reason.NO_EXAM_DAYS');
    for (const locale of ['bn', 'en'] as const) {
      expect(text(locale, 'reasonPattern.WINDOW_FULL')).toEqual(expect.any(String));
      expect(text(locale, 'reasonPattern.WINDOW_FULL')).not.toEqual(
        text(locale, 'reason.WINDOW_FULL'),
      );
    }
  });
});

describe('previewFor', () => {
  it('shows a preview only under the start it was made from', () => {
    const fromRules: Shown = { ask: { kind: 'rules', rules: {} }, preview: preview() };
    const fromLast: Shown = {
      ask: { kind: 'pattern', sourceExamId: 'x' },
      preview: preview(),
    };
    expect(previewFor(fromRules, 'rules')).toBe(fromRules);
    expect(previewFor(fromLast, 'pattern')).toBe(fromLast);
    // A sources retry that switches the sheet to the last exam hides the rules' preview.
    expect(previewFor(fromRules, 'pattern')).toBeNull();
    expect(previewFor(fromLast, 'rules')).toBeNull();
    expect(previewFor(null, 'rules')).toBeNull();
  });
});
