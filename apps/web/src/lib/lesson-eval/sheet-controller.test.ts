import type {
  LessonEvalEntryInput,
  LessonEvalEntryResponse,
  LessonEvalEntryView,
  LessonEvalSheet,
} from '@jantrik/shared';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { countAllLessonEvalDrafts, readLessonEvalDraft, writeLessonEvalEntry } from './drafts';
import { LessonSheetController } from './sheet-controller';

// The phone's storage and page events, as the controller uses them (no browser here).
const store = new Map<string, string>();
const localStorage = {
  get length() {
    return store.size;
  },
  key: (i: number) => [...store.keys()][i] ?? null,
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
Object.assign(globalThis, {
  window: { localStorage, addEventListener() {}, removeEventListener() {} },
});

const ME = 'user-me';
const TENANT = 'tenant-1';
const TODAY = '2026-11-14';

const view = (
  input: Pick<LessonEvalEntryInput, 'studentId' | 'date' | 'mark' | 'submissionId'>,
  version = 1,
): LessonEvalEntryView => ({
  id: `e-${input.studentId}-${input.date}`,
  studentId: input.studentId,
  date: input.date,
  mark: input.mark,
  version,
  submissionId: input.submissionId,
  savedBy: { id: 'u', name: 'Ustad', nameBn: null },
  updatedAt: '2026-11-14T04:00:00.000Z',
});

const sheet = (entries: LessonEvalEntryView[] = []): LessonEvalSheet => ({
  today: TODAY,
  month: '2026-11',
  dates: Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`),
  section: { id: 'sec-1', name: 'ক', classLevel: { id: 'c', nameBn: 'মীযান', nameEn: 'Mizan' } },
  subject: { id: 'sub-1', nameBn: 'সরফ', nameEn: 'Sarf', nameAr: null, isActive: true },
  book: null,
  year: { start: '2026-01-01', end: '2026-12-31' },
  writable: { from: '2026-11-07', to: TODAY },
  readOnly: null,
  students: [
    { id: 'a', roll: 1, studentCode: 'A', nameBn: null, nameEn: 'A' },
    { id: 'b', roll: 2, studentCode: 'B', nameBn: null, nameEn: 'B' },
  ],
  entries,
  yearTotals: { a: { GOOD: 10, AVERAGE: 0, WEAK: 0, ABSENT: 0, marked: 10 } },
  classTeacher: null,
  institute: { name: 'X', nameBn: null, nameEn: null, headTitleBn: null, headTitleEn: null },
});

let ids = 0;
const make = (
  s: LessonEvalSheet,
  send: (i: LessonEvalEntryInput) => Promise<LessonEvalEntryResponse>,
) => {
  const c = new LessonSheetController(s, {
    userId: ME,
    tenantId: TENANT,
    send,
    newId: () => `sub-${++ids}`,
    onChange: () => {},
  });
  c.start();
  return c;
};
const ok = (input: LessonEvalEntryInput, version = 1): Promise<LessonEvalEntryResponse> =>
  Promise.resolve({ today: TODAY, entry: view(input, version), replayed: false });
const key = {
  userId: ME,
  tenantId: TENANT,
  sectionId: 'sec-1',
  subjectId: 'sub-1',
  bookId: null,
  month: '2026-11',
};
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => store.clear());

describe('the lesson sheet', () => {
  it('sends a mark at once and leaves nothing on the phone once saved', async () => {
    const send = vi.fn(ok);
    const c = make(sheet(), send);
    c.set('a', TODAY, 'GOOD');
    expect(c.cell('a', TODAY).mark).toBe('GOOD');
    await flush();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ studentId: 'a', date: TODAY, mark: 'GOOD', baseVersion: null }),
    );
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'GOOD', baseVersion: 1 });
    expect(c.cell('a', TODAY).status.kind).toBe('idle');
    expect(readLessonEvalDraft(key)).toBeNull();
    expect(c.unsentCount()).toBe(0);
  });

  it("still takes taps after React's development double run (start, destroy, start again)", async () => {
    const send = vi.fn(ok);
    const c = make(sheet(), send);
    c.destroy();
    c.start();
    c.set('a', TODAY, 'GOOD');
    expect(c.cell('a', TODAY).mark).toBe('GOOD');
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'GOOD', baseVersion: 1 });
  });

  it('never a day outside the writable range (a future day, past the window)', () => {
    const send = vi.fn(ok);
    const c = make(sheet(), send);
    c.set('a', '2026-11-15', 'GOOD');
    c.set('a', '2026-11-06', 'GOOD');
    expect(send).not.toHaveBeenCalled();
    expect(c.cell('a', '2026-11-15').mark).toBeNull();
  });

  it('a lost connection keeps the mark and sends it again; the drafts count it', async () => {
    let online = false;
    const send = vi.fn((i: LessonEvalEntryInput) =>
      online ? ok(i) : Promise.reject(new NetworkError()),
    );
    const c = make(sheet(), send);
    c.set('b', TODAY, 'WEAK');
    await flush();
    expect(c.cell('b', TODAY).status.kind).toBe('retrying');
    expect(countAllLessonEvalDrafts()).toBe(1);
    expect(readLessonEvalDraft(key)?.entries[`b:${TODAY}`]).toMatchObject({
      mark: 'WEAK',
      state: 'pending',
    });
    online = true;
    await c.retryAll();
    expect(c.cell('b', TODAY)).toMatchObject({ mark: 'WEAK', baseVersion: 1 });
    expect(countAllLessonEvalDrafts()).toBe(0);
    c.destroy();
  });

  it('a mark kept on the phone when the page closed is sent when the sheet opens', async () => {
    const first = make(sheet(), () => Promise.reject(new NetworkError()));
    first.set('a', TODAY, 'ABSENT');
    await flush();
    first.destroy();
    const send = vi.fn(ok);
    const again = make(sheet(), send);
    expect(again.cell('a', TODAY).mark).toBe('ABSENT');
    await flush();
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(again.cell('a', TODAY).status.kind).toBe('idle');
  });

  it('a conflict with the same mark is settled; another one asks keep mine or theirs', async () => {
    const saved = view({ studentId: 'a', date: TODAY, mark: 'GOOD', submissionId: 's0' });
    const theirs = { ...saved, mark: 'WEAK' as const, version: 2, submissionId: 'other' };
    const conflict = () =>
      Promise.reject(new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { entry: theirs }));
    const c = make(sheet([saved]), conflict);
    c.set('a', TODAY, 'WEAK');
    await flush();
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'WEAK', baseVersion: 2 });
    expect(c.cell('a', TODAY).status.kind).toBe('idle');

    const d = make(sheet([saved]), conflict);
    d.set('a', TODAY, 'AVERAGE');
    await flush();
    expect(d.cell('a', TODAY).status).toEqual({ kind: 'conflict', theirs });
    d.keepTheirs('a', TODAY);
    expect(d.cell('a', TODAY)).toMatchObject({ mark: 'WEAK', baseVersion: 2 });
  });

  it('keep mine goes on from their version', async () => {
    const saved = view({ studentId: 'a', date: TODAY, mark: 'GOOD', submissionId: 's0' });
    const theirs = { ...saved, mark: 'WEAK' as const, version: 2, submissionId: 'other' };
    const send = vi
      .fn<(i: LessonEvalEntryInput) => Promise<LessonEvalEntryResponse>>()
      .mockRejectedValueOnce(
        new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { entry: theirs }),
      )
      .mockImplementation((i) => ok(i, 3));
    const c = make(sheet([saved]), send);
    c.set('a', TODAY, 'AVERAGE');
    await flush();
    await c.keepMine('a', TODAY);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ mark: 'AVERAGE', baseVersion: 2 }),
    );
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'AVERAGE', baseVersion: 3 });
  });

  it('a change made while one is on its way is sent after it, from its version', async () => {
    let release: () => void = () => {};
    const send = vi.fn(
      (i: LessonEvalEntryInput) =>
        new Promise<LessonEvalEntryResponse>((resolve) => {
          release = () => void ok(i, i.baseVersion ? i.baseVersion + 1 : 1).then(resolve);
        }),
    );
    const c = make(sheet(), send);
    c.set('a', TODAY, 'GOOD');
    c.set('a', TODAY, 'WEAK');
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await flush();
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ mark: 'WEAK', baseVersion: 1 }),
    );
    release();
    await flush();
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'WEAK', baseVersion: 2 });
  });

  it('a clear sends null; totals count the marks shown, the year moved by the change', async () => {
    const saved = view({ studentId: 'a', date: TODAY, mark: 'GOOD', submissionId: 's0' });
    const send = vi.fn((i: LessonEvalEntryInput) => ok(i, 2));
    const c = make(sheet([saved]), send);
    expect(c.monthTotals('a')).toMatchObject({ GOOD: 1, marked: 1 });
    expect(c.yearTotals('a')).toMatchObject({ GOOD: 10, marked: 10 });
    c.set('a', TODAY, null);
    expect(c.monthTotals('a').marked).toBe(0);
    expect(c.yearTotals('a')).toMatchObject({ GOOD: 9, marked: 9 });
    c.set('a', '2026-11-13', 'ABSENT');
    expect(c.yearTotals('a')).toMatchObject({ GOOD: 9, ABSENT: 1, marked: 10 });
    await flush();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ mark: null, baseVersion: 1 }));
  });

  it("a 409 with this phone's own earlier save, its answer lost, goes on from it silently", async () => {
    const send: Mock<(i: LessonEvalEntryInput) => Promise<LessonEvalEntryResponse>> = vi
      .fn<(i: LessonEvalEntryInput) => Promise<LessonEvalEntryResponse>>()
      // GOOD is saved, but its answer never comes.
      .mockRejectedValueOnce(new NetworkError())
      // WEAK, sent as a first save, meets that row.
      .mockImplementationOnce((): Promise<LessonEvalEntryResponse> => {
        const first: LessonEvalEntryInput = send.mock.calls[0]![0];
        return Promise.reject(
          new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { entry: view(first) }),
        );
      })
      .mockImplementation((i) => ok(i, 2));
    const c = make(sheet(), send);
    c.set('a', TODAY, 'GOOD');
    await flush();
    expect(c.cell('a', TODAY).unanswered).toEqual([send.mock.calls[0]![0].submissionId]);
    c.set('a', TODAY, 'WEAK');
    await flush();
    await flush();
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[1]![0]).toMatchObject({ mark: 'WEAK', baseVersion: null });
    expect(send.mock.calls[2]![0]).toMatchObject({ mark: 'WEAK', baseVersion: 1 });
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'WEAK', baseVersion: 2, unanswered: [] });
    expect(c.cell('a', TODAY).status.kind).toBe('idle');
    expect(c.problems()).toEqual([]);
    expect(readLessonEvalDraft(key)).toBeNull();
    c.destroy();
  });

  it('an answer arriving after the sheet was left never overwrites a newer mark, nor sends again', async () => {
    vi.useFakeTimers();
    try {
      let fail: (e: unknown) => void = () => {};
      const first = vi.fn(
        () =>
          new Promise<LessonEvalEntryResponse>((_, reject) => {
            fail = reject;
          }),
      );
      const left = make(sheet(), first);
      left.set('a', TODAY, 'GOOD');
      // Slow 4G: another book opened mid-request, then this sheet again, and WEAK chosen.
      left.destroy();
      const back = make(sheet(), () => new Promise<LessonEvalEntryResponse>(() => {}));
      await vi.advanceTimersByTimeAsync(0);
      back.set('a', TODAY, 'WEAK');
      const weak = back.cell('a', TODAY).submissionId;
      fail(new NetworkError());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readLessonEvalDraft(key)?.entries[`a:${TODAY}`]).toMatchObject({
        mark: 'WEAK',
        submissionId: weak,
      });
      expect(first).toHaveBeenCalledTimes(1);
      await left.retryAll();
      expect(first).toHaveBeenCalledTimes(1);
      back.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a confirmed save removes only the mark it confirmed (a newer one from another tab stays)', async () => {
    let answer: () => void = () => {};
    const send = vi.fn(
      (i: LessonEvalEntryInput) =>
        new Promise<LessonEvalEntryResponse>((resolve) => {
          answer = () => void ok(i).then(resolve);
        }),
    );
    const c = make(sheet(), send);
    c.set('a', TODAY, 'GOOD');
    // Another tab of this sheet keeps a newer change meanwhile.
    writeLessonEvalEntry(key, 'a', TODAY, {
      mark: 'WEAK',
      baseVersion: null,
      submissionId: 'other-tab',
      state: 'draft',
    });
    answer();
    await flush();
    expect(c.cell('a', TODAY)).toMatchObject({ mark: 'GOOD', baseVersion: 1 });
    expect(readLessonEvalDraft(key)?.entries[`a:${TODAY}`]).toMatchObject({
      mark: 'WEAK',
      submissionId: 'other-tab',
    });
  });

  it('a mark kept for a student no longer on the sheet is listed, never sent, and can be dropped', async () => {
    writeLessonEvalEntry(key, 'moved', TODAY, {
      mark: 'GOOD',
      baseVersion: null,
      submissionId: 'kept',
      state: 'pending',
    });
    const send = vi.fn(ok);
    const c = make(sheet(), send);
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(c.problems()).toEqual([
      expect.objectContaining({ studentId: 'moved', date: TODAY, cell: expect.anything() }),
    ]);
    expect(c.problems()[0]!.cell.status.kind).toBe('gone');
    expect(c.unsentCount()).toBe(1);
    c.keepTheirs('moved', TODAY);
    expect(c.problems()).toEqual([]);
    expect(c.unsentCount()).toBe(0);
    expect(readLessonEvalDraft(key)).toBeNull();
  });
});
