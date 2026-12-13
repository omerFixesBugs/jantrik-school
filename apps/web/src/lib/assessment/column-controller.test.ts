import type {
  AssessmentGridView,
  AssessmentMarkView,
  SaveAssessmentMarksResult,
} from '@jantrik/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { AUTOSAVE_MS, ColumnController } from './column-controller';
import { readColumnDraft, writeColumnDraft, type ColumnDraft } from './column-drafts';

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
  document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
});

const ME = 'user-me';
const KEY = { userId: ME, tenantId: 't1', assessmentId: 'ct1' };
const S1 = 'student-1';
const S2 = 'student-2';
const S3 = 'student-3';

type Marks = Record<string, number | 'ABSENT' | { madeUp: number }>;

const marksOf = (marks: Marks): AssessmentMarkView[] =>
  Object.entries(marks).map(([studentId, m]) => ({
    assessmentId: 'ct1',
    studentId,
    scoreH: typeof m === 'number' ? m * 100 : null,
    absent: typeof m !== 'number',
    madeUpH: typeof m === 'object' ? m.madeUp * 100 : null,
  }));

/** Bangla in 6 ক: one class test (full 20, held 10 June) under a scheme with `rule`. */
function grid(
  version: number,
  marks: Marks,
  opts: {
    students?: string[];
    rule?: 'EXCLUDED' | 'MAKE_UP';
    leftOn?: Record<string, string>;
    by?: string;
  } = {},
): AssessmentGridView {
  const students = opts.students ?? [S1, S2];
  return {
    academicYearId: 'y1',
    section: {
      id: 'sec1',
      name: 'ক',
      classLevel: { id: 'c6', code: 'CLASS_6', nameBn: 'ষষ্ঠ', nameEn: 'Six' },
    },
    subject: { id: 'sub1', code: 'BAN', nameBn: 'বাংলা', nameEn: 'Bangla' },
    scheme: {
      id: 'sch1',
      nameBn: 'স্কিম',
      nameEn: 'Scheme',
      version: 0,
      content: {
        terms: [
          {
            key: 'annual',
            nameBn: 'বার্ষিক',
            nameEn: 'Annual',
            weight: 100,
            components: [
              {
                key: 'ct',
                kind: 'CLASS_TEST',
                nameBn: 'শ্রেণি পরীক্ষা',
                nameEn: 'Class tests',
                fullMarks: 20,
                instances: 3,
                aggregation: 'AVERAGE',
                bestN: null,
                weight: 20,
                absentRule: opts.rule ?? 'EXCLUDED',
              },
            ],
          },
        ],
      },
    } as AssessmentGridView['scheme'],
    assessments: [
      {
        id: 'ct1',
        schemeId: 'sch1',
        termKey: 'annual',
        componentKey: 'ct',
        title: 'CT 1',
        heldOn: '2026-06-10',
        fullMarks: 20,
        version,
        updatedAt: '2026-06-10T08:00:00.000Z',
        updatedById: opts.by ?? null,
      },
    ],
    students: students.map((id, i) => ({
      studentId: id,
      studentCode: `S-${i}`,
      nameBn: null,
      nameEn: id,
      roll: i + 1,
      leftOn: opts.leftOn?.[id] ?? null,
    })),
    marks: marksOf(marks),
    canEdit: true,
  };
}

const result = (g: AssessmentGridView): SaveAssessmentMarksResult => ({
  assessment: g.assessments[0]!,
  marks: g.marks,
  replayed: false,
});
const conflict = (g: AssessmentGridView) =>
  new ApiError(409, 'VERSION_CONFLICT', 'Changed', undefined, { column: result(g) });

interface Put {
  baseVersion: number;
  submissionId: string;
  entries: { studentId: string; value: string; madeUp: string | null }[];
}

/** A scripted API: GETs answer `current`; each PUT takes the next scripted answer. */
function harness(current: AssessmentGridView) {
  const puts: Put[] = [];
  const answers: ((put: Put) => Promise<SaveAssessmentMarksResult>)[] = [];
  const state = { current };
  const api = vi.fn(async (_path: string, init?: { method?: string; json?: unknown }) => {
    if (!init?.method) return state.current;
    const put = init.json as Put;
    puts.push(put);
    const next = answers.shift();
    if (!next) throw new Error(`unexpected PUT ${puts.length}`);
    return next(put);
  });
  const controller = new ColumnController({
    api: api as never,
    ...KEY,
    sectionId: 'sec1',
    subjectId: 'sub1',
    locale: 'en',
  });
  /** The server accepts the PUT: version + 1 and the values it carried. */
  const accept = (put: Put) => {
    const marks: Marks = {};
    for (const e of put.entries) {
      if (e.value === '') continue;
      marks[e.studentId] =
        e.value === 'a' ? (e.madeUp ? { madeUp: Number(e.madeUp) } : 'ABSENT') : Number(e.value);
    }
    const before = state.current;
    state.current = grid(before.assessments[0]!.version + 1, marks, {
      students: before.students.map((s) => s.studentId),
      rule: before.scheme!.content.terms[0]!.components[0]!.absentRule as 'MAKE_UP',
      by: ME,
    });
    return Promise.resolve(result(state.current));
  };
  return { api, controller, puts, answers, state, accept };
}

const draft = (patch: Partial<ColumnDraft>): ColumnDraft => ({
  v: 1,
  ...KEY,
  sectionId: 'sec1',
  subjectId: 'sub1',
  baseVersion: 1,
  submissionId: 'old-submission',
  values: { [S1]: '15', [S2]: '' },
  madeUp: { [S1]: '', [S2]: '' },
  roster: [
    { id: S1, roll: 1, nameBn: null, nameEn: S1 },
    { id: S2, roll: 2, nameBn: null, nameEn: S2 },
  ],
  state: 'draft',
  updatedAt: Date.now(),
  ...patch,
});

const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

beforeEach(() => {
  store.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('entering a column', () => {
  it('saves the whole column after a pause; the phone copy goes once the server has it', async () => {
    const h = harness(grid(0, {}));
    await h.controller.load();
    expect(h.controller.getSnapshot().sync).toEqual({ kind: 'saved', at: null });
    h.controller.setValue(S1, '১৫');
    h.controller.toggleAbsent(S2);
    expect(readColumnDraft(KEY)?.values).toEqual({ [S1]: '১৫', [S2]: 'a' });
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.puts[0]).toMatchObject({
      baseVersion: 0,
      entries: [
        { studentId: S1, value: '১৫', madeUp: null },
        { studentId: S2, value: 'a', madeUp: null },
      ],
    });
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
    expect(readColumnDraft(KEY)).toBeNull();
  });

  it('never sends a cell that does not parse, nor a make-up mark without the rule', async () => {
    const h = harness(grid(0, {}));
    await h.controller.load();
    h.controller.setValue(S1, '25');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(h.puts).toHaveLength(0);
    expect(h.controller.invalidCount()).toBe(1);
    h.controller.toggleAbsent(S1);
    h.controller.setMadeUp(S1, '12');
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.puts[0]!.entries[0]).toEqual({ studentId: S1, value: 'a', madeUp: null });
  });

  it('sends the make-up mark of an absent student under MAKE_UP', async () => {
    const h = harness(grid(0, {}, { rule: 'MAKE_UP' }));
    await h.controller.load();
    h.controller.toggleAbsent(S1);
    h.controller.setMadeUp(S1, '12');
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.puts[0]!.entries[0]).toEqual({ studentId: S1, value: 'a', madeUp: '12' });
  });

  it('knows a student who left before the column was held', async () => {
    const h = harness(grid(0, {}, { leftOn: { [S2]: '2026-06-01' } }));
    await h.controller.load();
    expect(h.controller.leftBefore(S1)).toBe(false);
    expect(h.controller.leftBefore(S2)).toBe(true);
  });
});

describe('a version conflict', () => {
  it('with the server holding what this phone sent is resolved silently', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '15');
    // The first save reaches the server but its answer is lost.
    h.answers.push(async (put) => {
      await h.accept(put);
      throw new NetworkError();
    });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(h.controller.getSnapshot().sync.kind).toBe('retrying');
    h.controller.setValue(S2, '18');
    h.answers.push(() => Promise.reject(conflict(h.state.current)));
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
    expect(h.puts.at(-1)).toMatchObject({
      baseVersion: 2,
      entries: [{ value: '15' }, { value: '18' }],
    });
  });

  it('with marks this phone never sent asks the teacher; "keep theirs" shows them', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '15');
    const theirs = grid(4, { [S1]: 9, [S2]: 'ABSENT' });
    h.answers.push(() => Promise.reject(conflict(theirs)));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.controller.getSnapshot().sync.kind).toBe('conflict');
    h.controller.keepTheirs();
    const s = h.controller.getSnapshot();
    expect(s.draft?.values).toEqual({ [S1]: '9', [S2]: 'a' });
    expect(s.draft?.baseVersion).toBe(4);
    expect(readColumnDraft(KEY)).toBeNull();
  });
});

describe('a draft left on this phone', () => {
  it('never overwrites marks saved since by someone else', async () => {
    writeColumnDraft(draft({ baseVersion: 1 }));
    const h = harness(grid(3, { [S1]: 7 }));
    await h.controller.load();
    expect(h.controller.getSnapshot().sync.kind).toBe('conflict');
    expect(h.puts).toHaveLength(0);
  });

  it('holding exactly what the server has is simply dropped', async () => {
    writeColumnDraft(draft({ baseVersion: 1 }));
    const h = harness(grid(3, { [S1]: 15 }));
    await h.controller.load();
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
    expect(readColumnDraft(KEY)).toBeNull();
  });

  it('sent but unanswered goes again at once', async () => {
    writeColumnDraft(draft({ baseVersion: 1, state: 'pending' }));
    const h = harness(grid(1, {}));
    h.answers.push(h.accept);
    await h.controller.load();
    await flushPromises();
    expect(h.puts[0]).toMatchObject({ submissionId: 'old-submission', baseVersion: 1 });
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
  });
});

describe('a changed roster', () => {
  it("keeps typed marks and a newcomer's saved one", async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '15');
    h.state.current = grid(1, { [S3]: 11 }, { students: [S1, S3] });
    h.answers.push(() => Promise.reject(new ApiError(409, 'ROSTER_CHANGED', 'Changed')));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    const s = h.controller.getSnapshot();
    expect(s.sync).toEqual({ kind: 'roster-changed', added: 1, removed: 1 });
    expect(s.draft?.values).toEqual({ [S1]: '15', [S3]: '11' });
  });
});

describe('review of #116', () => {
  it('a sent draft is never sent again before the grid loads (its make-up mark stays)', async () => {
    writeColumnDraft(
      draft({
        baseVersion: 1,
        state: 'pending',
        values: { [S1]: 'a', [S2]: '' },
        madeUp: { [S1]: '12', [S2]: '' },
      }),
    );
    const h = harness(grid(1, {}, { rule: 'MAKE_UP' }));
    const online = h.api.getMockImplementation()!;
    h.api.mockImplementation(async () => {
      throw new NetworkError();
    });
    await h.controller.load();
    expect(h.controller.getSnapshot().sync.kind).toBe('retrying');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.puts).toHaveLength(0);
    h.api.mockImplementation(online);
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(4_000);
    await flushPromises();
    expect(h.puts).toHaveLength(1);
    expect(h.puts[0]!.entries[0]).toEqual({ studentId: S1, value: 'a', madeUp: '12' });
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
  });

  it("an earlier send's marks restored by someone else are not taken for ours", async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '5');
    h.answers.push(async (put) => {
      await h.accept(put);
      throw new NetworkError();
    });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    h.controller.setValue(S1, '7');
    // The office put back exactly what the first send carried.
    h.answers.push(() => Promise.reject(conflict(grid(5, { [S1]: 5 }, { by: 'office' }))));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.controller.getSnapshot().sync.kind).toBe('conflict');
    expect(h.puts).toHaveLength(2);
  });

  it('after a roster change the merged column is saved without typing', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '15');
    h.state.current = grid(1, {}, { students: [S1, S3] });
    h.answers.push(() => Promise.reject(new ApiError(409, 'ROSTER_CHANGED', 'Changed')));
    h.answers.push(h.accept);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.controller.getSnapshot().sync.kind).toBe('roster-changed');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.puts.at(-1)!.entries.map((e) => e.studentId)).toEqual([S1, S3]);
    expect(h.controller.getSnapshot().sync.kind).toBe('saved');
  });

  it('a student found to have left: the grid is loaded again and the student named', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S2, '9');
    h.state.current = grid(1, {}, { leftOn: { [S2]: '2026-06-01' } });
    h.answers.push(() =>
      Promise.reject(new ApiError(422, 'LEFT_BEFORE', 'Left', undefined, { studentId: S2 })),
    );
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await flushPromises();
    expect(h.controller.getSnapshot().sync).toMatchObject({
      kind: 'error',
      code: 'LEFT_BEFORE',
      studentId: S2,
    });
    expect(h.controller.leftBefore(S2)).toBe(true);
    h.controller.clear(S2);
    expect(h.controller.getSnapshot().draft?.values[S2]).toBe('');
  });
});

describe('review round 2 of #116', () => {
  it('retrying the same cells keeps the earlier sends recognisable', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '5');
    // Saved, but the answer is lost.
    h.answers.push(async (put) => {
      await h.accept(put);
      throw new NetworkError();
    });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    h.controller.setValue(S1, '7');
    for (let i = 0; i < 6; i++) h.answers.push(() => Promise.reject(new NetworkError()));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 2_000 + 4_000 + 8_000 + 15_000 + 30_000);
    await flushPromises();
    expect(h.puts).toHaveLength(7);
    expect(readColumnDraft(KEY)!.sent!.map((c) => c.values[S1])).toEqual(['5', '7']);
  });

  it("a leaver's changed mark can go back to the saved one", async () => {
    const h = harness(grid(1, { [S2]: 15 }, { leftOn: { [S2]: '2026-06-01' } }));
    await h.controller.load();
    expect(h.controller.changed(S2)).toBe(false);
    h.controller.setValue(S2, '16');
    expect(h.controller.changed(S2)).toBe(true);
    h.controller.restore(S2);
    expect(h.controller.getSnapshot().draft?.values[S2]).toBe('15');
    expect(h.controller.changed(S2)).toBe(false);
  });

  it('a retry due after an edit sends nothing until the pause is over', async () => {
    const h = harness(grid(1, {}));
    await h.controller.load();
    h.controller.setValue(S1, '5');
    h.answers.push(() => Promise.reject(new NetworkError()));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(h.controller.getSnapshot().sync.kind).toBe('retrying');
    // Typed mid-retry: 25 of 20 does not parse, so nothing goes.
    h.controller.setValue(S1, '25');
    await vi.advanceTimersByTimeAsync(10_000);
    await flushPromises();
    expect(h.puts).toHaveLength(1);
    expect(h.controller.getSnapshot().sync.kind).toBe('local');
  });
});
