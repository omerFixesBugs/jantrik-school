import type {
  DiaryDay,
  DiaryEntryInput,
  DiaryEntryResponse,
  DiaryEntryView,
} from '@jantrik/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { DiaryDayController } from './day-controller';
import { countAllDiaryDrafts, readDiaryDraft, writeDiaryDraft, type DiaryDraftKey } from './drafts';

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
const TODAY = '2026-12-08';
const A = 'sec-a';
const B = 'sec-b';
const MATH = 'math';

const ref = (id: string) => ({ id, nameBn: id, nameEn: id, nameAr: null });
const person = { id: 'u', name: 'Teacher', nameBn: null };

const view = (
  input: Pick<
    DiaryEntryInput,
    'sectionId' | 'subjectId' | 'kind' | 'body' | 'dueOn' | 'submissionId'
  >,
  version = 1,
  over: Partial<DiaryEntryView> = {},
): DiaryEntryView => ({
  id: `e-${input.sectionId}-${input.subjectId ?? 'general'}-${input.kind}`,
  sectionId: input.sectionId,
  subject: input.subjectId ? ref(input.subjectId) : null,
  date: TODAY,
  kind: input.kind,
  body: input.body.trim(),
  dueOn: input.dueOn ?? null,
  status: 'LIVE',
  author: person,
  savedBy: person,
  editedAt: version > 1 ? '2026-12-08T05:00:00.000Z' : null,
  withdrawn: null,
  images: [],
  checks: null,
  version,
  submissionId: input.submissionId,
  updatedAt: '2026-12-08T05:00:00.000Z',
  ...over,
});

const day = (entries: DiaryEntryView[] = [], over: Partial<DiaryDay> = {}): DiaryDay => ({
  today: TODAY,
  date: TODAY,
  section: { id: A, name: 'ক', classLevel: { id: 'c9', nameBn: 'নবম', nameEn: 'Class 9' } },
  year: { start: '2026-01-01', end: '2026-12-31' },
  readOnly: null,
  lateEdit: false,
  writable: { from: '2026-12-06', to: TODAY },
  nonWorkingDay: null,
  nextWorkingDay: '2026-12-09',
  subjects: [{ ...ref(MATH), isActive: true, writable: true }],
  general: false,
  entries,
  siblings: [
    {
      section: { id: B, name: 'খ', classLevel: { id: 'c9', nameBn: 'নবম', nameEn: 'Class 9' } },
      subjectIds: [MATH],
      general: false,
      posted: {},
      entries: [],
    },
  ],
  ...over,
});

let ids = 0;
const make = (
  d: DiaryDay,
  send: (i: DiaryEntryInput) => Promise<DiaryEntryResponse>,
  withdraw: (id: string, reason: string) => Promise<DiaryEntryResponse> = () =>
    Promise.reject(new Error('no')),
) => {
  const c = new DiaryDayController(d, {
    userId: ME,
    tenantId: TENANT,
    send,
    withdraw,
    newId: () => `sub-${++ids}`,
    onChange: () => {},
  });
  c.start();
  return c;
};
const ok = (input: DiaryEntryInput, version = 1): Promise<DiaryEntryResponse> =>
  Promise.resolve({ today: TODAY, entry: view(input, version), replayed: false });
const draftKey = (sectionId = A, kind: 'HOMEWORK' | 'CLASSWORK' = 'HOMEWORK'): DiaryDraftKey => ({
  userId: ME,
  tenantId: TENANT,
  sectionId,
  subjectId: MATH,
  date: TODAY,
  kind,
});
const flush = () => new Promise((r) => setTimeout(r, 0));
const pair = { sectionId: A, subjectId: MATH };

beforeEach(() => store.clear());

describe('the diary day', () => {
  it('keeps every keystroke on the phone and sends only on Save; confirmed, nothing is left', async () => {
    const send = vi.fn(ok);
    const c = make(day(), send);
    c.edit(A, MATH, 'HOMEWORK', { body: 'অনুশীলনী ৩' });
    c.edit(A, MATH, 'HOMEWORK', { body: 'অনুশীলনী ৩.২', dueOn: '2026-12-09' });
    expect(send).not.toHaveBeenCalled();
    expect(readDiaryDraft(draftKey())).toMatchObject({
      body: 'অনুশীলনী ৩.২',
      dueOn: '2026-12-09',
      state: 'draft',
      baseVersion: null,
    });
    expect(c.unsentCount()).toBe(1);
    await c.save(pair, 'HOMEWORK');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        sectionId: A,
        subjectId: MATH,
        date: TODAY,
        kind: 'HOMEWORK',
        body: 'অনুশীলনী ৩.২',
        dueOn: '2026-12-09',
        baseVersion: null,
      }),
    );
    expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
      status: { kind: 'idle' },
      baseVersion: 1,
      saved: { body: 'অনুশীলনী ৩.২' },
    });
    expect(c.entry(A, MATH, 'HOMEWORK').savedAt).not.toBeNull();
    expect(readDiaryDraft(draftKey())).toBeNull();
    expect(c.unsentCount()).toBe(0);
    expect(c.dayEntries().map((e) => e.body)).toEqual(['অনুশীলনী ৩.২']);
  });

  it('an untouched kind is never sent; an empty text or a due day on class notes is refused before sending', async () => {
    const send = vi.fn(ok);
    const c = make(day(), send);
    await c.save(pair, 'HOMEWORK');
    await c.save(pair, 'CLASSWORK');
    expect(send).not.toHaveBeenCalled();
    c.edit(A, MATH, 'HOMEWORK', { body: '   ' });
    c.edit(A, MATH, 'CLASSWORK', { body: 'বীজগণিত', dueOn: '2026-12-09' });
    await c.save(pair, 'HOMEWORK');
    await c.save(pair, 'CLASSWORK');
    expect(send).not.toHaveBeenCalled();
    expect(c.entry(A, MATH, 'HOMEWORK').status).toEqual({ kind: 'error', error: 'EMPTY' });
    expect(c.entry(A, MATH, 'CLASSWORK').status).toEqual({
      kind: 'error',
      error: 'DUE_NOT_ALLOWED',
    });
    expect(c.problems()).toHaveLength(2);
  });

  it('a lost connection keeps it and sends it again (the same submission); the drafts count it', async () => {
    let online = false;
    const send = vi.fn((i: DiaryEntryInput) =>
      online ? ok(i) : Promise.reject(new NetworkError()),
    );
    const c = make(day(), send);
    c.edit(A, MATH, 'HOMEWORK', { body: 'পৃষ্ঠা ১২' });
    await c.save(pair, 'HOMEWORK');
    expect(c.entry(A, MATH, 'HOMEWORK').status.kind).toBe('retrying');
    expect(readDiaryDraft(draftKey())).toMatchObject({ state: 'pending' });
    expect(countAllDiaryDrafts()).toBe(1);
    const first = send.mock.calls[0]![0].submissionId;
    online = true;
    await c.retryAll();
    expect(send.mock.calls[1]![0].submissionId).toBe(first);
    expect(c.entry(A, MATH, 'HOMEWORK').status.kind).toBe('idle');
    expect(countAllDiaryDrafts()).toBe(0);
    c.destroy();
  });

  it('removes a draft only for the exact submission the server confirmed', async () => {
    let answer: (r: DiaryEntryResponse) => void = () => {};
    const send = vi.fn(
      (i: DiaryEntryInput) =>
        new Promise<DiaryEntryResponse>((r) => {
          answer = () => r({ today: TODAY, entry: view(i), replayed: false });
        }),
    );
    const c = make(day(), send);
    c.edit(A, MATH, 'HOMEWORK', { body: 'এক' });
    const saving = c.save(pair, 'HOMEWORK');
    // Typed again while the first save is on its way: the newer text stays on the phone.
    c.edit(A, MATH, 'HOMEWORK', { body: 'এক, দুই' });
    answer({} as DiaryEntryResponse);
    await saving;
    expect(readDiaryDraft(draftKey())).toMatchObject({ body: 'এক, দুই', baseVersion: 1 });
    expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
      status: { kind: 'draft' },
      baseVersion: 1,
    });
  });

  it('a pending draft is sent when its day opens', async () => {
    writeDiaryDraft(draftKey(), {
      body: 'পুরোনো',
      dueOn: null,
      baseVersion: null,
      submissionId: 'kept-1',
      state: 'pending',
    });
    const send = vi.fn(ok);
    const c = make(day(), send);
    expect(c.entry(A, MATH, 'HOMEWORK').form.body).toBe('পুরোনো');
    await flush();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'পুরোনো', submissionId: 'kept-1' }),
    );
    expect(readDiaryDraft(draftKey())).toBeNull();
  });

  it('a kept draft the server already holds word for word needs no send', () => {
    const saved = view({
      sectionId: A,
      subjectId: MATH,
      kind: 'HOMEWORK',
      body: 'একই',
      dueOn: null,
      submissionId: 's',
    });
    writeDiaryDraft(draftKey(), {
      body: 'একই',
      dueOn: null,
      baseVersion: 1,
      submissionId: 'kept-2',
      state: 'pending',
    });
    const send = vi.fn(ok);
    const c = make(day([saved]), send);
    expect(c.entry(A, MATH, 'HOMEWORK').status.kind).toBe('idle');
    expect(readDiaryDraft(draftKey())).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  describe('conflicts', () => {
    const theirs = (body: string, submissionId = 'theirs', version = 2) =>
      view(
        { sectionId: A, subjectId: MATH, kind: 'HOMEWORK', body, dueOn: null, submissionId },
        version,
      );
    const conflict = (entry: DiaryEntryView | null) =>
      new ApiError(409, 'VERSION_CONFLICT', 'conflict', undefined, { entry });

    it('settles silently when the saved entry says the same', async () => {
      const send = vi.fn(() => Promise.reject(conflict(theirs('একই'))));
      const c = make(day(), send);
      c.edit(A, MATH, 'HOMEWORK', { body: 'একই ' });
      await c.save(pair, 'HOMEWORK');
      expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
        status: { kind: 'idle' },
        baseVersion: 2,
      });
      expect(readDiaryDraft(draftKey())).toBeNull();
    });

    it("goes on from this phone's own earlier save whose answer was lost", async () => {
      let call = 0;
      const send = vi.fn((i: DiaryEntryInput) => {
        call++;
        if (call === 1) return Promise.reject(new NetworkError());
        if (call === 2)
          return Promise.reject(conflict(theirs('পুরোনো', send.mock.calls[0]![0].submissionId, 1)));
        return ok(i, 2);
      });
      const c = make(day(), send);
      c.edit(A, MATH, 'HOMEWORK', { body: 'পুরোনো' });
      await c.save(pair, 'HOMEWORK');
      c.edit(A, MATH, 'HOMEWORK', { body: 'নতুন' });
      await c.save(pair, 'HOMEWORK');
      expect(send).toHaveBeenCalledTimes(3);
      expect(send.mock.calls[2]![0]).toMatchObject({ body: 'নতুন', baseVersion: 1 });
      expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
        status: { kind: 'idle' },
        baseVersion: 2,
      });
      c.destroy();
    });

    it('otherwise asks: keep mine (from their version) or keep theirs', async () => {
      const send = vi.fn((i: DiaryEntryInput) =>
        i.baseVersion === 2 ? ok(i, 3) : Promise.reject(conflict(theirs('অন্য কেউ'))),
      );
      const c = make(day(), send);
      c.edit(A, MATH, 'HOMEWORK', { body: 'আমার' });
      await c.save(pair, 'HOMEWORK');
      expect(c.entry(A, MATH, 'HOMEWORK').status).toMatchObject({
        kind: 'conflict',
        theirs: { body: 'অন্য কেউ' },
      });
      expect(readDiaryDraft(draftKey())).toMatchObject({ body: 'আমার', state: 'draft' });
      await c.keepMine(A, MATH, 'HOMEWORK');
      expect(send.mock.calls.at(-1)![0]).toMatchObject({ body: 'আমার', baseVersion: 2 });
      expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
        status: { kind: 'idle' },
        baseVersion: 3,
      });

      c.edit(A, MATH, 'HOMEWORK', { body: 'আবার আমার' });
      send.mockImplementationOnce(() => Promise.reject(conflict(theirs('তাদের', 'x', 4))));
      await c.save(pair, 'HOMEWORK');
      c.keepTheirs(A, MATH, 'HOMEWORK');
      expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
        status: { kind: 'idle' },
        form: { body: 'তাদের' },
        baseVersion: 4,
      });
      expect(readDiaryDraft(draftKey())).toBeNull();
    });
  });

  it('a photo change (diary item 11) updates the saved entry only: its text, version and draft stay', async () => {
    const c = make(day(), vi.fn(ok));
    c.edit(A, MATH, 'HOMEWORK', { body: 'বোর্ডের ছবি দেখো' });
    await c.save(pair, 'HOMEWORK');
    const saved = c.entry(A, MATH, 'HOMEWORK').saved!;
    c.edit(A, MATH, 'HOMEWORK', { body: 'বোর্ডের ছবি দেখো, আর পাতা ২০' });
    const image = { position: 1, id: 'f-1', width: 1600, height: 1200 };
    c.photosChanged([
      { ...saved, images: [image] },
      { ...saved, id: 'someone-else' },
    ]);
    const now = c.entry(A, MATH, 'HOMEWORK');
    expect(now.saved).toMatchObject({
      id: saved.id,
      body: saved.body,
      version: 1,
      images: [image],
    });
    expect(now.form.body).toBe('বোর্ডের ছবি দেখো, আর পাতা ২০');
    expect(now.status.kind).toBe('draft');
  });

  it('a retry answered with the entry withdrawn since: off the page, the day free again', async () => {
    const send = vi.fn((i: DiaryEntryInput) =>
      Promise.resolve({
        today: TODAY,
        entry: view(i, 2, {
          status: 'WITHDRAWN',
          withdrawn: { at: '2026-12-08T06:00:00.000Z', by: person, reason: 'ভুল' },
        }),
        replayed: true,
      }),
    );
    const c = make(day(), send);
    c.edit(A, MATH, 'HOMEWORK', { body: 'ভুল কাজ' });
    await c.save(pair, 'HOMEWORK');
    expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({
      status: { kind: 'idle' },
      saved: null,
      baseVersion: null,
      form: { body: '' },
    });
    expect(c.dayEntries().map((e) => e.status)).toEqual(['WITHDRAWN']);
    expect(readDiaryDraft(draftKey())).toBeNull();
  });

  it('withdrawing frees the day; a refused withdrawal is the caller’s to show', async () => {
    const live = view({
      sectionId: A,
      subjectId: MATH,
      kind: 'HOMEWORK',
      body: 'পুরোনো',
      dueOn: null,
      submissionId: 's',
    });
    const withdraw = vi.fn((id: string, reason: string) =>
      Promise.resolve({
        today: TODAY,
        entry: {
          ...live,
          id,
          status: 'WITHDRAWN' as const,
          version: 2,
          withdrawn: { at: '2026-12-08T06:00:00.000Z', by: person, reason },
        },
        replayed: false,
      }),
    );
    const c = make(day([live]), vi.fn(ok), withdraw);
    await c.withdraw(live, 'ভুল শাখা');
    expect(withdraw).toHaveBeenCalledWith(live.id, 'ভুল শাখা');
    expect(c.entry(A, MATH, 'HOMEWORK')).toMatchObject({ saved: null, baseVersion: null });
    expect(c.dayEntries()).toEqual([expect.objectContaining({ id: live.id, status: 'WITHDRAWN' })]);
    withdraw.mockRejectedValueOnce(new ApiError(403, 'EDIT_WINDOW_CLOSED', 'closed'));
    await expect(c.withdraw(live, 'আবার')).rejects.toBeInstanceOf(ApiError);
  });

  it('"also post to" copies the text to the ticked section, its own entry and request', async () => {
    const send = vi.fn(ok);
    const c = make(day(), send);
    c.edit(A, MATH, 'HOMEWORK', { body: 'দুই শাখায়', dueOn: '2026-12-10' });
    await c.save(pair, 'HOMEWORK', [B]);
    expect(send.mock.calls.map((x) => [x[0].sectionId, x[0].body, x[0].dueOn])).toEqual([
      [A, 'দুই শাখায়', '2026-12-10'],
      [B, 'দুই শাখায়', '2026-12-10'],
    ]);
    expect(send.mock.calls[0]![0].submissionId).not.toBe(send.mock.calls[1]![0].submissionId);
    expect(c.entry(B, MATH, 'HOMEWORK')).toMatchObject({
      status: { kind: 'idle' },
      baseVersion: 1,
    });
    expect(countAllDiaryDrafts()).toBe(0);
    // A section this person does not write there is never sent.
    c.edit(A, MATH, 'CLASSWORK', { body: 'শুধু ক' });
    await c.save(pair, 'CLASSWORK', ['sec-other']);
    expect(send.mock.calls.at(-1)![0]).toMatchObject({ sectionId: A, kind: 'CLASSWORK' });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('a draft kept for a pair no longer writable is shown refused, never dropped silently', () => {
    writeDiaryDraft(
      { ...draftKey(), subjectId: 'old-subject' },
      { body: 'রাখা', dueOn: null, baseVersion: null, submissionId: 'k', state: 'draft' },
    );
    const c = make(day(), vi.fn(ok));
    expect(c.problems().map((e) => [e.subjectId, e.status])).toEqual([
      ['old-subject', { kind: 'error', error: 'READ_ONLY' }],
    ]);
    c.keepTheirs(A, 'old-subject', 'HOMEWORK');
    expect(c.problems()).toEqual([]);
    expect(countAllDiaryDrafts()).toBe(0);
  });
  describe('drafts are never lost, sent half-typed or sent twice', () => {
    it('Save sends only the kind of its composer: the other kind’s half-typed text stays here, uncopied', async () => {
      const send = vi.fn(ok);
      const c = make(day(), send);
      c.edit(A, MATH, 'CLASSWORK', { body: 'অর্ধেক লেখা' });
      c.edit(A, MATH, 'HOMEWORK', { body: 'অনুশীলনী ৪' });
      await c.save(pair, 'HOMEWORK', [B]);
      expect(send.mock.calls.map((x) => [x[0].sectionId, x[0].kind])).toEqual([
        [A, 'HOMEWORK'],
        [B, 'HOMEWORK'],
      ]);
      expect(c.entry(A, MATH, 'CLASSWORK').status.kind).toBe('draft');
      expect(c.entry(B, MATH, 'CLASSWORK').status.kind).toBe('idle');
      expect(readDiaryDraft(draftKey(A, 'CLASSWORK'))).toMatchObject({
        body: 'অর্ধেক লেখা',
        state: 'draft',
      });
      expect(readDiaryDraft(draftKey(B, 'CLASSWORK'))).toBeNull();
    });

    it('a day left with a send on its way never retries, nor writes over the day opened again', async () => {
      vi.useFakeTimers();
      try {
        let fail: (e: unknown) => void = () => {};
        const send = vi.fn(
          (_i: DiaryEntryInput) =>
            new Promise<DiaryEntryResponse>((_r, reject) => {
              fail = reject;
            }),
        );
        const old = make(day(), send);
        old.edit(A, MATH, 'HOMEWORK', { body: 'A' });
        const saving = old.save(pair, 'HOMEWORK');
        // Back to the list while it is sending, then the day again: "AB" typed there.
        old.destroy();
        // (Its own sends never answer here: only the old day's writes are looked at.)
        const again = make(
          day(),
          vi.fn(() => new Promise<DiaryEntryResponse>(() => {})),
        );
        expect(again.entry(A, MATH, 'HOMEWORK').form.body).toBe('A');
        again.edit(A, MATH, 'HOMEWORK', { body: 'AB' });
        fail(new NetworkError());
        await saving;
        expect(readDiaryDraft(draftKey())).toMatchObject({ body: 'AB', state: 'draft' });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(send).toHaveBeenCalledTimes(1);
        expect(readDiaryDraft(draftKey())).toMatchObject({ body: 'AB' });
        again.destroy();
      } finally {
        vi.useRealTimers();
      }
    });

    it('started again after its cleanup (React’s StrictMode in development): it works as before', async () => {
      const send = vi.fn(ok);
      const c = make(day(), send);
      c.destroy();
      c.start();
      c.edit(A, MATH, 'HOMEWORK', { body: 'অনুশীলনী ৫' });
      expect(readDiaryDraft(draftKey())).toMatchObject({ body: 'অনুশীলনী ৫', state: 'draft' });
      await c.save(pair, 'HOMEWORK');
      expect(send).toHaveBeenCalledTimes(1);
      expect(c.entry(A, MATH, 'HOMEWORK').status.kind).toBe('idle');
      c.destroy();
    });

    it('a change typed after Save stays a draft when that send fails: never sent by itself on reopening', async () => {
      let fail: (e: unknown) => void = () => {};
      const send = vi.fn(
        (_i: DiaryEntryInput) =>
          new Promise<DiaryEntryResponse>((_r, reject) => {
            fail = reject;
          }),
      );
      const c = make(day(), send);
      c.edit(A, MATH, 'HOMEWORK', { body: 'সংরক্ষিত' });
      const saving = c.save(pair, 'HOMEWORK');
      c.edit(A, MATH, 'HOMEWORK', { body: 'সংরক্ষিত, আর আধখানা' });
      fail(new NetworkError());
      await saving;
      expect(c.entry(A, MATH, 'HOMEWORK').status.kind).toBe('draft');
      expect(readDiaryDraft(draftKey())).toMatchObject({
        body: 'সংরক্ষিত, আর আধখানা',
        state: 'draft',
      });
      c.destroy();
      const reopened = vi.fn(ok);
      make(day(), reopened);
      await flush();
      expect(reopened).not.toHaveBeenCalled();
    });

    it('Send now sends what was saved and not sent, never a draft; the banner counts each', async () => {
      let down = true;
      const send = vi.fn((i: DiaryEntryInput) =>
        down ? Promise.reject(new NetworkError()) : ok(i),
      );
      const c = make(day(), send);
      c.edit(A, MATH, 'HOMEWORK', { body: 'সংরক্ষিত' });
      await c.save(pair, 'HOMEWORK');
      c.edit(A, MATH, 'CLASSWORK', { body: 'আধখানা' });
      expect([c.statusCount('retrying'), c.statusCount('draft'), c.unsentCount()]).toEqual([
        1, 1, 2,
      ]);
      down = false;
      await c.retryAll();
      expect(send.mock.calls.map((x) => x[0].kind)).toEqual(['HOMEWORK', 'HOMEWORK']);
      expect([c.statusCount('retrying'), c.statusCount('draft')]).toEqual([0, 1]);
      c.destroy();
    });

    it('a copy to a section that already has the entry goes on from its version', async () => {
      const there = view(
        {
          sectionId: B,
          subjectId: MATH,
          kind: 'HOMEWORK',
          body: 'খ-এর পুরোনো',
          dueOn: null,
          submissionId: 'b-1',
        },
        3,
      );
      const d = day();
      const send = vi.fn((i: DiaryEntryInput) => ok(i, (i.baseVersion ?? 0) + 1));
      const c = make({ ...d, siblings: [{ ...d.siblings[0]!, entries: [there] }] }, send);
      expect(c.entry(B, MATH, 'HOMEWORK').saved).toMatchObject({ version: 3 });
      c.edit(A, MATH, 'HOMEWORK', { body: 'দুই শাখায় নতুন' });
      await c.save(pair, 'HOMEWORK', [B]);
      expect(send.mock.calls[1]![0]).toMatchObject({ sectionId: B, baseVersion: 3 });
      expect(c.entry(B, MATH, 'HOMEWORK')).toMatchObject({
        status: { kind: 'idle' },
        baseVersion: 4,
      });
    });
  });
});
