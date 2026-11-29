import type {
  HifzDay,
  HifzDayStudent,
  HifzLessonInput,
  HifzLessonResponse,
  HifzLessonView,
} from '@jantrik/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { HifzDayController } from './day-controller';
import { countAllHifzDrafts, readHifzDraft } from './drafts';
import { paraDialogStart, parseCount, prefill, sameLesson } from './entry';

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
const DATE = '2026-11-14';

const student = (id: string, over: Partial<HifzDayStudent> = {}): HifzDayStudent => ({
  id,
  studentCode: `H-${id}`,
  roll: 1,
  nameBn: null,
  nameEn: id,
  lessons: {},
  last: {},
  memorizedParas: 0,
  ...over,
});

const day = (students: HifzDayStudent[]): HifzDay => ({
  today: DATE,
  date: DATE,
  section: { id: 'sec-1', name: 'ক', classLevel: { id: 'c', nameBn: 'হিফয', nameEn: 'Hifz' } },
  canWrite: true,
  blockedReason: null,
  students,
});

const view = (input: HifzLessonInput, version = 1): HifzLessonView => ({
  id: `lesson-${input.studentId}-${input.kind}`,
  studentId: input.studentId,
  sectionId: input.sectionId,
  date: input.date,
  kind: input.kind,
  paraFrom: input.paraFrom,
  pageFrom: input.pageFrom ?? null,
  paraTo: input.paraTo,
  pageTo: input.pageTo ?? null,
  lines: input.lines ?? null,
  quality: input.quality,
  mistakes: input.mistakes ?? 0,
  stumbles: input.stumbles ?? 0,
  note: input.note ?? null,
  completesPara: input.completesPara ?? false,
  status: 'ACTIVE',
  version,
  submissionId: input.submissionId,
  heardBy: { id: 'u', name: 'Ustad', nameBn: null },
  updatedAt: '2026-11-14T04:00:00.000Z',
  voidReason: null,
});

let ids = 0;
const make = (d: HifzDay, send: (i: HifzLessonInput) => Promise<HifzLessonResponse>) => {
  const c = new HifzDayController(d, {
    userId: ME,
    tenantId: TENANT,
    sectionName: 'হিফয, ক',
    send,
    newId: () => `sub-${++ids}`,
    onChange: () => {},
  });
  c.start();
  return c;
};
const ok = (input: HifzLessonInput): Promise<HifzLessonResponse> =>
  Promise.resolve({ today: DATE, lesson: view(input), replayed: false });
const key = { userId: ME, tenantId: TENANT, sectionId: 'sec-1', date: DATE };

beforeEach(() => store.clear());

describe('entry rules', () => {
  it('a sabaq goes on from the page after the last one, the same length', () => {
    const s = student('a', {
      last: {
        SABAQ: {
          date: '2026-11-13',
          paraFrom: 7,
          pageFrom: 12,
          paraTo: 7,
          pageTo: 13,
          lines: null,
          completesPara: false,
        },
        AMUKHTA: {
          date: '2026-11-13',
          paraFrom: 1,
          pageFrom: null,
          paraTo: 3,
          pageTo: null,
          lines: null,
          completesPara: false,
        },
      },
    });
    expect(prefill('SABAQ', s)).toMatchObject({
      paraFrom: 7,
      pageFrom: 14,
      paraTo: 7,
      pageTo: 15,
      quality: null,
    });
    expect(prefill('AMUKHTA', s)).toMatchObject({
      paraFrom: 1,
      pageFrom: null,
      paraTo: 3,
      pageTo: null,
    });
    expect(prefill('SABQI', s)).toMatchObject({ paraFrom: 1, pageFrom: null });
  });

  it('counts typed with Bangla digits', () => {
    expect(parseCount('১২')).toBe(12);
    expect(parseCount('100')).toBeNull();
    expect(parseCount('x')).toBeNull();
  });
});

describe('HifzDayController', () => {
  it('an untouched lesson is never sent; a change is kept on the phone at once', async () => {
    const send = vi.fn(ok);
    const c = make(day([student('a')]), send);
    await c.save('a');
    expect(send).not.toHaveBeenCalled();
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    expect(readHifzDraft(key)?.entries['a:SABAQ']).toMatchObject({
      state: 'draft',
      baseVersion: null,
    });
    expect(countAllHifzDrafts()).toBe(1);
    await c.save('a');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toMatchObject({
      kind: 'SABAQ',
      baseVersion: null,
      quality: 'GOOD',
    });
    expect(c.entry('a', 'SABAQ')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 1 });
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('a lost connection keeps the lesson and sends it again; reopening sends a pending one', async () => {
    const send = vi.fn((_: HifzLessonInput): Promise<HifzLessonResponse> =>
      Promise.reject(new NetworkError()),
    );
    const c = make(day([student('a')]), send);
    c.edit('a', 'SABQI', { quality: 'FAIR' });
    await c.save('a');
    expect(c.entry('a', 'SABQI').status.kind).toBe('retrying');
    expect(readHifzDraft(key)?.entries['a:SABQI']?.state).toBe('pending');
    c.destroy();
    // The page is opened again with the connection back: the pending lesson goes by itself.
    vi.useFakeTimers();
    const again = vi.fn(ok);
    const c2 = make(day([student('a')]), again);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(again).toHaveBeenCalledTimes(1);
    expect(again.mock.calls[0]![0].submissionId).toBe(send.mock.calls[0]![0].submissionId);
    expect(c2.entry('a', 'SABQI').status.kind).toBe('idle');
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('a conflict that says the same is settled silently', async () => {
    const c = make(day([student('a')]), (input) =>
      Promise.reject(
        new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { lesson: view(input, 2) }),
      ),
    );
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    await c.save('a');
    expect(c.entry('a', 'SABAQ')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 2 });
  });

  it('another ustad saved something else: keep mine goes on from their version', async () => {
    let theirs: HifzLessonView | null = null;
    const send = vi.fn((input: HifzLessonInput): Promise<HifzLessonResponse> => {
      if (input.baseVersion === null) {
        theirs = view({ ...input, quality: 'WEAK' }, 3);
        return Promise.reject(
          new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { lesson: theirs }),
        );
      }
      return Promise.resolve({ today: DATE, lesson: view(input, 4), replayed: false });
    });
    const c = make(day([student('a')]), send);
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    await c.save('a');
    expect(c.entry('a', 'SABAQ').status).toEqual({ kind: 'conflict', theirs });
    await c.keepMine('a', 'SABAQ');
    expect(send.mock.calls[1]![0]).toMatchObject({ baseVersion: 3, quality: 'GOOD' });
    expect(c.entry('a', 'SABAQ')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 4 });
  });

  it('keep theirs drops my change', async () => {
    const c = make(day([student('a')]), (input) =>
      Promise.reject(
        new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, {
          lesson: view({ ...input, quality: 'REPEAT' }, 2),
        }),
      ),
    );
    c.edit('a', 'AMUKHTA', { quality: 'GOOD' });
    await c.save('a');
    c.keepTheirs('a', 'AMUKHTA');
    expect(c.entry('a', 'AMUKHTA').form.quality).toBe('REPEAT');
    expect(sameLesson(c.entry('a', 'AMUKHTA').form, c.entry('a', 'AMUKHTA').saved)).toBe(true);
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('a form with a problem is not sent', async () => {
    const send = vi.fn(ok);
    const c = make(day([student('a')]), send);
    c.edit('a', 'SABAQ', { paraTo: 9, pageTo: 1 }); // no quality, three paras
    await c.save('a');
    expect(send).not.toHaveBeenCalled();
    expect(c.entry('a', 'SABAQ').status).toEqual({ kind: 'error', error: 'INVALID' });
  });
});

// ─────────────────────────── Review round 1 of #53 ───────────────────────────

const lastSabaq = (
  paraFrom: number,
  pageFrom: number,
  paraTo: number,
  pageTo: number,
  completesPara = false,
) =>
  student('a', {
    last: {
      SABAQ: { date: '2026-11-13', paraFrom, pageFrom, paraTo, pageTo, lines: null, completesPara },
    },
  });

describe('the sabaq prefill at a para end (item 4)', () => {
  it('after the last pages of a para (20 a para) the next para starts at page 1, the same length', () => {
    expect(prefill('SABAQ', lastSabaq(12, 19, 12, 20))).toMatchObject({
      paraFrom: 13,
      pageFrom: 1,
      paraTo: 13,
      pageTo: 2,
    });
  });

  it('a sabaq that completed its para moves on too, wherever its pages ended', () => {
    expect(prefill('SABAQ', lastSabaq(12, 17, 12, 17, true))).toMatchObject({
      paraFrom: 13,
      pageFrom: 1,
      paraTo: 13,
      pageTo: 1,
    });
  });

  it('after para 30 there is no next para: no prefill, the plain form', () => {
    expect(prefill('SABAQ', lastSabaq(30, 19, 30, 20))).toEqual(prefill('SABAQ', student('a')));
    expect(prefill('SABAQ', lastSabaq(30, 29, 30, 30))).toEqual(prefill('SABAQ', student('a')));
  });
});

describe('the para dialog starts from the hand marks (item 3)', () => {
  it('a para weak only by its last revision opens with the hand mark off', () => {
    expect(
      paraDialogStart(
        {
          para: 4,
          state: 'MEMORIZED',
          weak: true,
          weakByHand: false,
          handState: 'MEMORIZED',
          memorizedOn: '2026-09-01',
          lastRevisedOn: '2026-11-01',
          lastQuality: 'WEAK',
        },
        '2026-11-14',
      ),
    ).toEqual({ state: 'MEMORIZED', weak: false, memorizedOn: '2026-09-01' });
  });
});

describe('HifzDayController after review round 1', () => {
  it('item 5: a busy server (409 BUSY) is tried again, as a lost connection', async () => {
    const c = make(day([student('a')]), () => Promise.reject(new ApiError(409, 'BUSY', 'busy', 2)));
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    await c.save('a');
    expect(c.entry('a', 'SABAQ').status.kind).toBe('retrying');
    c.destroy();
  });

  it('item 6: my own save whose answer was lost, then an edit: no conflict with myself', async () => {
    let saved: HifzLessonView | null = null;
    const send = vi.fn((input: HifzLessonInput): Promise<HifzLessonResponse> => {
      if (send.mock.calls.length === 1) {
        // The server saved it; the answer never came.
        saved = { ...view(input, 1), submissionId: input.submissionId };
        return Promise.reject(new NetworkError());
      }
      if (input.baseVersion === null) {
        return Promise.reject(
          new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { lesson: saved }),
        );
      }
      return Promise.resolve({
        today: DATE,
        lesson: { ...view(input, 2), submissionId: input.submissionId },
        replayed: false,
      });
    });
    const c = make(day([student('a')]), send);
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    await c.save('a');
    expect(c.entry('a', 'SABAQ').status.kind).toBe('retrying');
    c.edit('a', 'SABAQ', { quality: 'FAIR' });
    await c.save('a');
    expect(c.entry('a', 'SABAQ')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 2 });
    expect(send.mock.calls.at(-1)![0]).toMatchObject({ baseVersion: 1, quality: 'FAIR' });
    c.destroy();
  });

  it('item 8: a retry answered from a lesson voided since shows it not heard', async () => {
    const c = make(day([student('a')]), (input) =>
      Promise.resolve({
        today: DATE,
        lesson: { ...view(input, 2), status: 'VOID' as const, voidReason: 'wrong student' },
        replayed: true,
      }),
    );
    c.edit('a', 'SABQI', { quality: 'GOOD' });
    await c.save('a');
    expect(c.entry('a', 'SABQI')).toMatchObject({
      saved: null,
      touched: false,
      status: { kind: 'idle' },
    });
    expect(countAllHifzDrafts()).toBe(0);
  });
});
