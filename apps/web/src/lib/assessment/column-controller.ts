import {
  parseMarks,
  toBanglaDigits,
  type AssessmentGridView,
  type AssessmentInstanceView,
  type AssessmentMarkView,
  type ParsedMarks,
  type SaveAssessmentMarksResult,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { randomId } from '@/lib/uuid';
import {
  readColumnDraft,
  removeColumnDraft,
  removeColumnDraftIfConfirmed,
  writeColumnDraft,
  type ColumnCells,
  type ColumnDraft,
  type ColumnDraftKey,
} from './column-drafts';

/** One column as the teacher enters it: the grid it belongs to and its saved marks. */
export interface ColumnView {
  grid: AssessmentGridView;
  column: AssessmentInstanceView;
  marks: AssessmentMarkView[];
  /** The part's name in the scheme. */
  part: { nameBn: string; nameEn: string } | null;
  /** Under the MAKE_UP rule an absent student may get a make-up mark. */
  makeUp: boolean;
}

export type ColumnSync =
  | { kind: 'loading' }
  /** The column can't be loaded and there is no draft on this phone. */
  | { kind: 'unavailable'; error: unknown }
  /** The server has exactly this; `at` is its last save (null: nothing entered yet). */
  | { kind: 'saved'; at: string | null }
  /** Changed on this phone; it will be saved in a moment (or a cell needs fixing first). */
  | { kind: 'local' }
  | { kind: 'sending' }
  /** Could not reach the server; tries again at `at` (epoch ms), or once back online. */
  | { kind: 'retrying'; at: number }
  /** Saved meanwhile by someone else (or this teacher on another phone): the teacher chooses. */
  | { kind: 'conflict'; server: SaveAssessmentMarksResult }
  /** Students joined or left; marks were kept for those still here. */
  | { kind: 'roster-changed'; added: number; removed: number }
  /** Refused for a reason retrying won't fix (`studentId`: the student it is about). */
  | { kind: 'error'; code: string | undefined; status?: number; studentId?: string };

export interface ColumnState {
  view: ColumnView | null;
  draft: ColumnDraft | null;
  sync: ColumnSync;
}

export interface ColumnOptions {
  api: <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
  userId: string;
  tenantId: string;
  sectionId: string;
  subjectId: string;
  assessmentId: string;
  locale: 'bn' | 'en';
  onSaved?: () => void;
}

const RETRY_DELAYS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000];
/** States "Save now" (and the pause after typing) may send from. */
const SENDABLE = new Set<ColumnSync['kind']>(['local', 'roster-changed', 'error']);
export const AUTOSAVE_MS = 3_000;

const isTransient = (e: unknown) =>
  e instanceof NetworkError || (e instanceof ApiError && (e.status >= 500 || e.status === 429));

function hundredthsText(h: number | null, locale: 'bn' | 'en'): string {
  if (h === null) return '';
  const whole = Math.floor(h / 100);
  const cents = h % 100;
  const text =
    cents === 0 ? String(whole) : `${whole}.${String(cents).padStart(2, '0').replace(/0$/, '')}`;
  return locale === 'bn' ? toBanglaDigits(text) : text;
}

/** What the server holds for the column, as the teacher would type it. */
function cellsOf(
  marks: AssessmentMarkView[],
  roster: { id: string }[],
  locale: 'bn' | 'en',
): ColumnCells {
  const by = new Map(marks.map((m) => [m.studentId, m]));
  const values: Record<string, string> = {};
  const madeUp: Record<string, string> = {};
  for (const { id } of roster) {
    const m = by.get(id);
    values[id] = !m
      ? ''
      : m.absent
        ? locale === 'bn'
          ? 'অ'
          : 'a'
        : hundredthsText(m.scoreH, locale);
    madeUp[id] = m?.absent ? hundredthsText(m.madeUpH, locale) : '';
  }
  return { values, madeUp };
}

const rosterOf = (grid: AssessmentGridView) =>
  grid.students.map((s) => ({ id: s.studentId, roll: s.roll, nameBn: s.nameBn, nameEn: s.nameEn }));

/** The column within a freshly loaded grid (null: it was deleted). */
export function columnViewOf(grid: AssessmentGridView, id: string): ColumnView | null {
  const column = grid.assessments.find((a) => a.id === id);
  if (!column) return null;
  const part =
    grid.scheme?.id === column.schemeId
      ? grid.scheme.content.terms
          .find((t) => t.key === column.termKey)
          ?.components.find((c) => c.key === column.componentKey)
      : undefined;
  return {
    grid,
    column,
    marks: grid.marks.filter((m) => m.assessmentId === id),
    part: part ? { nameBn: part.nameBn, nameEn: part.nameEn } : null,
    makeUp: part?.absentRule === 'MAKE_UP',
  };
}

const savedSync = (view: ColumnView): ColumnSync => ({
  kind: 'saved',
  at: view.marks.length > 0 ? view.column.updatedAt : null,
});

/** A cell as the server would store it, for comparing two sets of typed values. */
function canonical(cells: ColumnCells, id: string, fullMarks: number, makeUp: boolean): string {
  const v = parseMarks(cells.values[id] ?? '', fullMarks);
  const one = (p: ParsedMarks, text: string) =>
    p.kind === 'marks' ? `m${p.hundredths}` : p.kind === 'invalid' ? `x${text}` : p.kind;
  const base = one(v, cells.values[id] ?? '');
  if (!makeUp || v.kind !== 'absent') return base;
  const text = cells.madeUp[id] ?? '';
  return `${base}/${one(parseMarks(text, fullMarks), text)}`;
}

function sameCells(a: ColumnCells, b: ColumnCells, view: ColumnView, roster: { id: string }[]) {
  const { fullMarks } = view.column;
  return roster.every(
    ({ id }) =>
      canonical(a, id, fullMarks, view.makeUp) === canonical(b, id, fullMarks, view.makeUp),
  );
}

/**
 * One column of small-assessment marks being entered, like MarkSheetController: every keystroke
 * goes to the phone at once with a new submissionId; after a short pause the whole column is
 * saved (only when every cell parses); only the server's answer for that exact submissionId
 * removes the phone's copy; network errors retry with backoff; a conflict is settled silently
 * only when this user saved it last and it holds exactly what one of our own unanswered sends
 * carried, otherwise the teacher chooses.
 */
export class ColumnController {
  private state: ColumnState = { view: null, draft: null, sync: { kind: 'loading' } };
  private readonly listeners = new Set<() => void>();
  private attempt = 0;
  private inflight = false;
  private sends = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private autosave: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly o: ColumnOptions) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;

  private set(patch: Partial<ColumnState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private get key(): ColumnDraftKey {
    const { userId, tenantId, assessmentId } = this.o;
    return { userId, tenantId, assessmentId };
  }

  private persist(draft: ColumnDraft, sync?: ColumnSync) {
    writeColumnDraft(draft);
    this.set(sync ? { draft, sync } : { draft });
  }

  start() {
    this.disposed = false;
    window.addEventListener('online', this.onWake);
    document.addEventListener('visibilitychange', this.onVisible);
    void this.load();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.autosave);
    window.removeEventListener('online', this.onWake);
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  private onWake = () => {
    if (this.state.sync.kind === 'retrying') this.retry();
    else if (this.state.sync.kind === 'unavailable' || (!this.state.view && this.state.draft))
      void this.load();
  };
  private onVisible = () => {
    if (document.visibilityState === 'visible') this.onWake();
    else if (this.state.sync.kind === 'local') this.flush();
  };

  private fetchGrid() {
    const q = new URLSearchParams({ sectionId: this.o.sectionId, subjectId: this.o.subjectId });
    return this.o.api<AssessmentGridView>(`/assessment/grid?${q}`);
  }

  async load() {
    let view: ColumnView | null;
    try {
      view = columnViewOf(await this.fetchGrid(), this.o.assessmentId);
    } catch (error) {
      // Offline with marks on the phone: keep them, and load again before anything is sent (the
      // grid's make-up rule and full marks decide what a send carries; review of #116).
      const stored = this.state.draft ?? readColumnDraft(this.key);
      if (stored && isTransient(error)) {
        const delay = RETRY_DELAYS[Math.min(this.attempt, RETRY_DELAYS.length - 1)]!;
        this.attempt += 1;
        this.set({ draft: stored, sync: { kind: 'retrying', at: Date.now() + delay } });
        this.scheduleRetry();
      } else if (!this.state.draft) {
        this.set({ sync: { kind: 'unavailable', error } });
      }
      return;
    }
    this.attempt = 0;
    if (!view) {
      // Deleted meanwhile: nothing left to enter (its draft goes too).
      removeColumnDraft(this.key);
      this.set({
        draft: null,
        sync: { kind: 'unavailable', error: new ApiError(404, 'NOT_FOUND', '') },
      });
      return;
    }
    const stored = readColumnDraft(this.key);
    if (stored) {
      const merged = mergeRoster(stored, view, this.o.locale).draft;
      const server = cellsOf(view.marks, merged.roster, this.o.locale);
      let resume = stored.baseVersion === view.column.version;
      if (!resume && sameCells(merged, server, view, merged.roster)) {
        removeColumnDraft(this.key);
      } else if (
        !resume &&
        view.column.updatedById === this.o.userId &&
        (stored.sent ?? []).some((c) => sameCells(c, server, view, merged.roster))
      ) {
        // The server moved on with our own unanswered save: go on from it.
        merged.baseVersion = view.column.version;
        merged.sent = [];
        resume = true;
      } else if (!resume) {
        this.state.view = view;
        this.persist(
          { ...merged, state: 'draft' },
          {
            kind: 'conflict',
            server: { assessment: view.column, marks: view.marks, replayed: false },
          },
        );
        return;
      }
      if (resume) {
        this.state.view = view;
        this.persist(merged, stored.state === 'pending' ? { kind: 'sending' } : { kind: 'local' });
        if (stored.state === 'pending') void this.send();
        else this.scheduleAutosave();
        return;
      }
    }
    const roster = rosterOf(view.grid);
    this.set({
      view,
      draft: {
        v: 1,
        ...this.key,
        sectionId: this.o.sectionId,
        subjectId: this.o.subjectId,
        baseVersion: view.column.version,
        submissionId: randomId(),
        ...cellsOf(view.marks, roster, this.o.locale),
        roster,
        state: 'draft',
        updatedAt: Date.now(),
      },
      sync: savedSync(view),
    });
  }

  // ── editing ──

  private edit(patch: Partial<ColumnCells>) {
    const d = this.state.draft;
    if (!d) return;
    this.attempt = 0;
    // A pending retry would send what was there before this edit.
    clearTimeout(this.timer);
    const sync =
      this.state.sync.kind === 'conflict' ? this.state.sync : ({ kind: 'local' } as const);
    this.persist(
      { ...d, ...patch, submissionId: randomId(), state: 'draft', updatedAt: Date.now() },
      sync,
    );
    this.scheduleAutosave();
  }

  setValue(studentId: string, value: string) {
    const d = this.state.draft;
    if (!d) return;
    // No longer absent: its make-up mark goes (it would come back with the next "absent").
    const absent =
      this.state.view && parseMarks(value, this.state.view.column.fullMarks).kind === 'absent';
    this.edit({
      values: { ...d.values, [studentId]: value },
      ...(absent ? {} : { madeUp: { ...d.madeUp, [studentId]: '' } }),
    });
  }

  /** A student who left before the column's day: their kept mark can only be cleared. */
  clear(studentId: string) {
    const d = this.state.draft;
    if (d)
      this.edit({
        values: { ...d.values, [studentId]: '' },
        madeUp: { ...d.madeUp, [studentId]: '' },
      });
  }

  /** Back to the saved mark (a leaver's kept mark the server takes unchanged). */
  restore(studentId: string) {
    const { view, draft: d } = this.state;
    if (!view || !d) return;
    const saved = cellsOf(view.marks, [{ id: studentId }], this.o.locale);
    this.edit({
      values: { ...d.values, [studentId]: saved.values[studentId]! },
      madeUp: { ...d.madeUp, [studentId]: saved.madeUp[studentId]! },
    });
  }

  /** The cell differs from what the server holds. */
  changed(studentId: string): boolean {
    const { view, draft: d } = this.state;
    if (!view || !d) return false;
    const saved = cellsOf(view.marks, [{ id: studentId }], this.o.locale);
    return (
      canonical(d, studentId, view.column.fullMarks, view.makeUp) !==
      canonical(saved, studentId, view.column.fullMarks, view.makeUp)
    );
  }

  setMadeUp(studentId: string, value: string) {
    const d = this.state.draft;
    if (d) this.edit({ madeUp: { ...d.madeUp, [studentId]: value } });
  }

  toggleAbsent(studentId: string) {
    const d = this.state.draft;
    if (!d) return;
    const absent = this.parsed(studentId).kind === 'absent';
    this.edit({
      values: { ...d.values, [studentId]: absent ? '' : this.o.locale === 'bn' ? 'অ' : 'a' },
      madeUp: { ...d.madeUp, [studentId]: '' },
    });
  }

  /** Left before the column's day: no new mark (the server refuses one, 422 LEFT_BEFORE). */
  leftBefore(studentId: string): boolean {
    const view = this.state.view;
    const left = view?.grid.students.find((s) => s.studentId === studentId)?.leftOn ?? null;
    return !!view && left !== null && left < view.column.heldOn;
  }

  parsed(studentId: string): ParsedMarks {
    const { view, draft } = this.state;
    if (!view || !draft) return { kind: 'blank' };
    return parseMarks(draft.values[studentId] ?? '', view.column.fullMarks);
  }

  /** The make-up mark (only for an absent student under MAKE_UP); "absent" is no mark here. */
  parsedMadeUp(studentId: string): ParsedMarks {
    const { view, draft } = this.state;
    if (!view || !draft || !view.makeUp || this.parsed(studentId).kind !== 'absent')
      return { kind: 'blank' };
    const p = parseMarks(draft.madeUp[studentId] ?? '', view.column.fullMarks);
    return p.kind === 'absent' ? { kind: 'invalid', reason: 'NOT_A_NUMBER' } : p;
  }

  invalidCount(): number {
    const d = this.state.draft;
    if (!d) return 0;
    return d.roster.filter(
      (st) => this.parsed(st.id).kind === 'invalid' || this.parsedMadeUp(st.id).kind === 'invalid',
    ).length;
  }

  enteredCount(): number {
    const d = this.state.draft;
    return d ? d.roster.filter((st) => this.parsed(st.id).kind !== 'blank').length : 0;
  }

  private scheduleAutosave() {
    clearTimeout(this.autosave);
    this.autosave = setTimeout(() => this.flush(), AUTOSAVE_MS);
  }

  /** Whether "Save now" has something to send (after a refusal or a roster change, too). */
  canSave(): boolean {
    return SENDABLE.has(this.state.sync.kind) && this.invalidCount() === 0;
  }

  /** Save now (if every cell parses and something changed). */
  flush() {
    clearTimeout(this.autosave);
    if (!this.canSave()) return;
    this.attempt = 0;
    void this.send();
  }

  retryNow() {
    if (this.state.sync.kind !== 'retrying') return;
    this.attempt = 0;
    clearTimeout(this.timer);
    this.retry();
  }

  /** Try again: the send, or first the grid when it never loaded. */
  private retry() {
    if (this.state.view) void this.send();
    else void this.load();
  }

  // ── sending ──

  private scheduleRetry() {
    clearTimeout(this.timer);
    const sync = this.state.sync;
    if (sync.kind !== 'retrying') return;
    this.timer = setTimeout(
      () => {
        if (this.state.sync.kind === 'retrying') this.retry();
      },
      Math.max(0, sync.at - Date.now()),
    );
  }

  private entries(d: ColumnDraft) {
    return d.roster.map((st) => {
      const madeUp = this.parsedMadeUp(st.id).kind === 'marks' ? d.madeUp[st.id]! : null;
      return { studentId: st.id, value: d.values[st.id] ?? '', madeUp };
    });
  }

  private async send(): Promise<void> {
    const current = this.state.draft;
    if (!current || this.inflight || this.disposed) return;
    // Never without the grid: what a send carries depends on it.
    const view = this.state.view;
    if (!view) return void this.load();
    // A cell that does not parse is never sent (the server would refuse the column).
    if (this.invalidCount() > 0) return this.persist(current, { kind: 'local' });
    this.inflight = true;
    this.sends += 1;
    clearTimeout(this.timer);
    const last = current.sent?.at(-1);
    const d: ColumnDraft = {
      ...current,
      state: 'pending',
      // A retry of the same cells adds nothing, so an earlier send stays recognisable (round 2).
      sent:
        last && sameCells(last, current, view, current.roster)
          ? current.sent
          : [...(current.sent ?? []), { values: current.values, madeUp: current.madeUp }].slice(-5),
    };
    this.persist(d, { kind: 'sending' });
    let next: 'resend' | undefined;
    try {
      const res = await this.o.api<SaveAssessmentMarksResult>(
        `/assessment/instances/${d.assessmentId}/marks`,
        {
          method: 'PUT',
          json: {
            submissionId: d.submissionId,
            baseVersion: d.baseVersion,
            entries: this.entries(d),
          },
        },
      );
      this.attempt = 0;
      removeColumnDraftIfConfirmed(this.key, d.submissionId);
      const latest = this.state.draft!;
      const view = this.state.view && {
        ...this.state.view,
        column: res.assessment,
        marks: res.marks,
      };
      if (latest.submissionId !== d.submissionId) {
        // Typed again while this was in flight: the newer revision is still only on the phone.
        this.state.view = view;
        this.persist(
          { ...latest, baseVersion: res.assessment.version, sent: [] },
          { kind: 'local' },
        );
        this.scheduleAutosave();
      } else {
        this.set({
          view,
          draft: { ...latest, baseVersion: res.assessment.version, sent: [], state: 'draft' },
          sync: { kind: 'saved', at: res.assessment.updatedAt },
        });
      }
      this.o.onSaved?.();
    } catch (error) {
      next = await this.handleSendError(error, d);
    } finally {
      this.inflight = false;
      if (next === 'resend') void this.send();
    }
  }

  private async handleSendError(error: unknown, d: ColumnDraft): Promise<'resend' | undefined> {
    const latest = this.state.draft ?? d;
    if (isTransient(error)) {
      const delay = RETRY_DELAYS[Math.min(this.attempt, RETRY_DELAYS.length - 1)]!;
      this.attempt += 1;
      this.set({ sync: { kind: 'retrying', at: Date.now() + delay } });
      this.scheduleRetry();
      return;
    }
    const view = this.state.view;
    if (error instanceof ApiError && error.code === 'VERSION_CONFLICT' && view) {
      const server = (error.body as { column?: SaveAssessmentMarksResult } | undefined)?.column;
      if (server) {
        const now = { ...view, column: server.assessment, marks: server.marks };
        const held = cellsOf(server.marks, latest.roster, this.o.locale);
        const ours =
          server.assessment.updatedById === this.o.userId &&
          server.assessment.fullMarks === view.column.fullMarks &&
          (latest.sent ?? []).some((c) => sameCells(c, held, now, latest.roster));
        if (ours) {
          // Our own earlier save reached the server (its answer was lost): build on it.
          this.state.view = now;
          this.persist({
            ...latest,
            baseVersion: server.assessment.version,
            sent: [],
            state: 'draft',
          });
          return 'resend';
        }
        this.persist({ ...latest, state: 'draft' }, { kind: 'conflict', server });
        return;
      }
    }
    // The students changed, or one left before the column's day (the view is old): load the grid
    // again, keep what was typed, and let the teacher see it (review of #116).
    const code = error instanceof ApiError ? error.code : undefined;
    if ((code === 'ROSTER_CHANGED' || code === 'LEFT_BEFORE') && view) {
      const sends = this.sends;
      let fresh: ColumnView | null;
      try {
        fresh = columnViewOf(await this.fetchGrid(), d.assessmentId);
      } catch {
        fresh = null;
      }
      if (this.sends !== sends || this.disposed) return;
      const now = this.state.draft ?? latest;
      const studentId = (error as ApiError).body
        ? ((error as ApiError).body as { studentId?: string }).studentId
        : undefined;
      if (!fresh || code === 'LEFT_BEFORE') {
        if (fresh) this.state.view = fresh;
        this.persist({ ...now, state: 'draft' }, { kind: 'error', code, studentId });
        return;
      }
      const merged = mergeRoster(
        { ...now, state: 'draft', submissionId: randomId() },
        fresh,
        this.o.locale,
      );
      this.state.view = fresh;
      this.persist(merged.draft, {
        kind: 'roster-changed',
        added: merged.added,
        removed: merged.removed,
      });
      // Newcomers start from what is saved: nothing is lost by sending it (as typing would).
      this.scheduleAutosave();
      return;
    }
    this.persist(
      { ...latest, state: 'draft' },
      {
        kind: 'error',
        code,
        status: error instanceof ApiError ? error.status : undefined,
      },
    );
  }

  /** Conflict: keep mine (save it on top of theirs). */
  keepMine() {
    const { sync, draft, view } = this.state;
    if (sync.kind !== 'conflict' || !draft || !view) return;
    this.state.view = { ...view, column: sync.server.assessment, marks: sync.server.marks };
    this.persist({
      ...draft,
      baseVersion: sync.server.assessment.version,
      submissionId: randomId(),
    });
    return this.send();
  }

  /** Conflict: keep theirs (drop my draft, show what is saved). */
  keepTheirs() {
    const { sync, draft, view } = this.state;
    if (sync.kind !== 'conflict' || !draft || !view) return;
    removeColumnDraft(this.key);
    this.set({
      view: { ...view, column: sync.server.assessment, marks: sync.server.marks },
      draft: {
        ...draft,
        ...cellsOf(sync.server.marks, draft.roster, this.o.locale),
        baseVersion: sync.server.assessment.version,
        submissionId: randomId(),
        sent: [],
        state: 'draft',
      },
      sync: {
        kind: 'saved',
        at: sync.server.marks.length > 0 ? sync.server.assessment.updatedAt : null,
      },
    });
  }
}

/** Keep typed marks for students still in the column; newcomers start from what is saved. */
export function mergeRoster(
  d: ColumnDraft,
  view: ColumnView,
  locale: 'bn' | 'en',
): { draft: ColumnDraft; added: number; removed: number } {
  const roster = rosterOf(view.grid);
  const before = new Set(d.roster.map((s) => s.id));
  const saved = cellsOf(view.marks, roster, locale);
  const values: Record<string, string> = {};
  const madeUp: Record<string, string> = {};
  for (const { id } of roster) {
    values[id] = before.has(id) ? (d.values[id] ?? '') : saved.values[id]!;
    madeUp[id] = before.has(id) ? (d.madeUp[id] ?? '') : saved.madeUp[id]!;
  }
  const now = new Set(roster.map((s) => s.id));
  return {
    draft: { ...d, values, madeUp, roster },
    added: roster.filter((s) => !before.has(s.id)).length,
    removed: [...before].filter((id) => !now.has(id)).length,
  };
}
