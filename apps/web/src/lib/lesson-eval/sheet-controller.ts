import {
  LESSON_MARKS,
  emptyLessonTotals,
  lessonMarkTotals,
  type IsoDate,
  type LessonEvalEntryInput,
  type LessonEvalEntryResponse,
  type LessonEvalEntryView,
  type LessonEvalSheet,
  type LessonMark,
  type LessonMarkTotals,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';
import {
  cellKey,
  readLessonEvalDraft,
  removeLessonEvalEntry,
  writeLessonEvalEntry,
  type LessonEvalDraftKey,
} from './drafts';

/** Where one cell's work is (the screen always says it). */
export type CellStatus =
  /** As saved (or never marked and not touched). */
  | { kind: 'idle' }
  /** Changed on this phone, not sent yet (or sent again after an answer). */
  | { kind: 'draft' }
  | { kind: 'sending' }
  /** The server could not be reached (or failed): kept on the phone, sent again by itself. */
  | { kind: 'retrying' }
  /** Someone else saved this day since: keep mine or keep theirs. */
  | { kind: 'conflict'; theirs: LessonEvalEntryView | null }
  /** Refused (e.g. the edit window closed): shown, kept on the phone until settled. */
  | { kind: 'error'; error: unknown }
  /**
   * Kept on the phone for a student or day no longer on this sheet (they moved or left): never
   * sent (it could not be saved here), shown with the problems until dropped.
   */
  | { kind: 'gone' };

export interface CellState {
  /** The mark shown: the phone's when it has one, else the saved one. */
  mark: LessonMark | null;
  /** The day as the server last said (null: never marked). */
  saved: LessonEvalEntryView | null;
  baseVersion: number | null;
  submissionId: string;
  status: CellStatus;
  /** Submission ids of sends whose answer never came (at most 5). */
  unanswered: string[];
}

const UNANSWERED_KEPT = 5;
const RETRY_MS = 15_000;
const UNSENT: CellStatus['kind'][] = ['draft', 'sending', 'retrying', 'error', 'conflict', 'gone'];
const PROBLEMS: CellStatus['kind'][] = ['conflict', 'error', 'gone'];

/**
 * The sheet's rules (the screens only render this state): one cell per student and day, sent at
 * once on every change and kept on the phone until the server confirms that exact change, sent
 * again after a lost connection, conflicts settled silently when the saved mark is the same.
 */
export class LessonSheetController {
  private readonly cells = new Map<string, CellState>();
  private readonly inFlight = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ready = false;
  /**
   * Set when the screen leaves this sheet. An answer arriving later still removes the very mark it
   * confirmed from the phone, but changes nothing else: it never writes its older mark over a
   * newer one kept since (by this sheet opened again, or another tab), and never sends again.
   */
  private destroyed = false;
  private readonly onOnline = () => void this.retryAll();
  /** The month's saved marks when loaded: the year totals are adjusted by the change since. */
  private readonly loadedMonth: Map<string, LessonMark[]>;
  private readonly pendingOnOpen: [string, IsoDate][] = [];

  constructor(
    readonly sheet: LessonEvalSheet,
    private readonly opts: {
      userId: string;
      tenantId: string;
      send: (input: LessonEvalEntryInput) => Promise<LessonEvalEntryResponse>;
      newId: () => string;
      onChange: () => void;
    },
  ) {
    const draft = readLessonEvalDraft(this.key);
    const onSheet = new Set(sheet.students.map((s) => s.id));
    const days = new Set<string>(sheet.dates);
    for (const e of sheet.entries) {
      this.cells.set(cellKey(e.studentId, e.date), {
        mark: e.mark,
        saved: e,
        baseVersion: e.version,
        submissionId: opts.newId(),
        status: { kind: 'idle' },
        unanswered: [],
      });
    }
    this.loadedMonth = new Map(
      sheet.students.map((s) => [
        s.id,
        sheet.entries.filter((e) => e.studentId === s.id && e.mark).map((e) => e.mark!),
      ]),
    );
    for (const [key, kept] of Object.entries(draft?.entries ?? {})) {
      const [studentId, date] = key.split(':') as [string, IsoDate];
      const saved = this.cells.get(key)?.saved ?? null;
      // A kept mark the server already holds as it is needs no send.
      if (saved && saved.mark === kept.mark && saved.version === kept.baseVersion) {
        removeLessonEvalEntry(this.key, studentId, date, kept.submissionId);
        continue;
      }
      const gone = !onSheet.has(studentId) || !days.has(date);
      this.cells.set(key, {
        mark: kept.mark,
        saved,
        baseVersion: kept.baseVersion,
        submissionId: kept.submissionId,
        status: gone ? { kind: 'gone' } : { kind: 'draft' },
        unanswered: kept.sent ?? [],
      });
      if (!gone) this.pendingOnOpen.push([studentId, date]);
    }
    this.ready = true;
  }

  /** Listen for the connection coming back and send what the phone kept. */
  start(): void {
    // React's development StrictMode runs the effect as start, destroy, start on the same
    // controller; without this the sheet ignored every tap under `pnpm dev`.
    this.destroyed = false;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    const pending = this.pendingOnOpen.splice(0);
    if (pending.length > 0) {
      setTimeout(() => {
        for (const [s, d] of pending) void this.send(s, d);
      }, 0);
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  }

  private get key(): LessonEvalDraftKey {
    return {
      userId: this.opts.userId,
      tenantId: this.opts.tenantId,
      sectionId: this.sheet.section.id,
      subjectId: this.sheet.subject.id,
      bookId: this.sheet.book?.id ?? null,
      month: this.sheet.month,
    };
  }

  /** Whether this person may mark the day (never a future day; teachers within the window). */
  canWrite(date: IsoDate): boolean {
    const w = this.sheet.writable;
    return w !== null && date >= w.from && date <= w.to;
  }

  cell(studentId: string, date: IsoDate): CellState {
    return (
      this.cells.get(cellKey(studentId, date)) ?? {
        mark: null,
        saved: null,
        baseVersion: null,
        submissionId: '',
        status: { kind: 'idle' },
        unanswered: [],
      }
    );
  }

  private put(studentId: string, date: IsoDate, next: Partial<CellState>): void {
    if (this.destroyed) return;
    const key = cellKey(studentId, date);
    this.cells.set(key, { ...this.cell(studentId, date), ...next });
    if (this.ready) this.opts.onChange();
  }

  /** Marks on this phone that the server does not have yet. */
  unsentCount(): number {
    let n = 0;
    for (const c of this.cells.values()) if (UNSENT.includes(c.status.kind)) n += 1;
    return n;
  }

  /**
   * Days someone else changed meanwhile, changes the server refused, and marks kept for a student
   * or day no longer on the sheet: every one listed (by date, then student), so nothing waits
   * unseen.
   */
  problems(): { studentId: string; date: IsoDate; cell: CellState }[] {
    const roll = new Map(this.sheet.students.map((s, i) => [s.id, i]));
    const at = (id: string) => roll.get(id) ?? roll.size;
    return [...this.cells]
      .filter(([, c]) => PROBLEMS.includes(c.status.kind))
      .map(([key, cell]) => {
        const [studentId, date] = key.split(':') as [string, IsoDate];
        return { studentId, date, cell };
      })
      .sort((a, b) => a.date.localeCompare(b.date) || at(a.studentId) - at(b.studentId));
  }

  /** The student's month as shown (unsent marks included). */
  monthTotals(studentId: string): LessonMarkTotals {
    return lessonMarkTotals(this.sheet.dates.map((d) => this.cell(studentId, d).mark));
  }

  /** The student's year: the server's, moved by what changed in this month since it loaded. */
  yearTotals(studentId: string): LessonMarkTotals {
    const t = { ...(this.sheet.yearTotals[studentId] ?? emptyLessonTotals()) };
    const before = lessonMarkTotals(this.loadedMonth.get(studentId) ?? []);
    const now = this.monthTotals(studentId);
    for (const m of LESSON_MARKS) t[m] += now[m] - before[m];
    t.marked += now.marked - before.marked;
    return t;
  }

  /** A change on the phone: kept at once with a new submission id, and sent. */
  set(studentId: string, date: IsoDate, mark: LessonMark | null): void {
    if (!this.canWrite(date)) return;
    let c = this.cell(studentId, date);
    if (c.mark === mark && c.status.kind === 'idle') return;
    // A new choice on a conflicted day is a choice made over theirs.
    if (c.status.kind === 'conflict') {
      const theirs = c.status.theirs;
      c = { ...c, saved: theirs, baseVersion: theirs?.version ?? null };
    }
    const submissionId = this.opts.newId();
    this.keep(studentId, date, { ...c, mark, submissionId }, 'draft');
    this.put(studentId, date, {
      mark,
      submissionId,
      saved: c.saved,
      baseVersion: c.baseVersion,
      status: { kind: 'draft' },
    });
    void this.send(studentId, date);
  }

  private keep(
    studentId: string,
    date: IsoDate,
    c: Pick<CellState, 'mark' | 'baseVersion' | 'submissionId' | 'unanswered'>,
    state: 'draft' | 'pending',
  ): void {
    if (this.destroyed) return;
    writeLessonEvalEntry(this.key, studentId, date, {
      mark: c.mark,
      baseVersion: c.baseVersion,
      submissionId: c.submissionId,
      state,
      ...(c.unanswered.length > 0 ? { sent: c.unanswered } : {}),
    });
  }

  /**
   * As the server holds it: the phone's mark `submissionId` is removed (only if the phone still
   * keeps that very one: a newer change kept since stays).
   */
  private settle(
    studentId: string,
    date: IsoDate,
    entry: LessonEvalEntryView | null,
    submissionId: string,
  ): void {
    removeLessonEvalEntry(this.key, studentId, date, submissionId);
    this.put(studentId, date, {
      mark: entry?.mark ?? null,
      saved: entry,
      baseVersion: entry?.version ?? null,
      submissionId: this.opts.newId(),
      status: { kind: 'idle' },
      unanswered: [],
    });
  }

  private async send(studentId: string, date: IsoDate): Promise<void> {
    if (this.destroyed) return;
    const key = cellKey(studentId, date);
    // One request per cell at a time: a change made meanwhile is sent after the answer.
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    try {
      await this.sendOnce(studentId, date);
    } finally {
      this.inFlight.delete(key);
    }
    const now = this.cell(studentId, date);
    if (now.status.kind === 'draft') await this.send(studentId, date);
  }

  private async sendOnce(studentId: string, date: IsoDate): Promise<void> {
    const c = this.cell(studentId, date);
    const sent = c.submissionId;
    this.keep(studentId, date, c, 'pending');
    this.put(studentId, date, { status: { kind: 'sending' } });
    try {
      const res = await this.opts.send({
        sectionId: this.sheet.section.id,
        subjectId: this.sheet.subject.id,
        bookId: this.sheet.book?.id ?? null,
        studentId,
        date,
        mark: c.mark,
        submissionId: sent,
        baseVersion: c.baseVersion,
      });
      const now = this.cell(studentId, date);
      if (now.submissionId === sent) return this.settle(studentId, date, res.entry, sent);
      // Changed again while it was on its way: the newer change goes on from this version.
      const rebased = {
        ...now,
        saved: res.entry,
        baseVersion: res.entry?.version ?? null,
        unanswered: [],
      };
      this.keep(studentId, date, rebased, 'draft');
      this.put(studentId, date, { ...rebased, status: { kind: 'draft' } });
    } catch (error) {
      const now = this.cell(studentId, date);
      if (error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        const theirs =
          (error.body as { entry?: LessonEvalEntryView | null } | undefined)?.entry ?? null;
        // Someone saved the same mark (or cleared a day this phone clears too): settled.
        if ((theirs?.mark ?? null) === now.mark) {
          return this.settle(studentId, date, theirs, now.submissionId);
        }
        if (theirs && now.unanswered.includes(theirs.submissionId)) {
          // This phone's own earlier save whose answer was lost: go on from it, silently.
          const rebased = { ...now, saved: theirs, baseVersion: theirs.version, unanswered: [] };
          this.keep(studentId, date, rebased, 'draft');
          this.put(studentId, date, { ...rebased, status: { kind: 'draft' } });
          return;
        }
        this.keep(studentId, date, now, 'draft');
        this.put(studentId, date, { status: { kind: 'conflict', theirs } });
        return;
      }
      const busy = error instanceof ApiError && error.status === 409 && error.code === 'BUSY';
      if (
        error instanceof NetworkError ||
        busy ||
        (error instanceof ApiError && error.status >= 500)
      ) {
        // Kept, and sent again by itself. Its answer may have been lost after the save (not when
        // the server was busy: nothing was saved then).
        const unanswered = busy
          ? now.unanswered
          : [...now.unanswered.filter((x) => x !== sent), sent].slice(-UNANSWERED_KEPT);
        this.keep(studentId, date, { ...now, unanswered }, 'pending');
        this.put(studentId, date, { status: { kind: 'retrying' }, unanswered });
        this.scheduleRetry();
        return;
      }
      this.keep(studentId, date, now, 'draft');
      this.put(studentId, date, { status: { kind: 'error', error } });
    }
  }

  /** Keep my mark: it goes on from theirs (their version), sent again. */
  async keepMine(studentId: string, date: IsoDate): Promise<void> {
    const c = this.cell(studentId, date);
    if (c.status.kind !== 'conflict') return;
    const theirs = c.status.theirs;
    this.put(studentId, date, {
      saved: theirs,
      baseVersion: theirs?.version ?? null,
      submissionId: this.opts.newId(),
      status: { kind: 'draft' },
    });
    await this.send(studentId, date);
  }

  /** Keep theirs (or drop a refused change): the phone's change is dropped. */
  keepTheirs(studentId: string, date: IsoDate): void {
    const c = this.cell(studentId, date);
    if (c.status.kind === 'conflict') {
      return this.settle(studentId, date, c.status.theirs, c.submissionId);
    }
    if (c.status.kind === 'error') this.settle(studentId, date, c.saved, c.submissionId);
    if (c.status.kind === 'gone') {
      removeLessonEvalEntry(this.key, studentId, date, c.submissionId);
      this.cells.delete(cellKey(studentId, date));
      this.opts.onChange();
    }
  }

  private scheduleRetry(): void {
    if (this.timer || this.destroyed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.retryAll();
    }, RETRY_MS);
  }

  async retryAll(): Promise<void> {
    if (this.destroyed) return;
    for (const [key, c] of [...this.cells]) {
      if (c.status.kind !== 'retrying') continue;
      const [studentId, date] = key.split(':') as [string, IsoDate];
      await this.send(studentId, date);
    }
  }
}
