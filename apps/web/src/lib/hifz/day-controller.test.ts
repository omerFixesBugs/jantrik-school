import type {
  HifzDay,
  HifzDayStudent,
  HifzLessonInput,
  HifzLessonResponse,
  HifzLessonView,
  HifzTilawatInput,
  HifzTilawatResponse,
  HifzTilawatView,
} from '@jantrik/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { HifzDayController } from './day-controller';
import { countAllHifzDrafts, readHifzDraft } from './drafts';
import {
  formOf,
  lessonInput,
  paraDialogStart,
  parseCount,
  prefill,
  sameLesson,
  tilawatFormProblems,
  tilawatInput,
  tilawatStart,
} from './entry';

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
  tilawat: null,
  lastTilawat: null,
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
  lokma: input.lokma ?? null,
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
const make = (
  d: HifzDay,
  send: (i: HifzLessonInput) => Promise<HifzLessonResponse>,
  sendTilawat?: (i: HifzTilawatInput) => Promise<HifzTilawatResponse>,
) => {
  const c = new HifzDayController(d, {
    userId: ME,
    tenantId: TENANT,
    sectionName: 'হিফয, ক',
    send,
    ...(sendTilawat ? { sendTilawat } : {}),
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

// ─────────────────────────── The register (build program item 5) ───────────────────────────

const tilawatView = (input: HifzTilawatInput, version = 1): HifzTilawatView => ({
  id: `tilawat-${input.studentId}`,
  studentId: input.studentId,
  sectionId: input.sectionId,
  date: input.date,
  paraFrom: input.paraFrom ?? null,
  pageFrom: input.pageFrom ?? null,
  paraTo: input.paraTo ?? null,
  pageTo: input.pageTo ?? null,
  remark: input.remark ?? null,
  version,
  submissionId: input.submissionId,
  recordedBy: { id: 'u', name: 'Ustad', nameBn: null },
  updatedAt: '2026-11-14T04:00:00.000Z',
});
const tilawatOk = (input: HifzTilawatInput): Promise<HifzTilawatResponse> =>
  Promise.resolve({ today: DATE, tilawat: tilawatView(input), replayed: false });

describe('lokma on the day screen (HR-1 to HR-3)', () => {
  it('a new lesson starts at 0 and sends it', async () => {
    const send = vi.fn(ok);
    const c = make(day([student('a')]), send);
    expect(c.entry('a', 'SABAQ').form.lokma).toBe(0);
    c.edit('a', 'SABAQ', { quality: 'GOOD', lokma: 2 });
    await c.save('a');
    expect(send.mock.calls[0]![0]).toMatchObject({ lokma: 2, stumbles: 0 });
    expect(c.entry('a', 'SABAQ').saved?.lokma).toBe(2);
  });

  it('a lesson heard before lokma was counted stays "not recorded" unless the ustad sets it', async () => {
    const heard = view(
      {
        studentId: 'a',
        sectionId: 'sec-1',
        date: DATE,
        kind: 'SABQI',
        paraFrom: 3,
        paraTo: 3,
        quality: 'GOOD',
        submissionId: 'old',
        baseVersion: null,
      },
      1,
    );
    expect(heard.lokma).toBeNull();
    const send = vi.fn(ok);
    const c = make(day([student('a', { lessons: { SABQI: heard } })]), send);
    expect(c.entry('a', 'SABQI').form.lokma).toBeNull();
    c.edit('a', 'SABQI', { mistakes: 1 });
    await c.save('a');
    expect(send.mock.calls[0]![0]).not.toHaveProperty('lokma');
    // Set by the ustad: sent from then on.
    c.edit('a', 'SABQI', { lokma: 0 });
    await c.save('a');
    expect(send.mock.calls[1]![0]).toMatchObject({ lokma: 0 });
  });

  it('a draft kept before lokma was counted is sent without it', () => {
    const { lokma: _drop, ...old } = prefill('SABAQ', student('a'));
    const input = lessonInput(
      { ...(old as typeof old & { lokma: number | null }), quality: 'GOOD' },
      {
        kind: 'SABAQ',
        studentId: 'a',
        sectionId: 'sec-1',
        date: DATE,
        submissionId: 's',
        baseVersion: null,
      },
    );
    expect(input).not.toHaveProperty('lokma');
  });

  it('a different lokma is a different lesson (a conflict over it is not settled silently)', () => {
    const l = {
      ...view({
        studentId: 'a',
        sectionId: 'sec-1',
        date: DATE,
        kind: 'SABAQ',
        paraFrom: 1,
        paraTo: 1,
        quality: 'GOOD',
        submissionId: 's',
        baseVersion: null,
      }),
      lokma: 3,
    };
    expect(sameLesson(formOf(l), l)).toBe(true);
    expect(sameLesson({ ...formOf(l), lokma: 4 }, l)).toBe(false);
  });
});

describe('the tilawat entry (HR-4)', () => {
  it('an untouched tilawat is never sent; a change is kept and saved by the same Save', async () => {
    const send = vi.fn(ok);
    const sendTilawat = vi.fn(tilawatOk);
    const c = make(day([student('a')]), send, sendTilawat);
    await c.save('a');
    expect(sendTilawat).not.toHaveBeenCalled();
    c.edit('a', 'SABAQ', { quality: 'GOOD' });
    c.edit('a', 'TILAWAT', { paraFrom: 5, pageFrom: 1, paraTo: 5, pageTo: 10, remark: ' ভালো ' });
    expect(readHifzDraft(key)?.entries['a:TILAWAT']).toMatchObject({
      state: 'draft',
      form: { paraFrom: 5, remark: ' ভালো ' },
    });
    expect(c.unsent('a')).toEqual(['SABAQ', 'TILAWAT']);
    expect(c.unsentCount()).toBe(2);
    await c.save('a');
    expect(send).toHaveBeenCalledTimes(1);
    expect(sendTilawat.mock.calls[0]![0]).toMatchObject({
      studentId: 'a',
      sectionId: 'sec-1',
      date: DATE,
      paraFrom: 5,
      pageTo: 10,
      remark: 'ভালো',
      baseVersion: null,
    });
    expect(c.entry('a', 'TILAWAT')).toMatchObject({
      status: { kind: 'idle' },
      baseVersion: 1,
      form: { remark: 'ভালো' },
    });
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('opens with the saved tilawat; a kept draft the server holds word for word is settled', () => {
    const saved = tilawatView({
      studentId: 'a',
      sectionId: 'sec-1',
      date: DATE,
      paraFrom: 2,
      pageFrom: null,
      paraTo: 3,
      pageTo: null,
      remark: 'মাশাআল্লাহ',
      submissionId: 'x',
      baseVersion: null,
    });
    const c = make(day([student('a', { tilawat: saved })]), ok, tilawatOk);
    expect(c.entry('a', 'TILAWAT')).toMatchObject({
      touched: true,
      baseVersion: 1,
      form: { paraFrom: 2, paraTo: 3, remark: 'মাশাআল্লাহ' },
    });
    c.edit('a', 'TILAWAT', { remark: 'মাশাআল্লাহ' });
    c.destroy();
    const again = make(day([student('a', { tilawat: saved })]), ok, tilawatOk);
    expect(again.entry('a', 'TILAWAT').status.kind).toBe('idle');
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('a lost connection keeps it and sends the same submission again', async () => {
    const sendTilawat = vi.fn((_: HifzTilawatInput): Promise<HifzTilawatResponse> =>
      Promise.reject(new NetworkError()),
    );
    const c = make(day([student('a')]), ok, sendTilawat);
    c.edit('a', 'TILAWAT', { remark: 'অসুস্থ' });
    await c.save('a');
    expect(c.entry('a', 'TILAWAT').status.kind).toBe('retrying');
    expect(readHifzDraft(key)?.entries['a:TILAWAT']?.state).toBe('pending');
    c.destroy();
    vi.useFakeTimers();
    const again = vi.fn(tilawatOk);
    const c2 = make(day([student('a')]), ok, again);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(again.mock.calls[0]![0].submissionId).toBe(sendTilawat.mock.calls[0]![0].submissionId);
    expect(c2.entry('a', 'TILAWAT').status.kind).toBe('idle');
  });

  it('a conflict with another remark: keep theirs, or keep mine on their version', async () => {
    const theirs = (input: HifzTilawatInput) =>
      tilawatView({ ...input, remark: 'অন্য মন্তব্য' }, 2);
    const sendTilawat = vi.fn((input: HifzTilawatInput): Promise<HifzTilawatResponse> => {
      if (input.baseVersion === null) {
        return Promise.reject(
          new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { tilawat: theirs(input) }),
        );
      }
      return Promise.resolve({ today: DATE, tilawat: tilawatView(input, 3), replayed: false });
    });
    const c = make(day([student('a')]), ok, sendTilawat);
    c.edit('a', 'TILAWAT', { remark: 'আমার মন্তব্য' });
    await c.save('a');
    const status = c.entry('a', 'TILAWAT').status;
    expect(status.kind).toBe('conflict');
    expect(status.kind === 'conflict' && status.theirs?.remark).toBe('অন্য মন্তব্য');
    await c.keepMine('a', 'TILAWAT');
    expect(sendTilawat.mock.calls[1]![0]).toMatchObject({ baseVersion: 2, remark: 'আমার মন্তব্য' });
    expect(c.entry('a', 'TILAWAT')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 3 });
  });

  it('a half span is not sent', async () => {
    const sendTilawat = vi.fn(tilawatOk);
    const c = make(day([student('a')]), ok, sendTilawat);
    c.edit('a', 'TILAWAT', { paraFrom: 4 });
    await c.save('a');
    expect(sendTilawat).not.toHaveBeenCalled();
    expect(c.entry('a', 'TILAWAT').status).toEqual({ kind: 'error', error: 'INVALID' });
  });

  it('starts where the last tilawat ended; drops pages without a para; long remarks refused', () => {
    expect(tilawatStart({ lastTilawat: null })).toEqual({
      paraFrom: 1,
      pageFrom: null,
      paraTo: 1,
      pageTo: null,
      remark: '',
    });
    expect(
      tilawatStart({
        lastTilawat: { date: '2026-11-13', paraFrom: 4, pageFrom: 2, paraTo: 5, pageTo: 7 },
      }),
    ).toMatchObject({ paraFrom: 5, pageFrom: 7, paraTo: 5, pageTo: 7 });
    expect(
      tilawatInput(
        { paraFrom: null, pageFrom: 3, paraTo: null, pageTo: 4, remark: '' },
        { studentId: 'a', sectionId: 's', date: DATE, submissionId: 'x', baseVersion: null },
      ),
    ).toMatchObject({ pageFrom: null, pageTo: null, remark: null });
    expect(
      tilawatFormProblems({
        paraFrom: null,
        pageFrom: null,
        paraTo: null,
        pageTo: null,
        remark: 'ক'.repeat(301),
      }),
    ).toEqual(['REMARK_LONG']);
  });
});

describe('lokma while old pages are still open (HR-14, review of #87)', () => {
  const base = {
    studentId: 'a',
    sectionId: 'sec-1',
    date: DATE,
    kind: 'SABAQ' as const,
    paraFrom: 1,
    pageFrom: 1,
    paraTo: 1,
    pageTo: 1,
    quality: 'GOOD' as const,
    submissionId: 'old-page',
    baseVersion: null,
  };

  it('a form that sends no lokma says the same as a lesson with one (nothing of it would change)', () => {
    const l = { ...view(base), lokma: 3 };
    expect(sameLesson({ ...formOf(l), lokma: null }, l)).toBe(true);
    expect(sameLesson({ ...formOf(l), lokma: null, mistakes: 1 }, l)).toBe(false);
  });

  it('an older page saved the same lesson without lokma first: mine goes on from it, silently', async () => {
    // The older page's save: everything the same, lokma not recorded (it never sends one).
    const theirs = view({ ...base }, 1);
    expect(theirs.lokma).toBeNull();
    const send = vi.fn((input: HifzLessonInput): Promise<HifzLessonResponse> => {
      if (input.baseVersion === null) {
        return Promise.reject(
          new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { lesson: theirs }),
        );
      }
      return Promise.resolve({ today: DATE, lesson: view(input, 2), replayed: false });
    });
    const c = make(day([student('a')]), send);
    c.edit('a', 'SABAQ', { quality: 'GOOD', lokma: 2 });
    await c.save('a');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toMatchObject({ baseVersion: 1, lokma: 2 });
    expect(c.entry('a', 'SABAQ')).toMatchObject({ status: { kind: 'idle' }, baseVersion: 2 });
    expect(c.entry('a', 'SABAQ').saved?.lokma).toBe(2);
    expect(countAllHifzDrafts()).toBe(0);
  });

  it('anything else different (or a lokma recorded by them) is still a conflict', async () => {
    for (const theirs of [view({ ...base, mistakes: 1 }, 1), view({ ...base, lokma: 1 }, 1)]) {
      const c = make(day([student('a')]), () =>
        Promise.reject(new ApiError(409, 'VERSION_CONFLICT', 'x', undefined, { lesson: theirs })),
      );
      c.edit('a', 'SABAQ', { quality: 'GOOD', lokma: 2 });
      await c.save('a');
      expect(c.entry('a', 'SABAQ').status.kind).toBe('conflict');
      c.destroy();
      store.clear();
    }
  });
});
