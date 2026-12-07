import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countAllDiaryDrafts,
  diaryDraftKey,
  listDiaryDrafts,
  readDiaryDraft,
  removeDiaryDraft,
  writeDiaryDraft,
  type DiaryDraftKey,
} from './drafts';

const store = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  },
});

const key: DiaryDraftKey = {
  userId: 'u1',
  tenantId: 't1',
  sectionId: 's1',
  subjectId: null,
  date: '2026-12-08',
  kind: 'HOMEWORK',
};
const entry = (submissionId: string) => ({
  body: 'কাল সবাই খাতা আনবে',
  dueOn: null,
  baseVersion: null,
  submissionId,
  state: 'draft' as const,
});

beforeEach(() => store.clear());
afterEach(() => vi.useRealTimers());

describe('diary drafts', () => {
  it('one per user, institute, section, subject (or general), day and kind', () => {
    expect(diaryDraftKey(key)).toBe('jantrik.diary:u1:t1:s1:general:2026-12-08:HOMEWORK');
    expect(diaryDraftKey({ ...key, subjectId: 'm', kind: 'CLASSWORK' })).toBe(
      'jantrik.diary:u1:t1:s1:m:2026-12-08:CLASSWORK',
    );
    writeDiaryDraft(key, entry('a'));
    writeDiaryDraft({ ...key, userId: 'u2' }, entry('b'));
    expect(readDiaryDraft(key)?.body).toBe('কাল সবাই খাতা আনবে');
    expect(listDiaryDrafts('u1', 't1').map((d) => d.submissionId)).toEqual(['a']);
    expect(countAllDiaryDrafts()).toBe(2);
  });

  it('removed only for the confirmed submission (or any without one)', () => {
    writeDiaryDraft(key, entry('new'));
    removeDiaryDraft(key, 'old');
    expect(readDiaryDraft(key)?.submissionId).toBe('new');
    removeDiaryDraft(key, 'new');
    expect(readDiaryDraft(key)).toBeNull();
    writeDiaryDraft(key, entry('x'));
    removeDiaryDraft(key);
    expect(countAllDiaryDrafts()).toBe(0);
  });

  it('drafts older than 7 days, or unreadable, are dropped', () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T00:00:00Z') });
    writeDiaryDraft(key, entry('old'));
    store.set('jantrik.diary:broken', '{');
    vi.setSystemTime(new Date('2026-12-08T00:00:01Z'));
    expect(readDiaryDraft(key)).toBeNull();
    expect(countAllDiaryDrafts()).toBe(0);
    expect(store.size).toBe(0);
  });
});
