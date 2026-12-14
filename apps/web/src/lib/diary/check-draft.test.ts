import type { DiaryCheckSheetView } from '@jantrik/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkDifferences,
  checkInput,
  countMarks,
  differsFrom,
  marksOf,
  nextCheckStatus,
  onRoster,
  plainNote,
  readCheckDraft,
  removeCheckDraft,
  startCheck,
  writeCheckDraft,
} from './check-draft';

const student = (id: string, roll: number) => ({
  id,
  studentCode: `S-${roll}`,
  nameBn: `ছাত্র ${roll}`,
  nameEn: null,
  roll,
});

const sheet = (
  rows: [string, DiaryCheckSheetView['rows'][number]['status'], string | null][],
  version: number | null,
): DiaryCheckSheetView =>
  ({
    today: '2026-12-13',
    entry: { id: 'e1' },
    rows: rows.map(([id, status, note], i) => ({ student: student(id, i + 1), status, note })),
    saved: version === null ? null : { version, submissionId: 'x', checkedBy: null, checkedAt: '' },
    canCheck: true,
  }) as unknown as DiaryCheckSheetView;

// The phone's storage (no browser here).
const store = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
    },
  },
});

const key = { userId: 'u', tenantId: 't', entryId: 'e1' };

describe('checking homework on the phone (DI-2)', () => {
  afterEach(() => removeCheckDraft(key));

  it('a tap cycles done, not done, partly, excused', () => {
    expect(nextCheckStatus('DONE')).toBe('NOT_DONE');
    expect(nextCheckStatus('NOT_DONE')).toBe('PARTLY');
    expect(nextCheckStatus('PARTLY')).toBe('EXCUSED');
    expect(nextCheckStatus('EXCUSED')).toBe('DONE');
  });

  it('the request: every student once in roster order, notes trimmed, an empty note none', () => {
    const s = sheet(
      [
        ['a', 'DONE', null],
        ['b', 'DONE', null],
      ],
      null,
    );
    const marks = {
      a: { status: 'NOT_DONE' as const, note: '  খাতা নেই ' },
      b: { status: 'DONE' as const, note: '  ' },
    };
    expect(checkInput(s, marks, null, 'sub')).toEqual({
      submissionId: 'sub',
      baseVersion: null,
      rows: [
        { studentId: 'a', status: 'NOT_DONE', note: 'খাতা নেই' },
        { studentId: 'b', status: 'DONE', note: null },
      ],
    });
    expect(countMarks(s, marks)).toEqual({ DONE: 1, PARTLY: 0, NOT_DONE: 1, EXCUSED: 0 });
    expect(differsFrom(s, marks)).toBe(true);
    expect(differsFrom(s, marksOf(s))).toBe(false);
  });

  it('a new student on the roster starts done; one who left drops out', () => {
    const s = sheet(
      [
        ['a', 'DONE', null],
        ['c', 'DONE', null],
      ],
      2,
    );
    expect(
      onRoster(s, { a: { status: 'PARTLY', note: '' }, b: { status: 'NOT_DONE', note: '' } }),
    ).toEqual({
      a: { status: 'PARTLY', note: '' },
      c: { status: 'DONE', note: '' },
    });
  });

  it('a kept draft starts the screen on its own base version; one equal to the server is dropped', () => {
    const s = sheet(
      [
        ['a', 'NOT_DONE', 'আনেনি'],
        ['b', 'DONE', null],
      ],
      3,
    );
    writeCheckDraft(key, 2, {
      a: { status: 'EXCUSED', note: '' },
      gone: { status: 'PARTLY', note: '' },
    });
    const kept = readCheckDraft(key);
    expect(startCheck(s, kept)).toEqual({
      marks: { a: { status: 'EXCUSED', note: '' }, b: { status: 'DONE', note: '' } },
      baseVersion: 2,
      restored: true,
    });
    writeCheckDraft(key, 2, { a: { status: 'NOT_DONE', note: 'আনেনি ' } });
    expect(startCheck(s, readCheckDraft(key))).toEqual({
      marks: marksOf(s),
      baseVersion: 3,
      restored: false,
    });
    expect(startCheck(s, null).baseVersion).toBe(3);
  });

  it('the conflict dialog lists only the students marked differently', () => {
    const server = sheet(
      [
        ['a', 'NOT_DONE', null],
        ['b', 'DONE', null],
      ],
      4,
    );
    const diff = checkDifferences(
      { a: { status: 'DONE', note: '' }, b: { status: 'DONE', note: '' } },
      server,
    );
    expect(diff.map((d) => [d.student.id, d.mine.status, d.theirs.status])).toEqual([
      ['a', 'DONE', 'NOT_DONE'],
    ]);
  });

  it('drafts: unreadable or older than 7 days are dropped', () => {
    writeCheckDraft(key, 1, { a: { status: 'DONE', note: '' } }, 1_000);
    expect(readCheckDraft(key, 1_000 + 8 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(readCheckDraft(key)).toBeNull();
    store.set('jantrik.diaryCheck:u:t:e1', '{"v":2}');
    expect(readCheckDraft(key)).toBeNull();
    writeCheckDraft(key, 1, { a: { status: 'LATE' as never, note: '' } });
    expect(readCheckDraft(key)?.marks).toEqual({});
  });

  it('opening any check sweeps every old draft (they hold notes), not only its own', () => {
    const day = 24 * 60 * 60 * 1000;
    store.clear();
    store.set('other.app', 'x');
    writeCheckDraft({ ...key, entryId: 'old' }, 1, { a: { status: 'DONE', note: 'n' } }, 1_000);
    writeCheckDraft({ ...key, entryId: 'new' }, 1, { a: { status: 'DONE', note: 'n' } }, 6 * day);
    store.set('jantrik.diaryCheck:u:t:bad', 'not json');
    readCheckDraft({ ...key, entryId: 'e9' }, 8 * day);
    expect([...store.keys()].sort()).toEqual(['jantrik.diaryCheck:u:t:new', 'other.app']);
  });

  it('a sheet this person cannot save starts from the server, never a kept draft', () => {
    const s = { ...sheet([['a', 'DONE', null]], 2), canCheck: false };
    writeCheckDraft(key, 2, { a: { status: 'NOT_DONE', note: '' } });
    expect(startCheck(s, readCheckDraft(key))).toEqual({
      marks: marksOf(s),
      baseVersion: 2,
      restored: false,
    });
  });

  it('a note goes as the server keeps it: one line, hidden marks dropped', () => {
    expect(plainNote('  বই\nআনেনি\u200F  ')).toBe('বই আনেনি');
    expect(plainNote('\u202Eok')).toBe('ok');
    expect(plainNote(' \n ')).toBe('');
  });
});
