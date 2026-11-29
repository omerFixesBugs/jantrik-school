import {
  HIFZ_LESSON_KINDS,
  type HifzDay,
  type HifzDayStudent,
  type HifzLessonInput,
  type HifzLessonKind,
  type HifzLessonResponse,
  type HifzLessonView,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';
import {
  readHifzDraft,
  removeHifzEntry,
  writeHifzEntry,
  entryKey,
  type HifzDraftKey,
} from './drafts';
import { formOf, formProblems, lessonInput, prefill, sameLesson, type LessonForm } from './entry';

/** Where one lesson's work is (the screen always says it). */
export type EntryStatus =
  /** Nothing to send: as saved (or not heard yet and not touched). */
  | { kind: 'idle' }
  /** Changed on this phone, not sent yet. */
  | { kind: 'draft' }
  | { kind: 'sending' }
  /** The server could not be reached (or failed): kept on the phone, sent again by itself. */
  | { kind: 'retrying' }
  /** Someone else saved this lesson since: keep mine or keep theirs. */
  | { kind: 'conflict'; theirs: HifzLessonView | null }
  /** Refused (fix it and save again), e.g. the edit window closed. */
  | { kind: 'error'; error: unknown };

export interface EntryState {
  form: LessonForm;
  /** The lesson as the server last said (null: not heard yet that day). */
  saved: HifzLessonView | null;
  baseVersion: number | null;
  submissionId: string;
  status: EntryStatus;
  /** False until the ustad changes it (or it was heard): an untouched prefill is never sent. */
  touched: boolean;
  /**
   * The submission ids of sends whose answer never came (at most 5): if the server later holds one
   * of them, that save was this phone's own, and the lesson goes on from it without a conflict.
   */
  unanswered: string[];
}

const UNANSWERED_KEPT = 5;

const RETRY_MS = 15_000;

/**
 * The day screen's rules (the screen only renders this state): one entry per student and kind,
 * drafts on the phone at every change, saves per student, conflicts settled silently when the
 * saved lesson says the same, retries after a lost connection.
 */
export class HifzDayController {
  private readonly entries = new Map<string, EntryState>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** No change is announced while the constructor runs (React is rendering then). */
  private ready = false;
  private readonly onOnline = () => void this.retryAll();

  constructor(
    readonly day: HifzDay,
    private readonly opts: {
      userId: string;
      tenantId: string;
      sectionName: string;
      send: (input: HifzLessonInput) => Promise<HifzLessonResponse>;
      newId: () => string;
      onChange: () => void;
    },
  ) {
    const draft = readHifzDraft(this.key);
    for (const student of day.students) {
      for (const kind of HIFZ_LESSON_KINDS) {
        const saved = student.lessons[kind] ?? null;
        const kept = draft?.entries[entryKey(student.id, kind)];
        this.entries.set(entryKey(student.id, kind), {
          form: kept?.form ?? (saved ? formOf(saved) : prefill(kind, student)),
          saved,
          baseVersion: kept ? kept.baseVersion : (saved?.version ?? null),
          submissionId: kept?.submissionId ?? opts.newId(),
          status: kept ? { kind: 'draft' } : { kind: 'idle' },
          touched: Boolean(kept || saved),
          unanswered: kept?.sent ?? [],
        });
        // A kept draft the server already holds word for word needs no send.
        if (kept && saved && sameLesson(kept.form, saved) && kept.baseVersion === saved.version) {
          this.settle(student.id, kind, saved);
        }
      }
    }
    // A lesson sent before the page closed (its answer lost) is sent again once started.
    this.pendingOnOpen = day.students.filter((s) =>
      HIFZ_LESSON_KINDS.some(
        (k) =>
          draft?.entries[entryKey(s.id, k)]?.state === 'pending' &&
          this.entry(s.id, k).status.kind === 'draft',
      ),
    );
    this.ready = true;
  }

  private readonly pendingOnOpen: HifzDayStudent[];

  /** Listen for the connection coming back and send what was pending when the page opened. */
  start(): void {
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    const pending = this.pendingOnOpen.splice(0);
    if (pending.length > 0) {
      setTimeout(() => {
        for (const s of pending) void this.save(s.id);
      }, 0);
    }
  }

  private get key(): HifzDraftKey {
    return {
      userId: this.opts.userId,
      tenantId: this.opts.tenantId,
      sectionId: this.day.section.id,
      date: this.day.date,
    };
  }

  entry(studentId: string, kind: HifzLessonKind): EntryState {
    return this.entries.get(entryKey(studentId, kind))!;
  }

  private set(studentId: string, kind: HifzLessonKind, next: Partial<EntryState>): void {
    const key = entryKey(studentId, kind);
    this.entries.set(key, { ...this.entries.get(key)!, ...next });
    if (this.ready) this.opts.onChange();
  }

  private student(studentId: string): HifzDayStudent {
    return this.day.students.find((s) => s.id === studentId)!;
  }

  /** Lessons of this student that wait to be sent (or were refused and may be sent again). */
  unsent(studentId: string): HifzLessonKind[] {
    return HIFZ_LESSON_KINDS.filter((k) =>
      ['draft', 'retrying', 'error'].includes(this.entry(studentId, k).status.kind),
    );
  }

  /** Every lesson of the day kept on the phone and not confirmed. */
  unsentCount(): number {
    return this.day.students.reduce(
      (n, s) =>
        n +
        HIFZ_LESSON_KINDS.filter((k) =>
          ['draft', 'sending', 'retrying', 'error', 'conflict'].includes(
            this.entry(s.id, k).status.kind,
          ),
        ).length,
      0,
    );
  }

  /** A change on the phone: kept at once, with a new submission id. */
  edit(studentId: string, kind: HifzLessonKind, patch: Partial<LessonForm>): void {
    // While a save is on its way, a change becomes the next revision (sent after its answer).
    const e = this.entry(studentId, kind);
    const form = { ...e.form, ...patch };
    const submissionId = this.opts.newId();
    this.keep(studentId, kind, { form, baseVersion: e.baseVersion, submissionId }, 'draft');
    this.set(studentId, kind, { form, submissionId, status: { kind: 'draft' }, touched: true });
  }

  private keep(
    studentId: string,
    kind: HifzLessonKind,
    e: Pick<EntryState, 'form' | 'baseVersion' | 'submissionId'> & { unanswered?: string[] },
    state: 'draft' | 'pending',
  ): void {
    const s = this.student(studentId);
    const sent = e.unanswered ?? this.entry(studentId, kind).unanswered;
    writeHifzEntry(
      { ...this.key, sectionName: this.opts.sectionName },
      { id: s.id, roll: s.roll, nameBn: s.nameBn, nameEn: s.nameEn },
      kind,
      {
        form: e.form,
        baseVersion: e.baseVersion,
        submissionId: e.submissionId,
        state,
        ...(sent.length > 0 ? { sent } : {}),
      },
    );
  }

  /** As the server holds it: nothing left on the phone. */
  private settle(studentId: string, kind: HifzLessonKind, lesson: HifzLessonView | null): void {
    removeHifzEntry(this.key, studentId, kind);
    this.set(studentId, kind, {
      saved: lesson,
      baseVersion: lesson?.version ?? null,
      form: lesson ? formOf(lesson) : prefill(kind, this.student(studentId)),
      submissionId: this.opts.newId(),
      status: { kind: 'idle' },
      touched: lesson !== null,
      unanswered: [],
    });
  }

  /** Save this student's changed lessons, one request per kind. */
  async save(studentId: string): Promise<void> {
    for (const kind of this.unsent(studentId)) await this.send(studentId, kind);
  }

  private async send(studentId: string, kind: HifzLessonKind): Promise<void> {
    const e = this.entry(studentId, kind);
    if (formProblems(kind, e.form).length > 0) {
      this.set(studentId, kind, { status: { kind: 'error', error: 'INVALID' } });
      return;
    }
    const sent = e.submissionId;
    this.keep(studentId, kind, e, 'pending');
    this.set(studentId, kind, { status: { kind: 'sending' } });
    try {
      const res = await this.opts.send(
        lessonInput(e.form, {
          kind,
          studentId,
          sectionId: this.day.section.id,
          date: this.day.date,
          submissionId: sent,
          baseVersion: e.baseVersion,
        }),
      );
      const now = this.entry(studentId, kind);
      if (res.lesson.status === 'VOID') {
        // A retry answered from a lesson voided since: it is not heard any more.
        if (now.submissionId === sent) return this.settle(studentId, kind, null);
        this.keep(studentId, kind, { ...now, baseVersion: null, unanswered: [] }, 'draft');
        this.set(studentId, kind, { saved: null, baseVersion: null, unanswered: [] });
        return;
      }
      if (now.submissionId === sent) {
        removeHifzEntry(this.key, studentId, kind, sent);
        this.set(studentId, kind, {
          saved: res.lesson,
          baseVersion: res.lesson.version,
          form: formOf(res.lesson),
          submissionId: this.opts.newId(),
          status: { kind: 'idle' },
          unanswered: [],
        });
      } else {
        // Changed again while it was on its way: the newer change goes on from this version.
        this.keep(studentId, kind, { ...now, baseVersion: res.lesson.version }, 'draft');
        this.set(studentId, kind, { saved: res.lesson, baseVersion: res.lesson.version });
      }
    } catch (error) {
      // What the phone holds now (it may have changed while the request was on its way).
      const now = this.entry(studentId, kind);
      if (error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        const theirs =
          (error.body as { lesson?: HifzLessonView | null } | undefined)?.lesson ?? null;
        // Someone who saved the same: settled.
        if (theirs && sameLesson(now.form, theirs)) return this.settle(studentId, kind, theirs);
        if (theirs && now.unanswered.includes(theirs.submissionId)) {
          // This phone's own earlier save whose answer was lost: go on from it, silently.
          const rebased = { ...now, saved: theirs, baseVersion: theirs.version, unanswered: [] };
          this.keep(studentId, kind, rebased, 'draft');
          this.set(studentId, kind, { ...rebased, status: { kind: 'draft' } });
          return this.send(studentId, kind);
        }
        this.keep(studentId, kind, now, 'draft');
        this.set(studentId, kind, { status: { kind: 'conflict', theirs } });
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
        this.keep(studentId, kind, { ...now, unanswered }, 'pending');
        this.set(studentId, kind, { status: { kind: 'retrying' }, unanswered });
        this.scheduleRetry();
        return;
      }
      this.keep(studentId, kind, now, 'draft');
      this.set(studentId, kind, { status: { kind: 'error', error } });
    }
  }

  /** Keep my lesson: it goes on from theirs (their version), sent again. */
  async keepMine(studentId: string, kind: HifzLessonKind): Promise<void> {
    const e = this.entry(studentId, kind);
    if (e.status.kind !== 'conflict') return;
    const theirs = e.status.theirs;
    this.set(studentId, kind, {
      saved: theirs,
      baseVersion: theirs?.version ?? null,
      submissionId: this.opts.newId(),
      status: { kind: 'draft' },
    });
    await this.send(studentId, kind);
  }

  /** Keep theirs: my change is dropped. */
  keepTheirs(studentId: string, kind: HifzLessonKind): void {
    const e = this.entry(studentId, kind);
    if (e.status.kind !== 'conflict') return;
    this.settle(studentId, kind, e.status.theirs);
  }

  private scheduleRetry(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.retryAll();
    }, RETRY_MS);
  }

  async retryAll(): Promise<void> {
    for (const s of this.day.students) {
      for (const kind of HIFZ_LESSON_KINDS) {
        if (this.entry(s.id, kind).status.kind === 'retrying') await this.send(s.id, kind);
      }
    }
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  }
}
