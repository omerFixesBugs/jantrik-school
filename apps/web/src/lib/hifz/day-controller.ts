import {
  HIFZ_LESSON_KINDS,
  type HifzDay,
  type HifzDayStudent,
  type HifzLessonInput,
  type HifzLessonKind,
  type HifzLessonResponse,
  type HifzLessonView,
  type HifzTilawatInput,
  type HifzTilawatResponse,
  type HifzTilawatView,
  type IsoDate,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';
import {
  readHifzDraft,
  removeHifzEntry,
  writeHifzEntry,
  entryKey,
  type HifzDraftKey,
  type HifzEntryKind,
} from './drafts';
import {
  blankTilawat,
  formOf,
  formProblems,
  lessonAddsLokma,
  lessonInput,
  prefill,
  sameLesson,
  sameTilawat,
  tilawatFormOf,
  tilawatFormProblems,
  tilawatInput,
  type LessonForm,
  type TilawatForm,
} from './entry';

/** Where one entry's work is (the screen always says it). */
export type EntryStatus<S = HifzLessonView> =
  /** Nothing to send: as saved (or not heard yet and not touched). */
  | { kind: 'idle' }
  /** Changed on this phone, not sent yet. */
  | { kind: 'draft' }
  | { kind: 'sending' }
  /** The server could not be reached (or failed): kept on the phone, sent again by itself. */
  | { kind: 'retrying' }
  /** Someone else saved this entry since: keep mine or keep theirs. */
  | { kind: 'conflict'; theirs: S | null }
  /** Refused (fix it and save again), e.g. the edit window closed. */
  | { kind: 'error'; error: unknown };

/** One lesson of a kind (or, as TilawatEntryState, the day's tilawat) of one student. */
export interface EntryState<F = LessonForm, S = HifzLessonView> {
  form: F;
  /** The entry as the server last said (null: not heard yet that day). */
  saved: S | null;
  baseVersion: number | null;
  submissionId: string;
  status: EntryStatus<S>;
  /** False until the ustad changes it (or it was heard): an untouched prefill is never sent. */
  touched: boolean;
  /**
   * The submission ids of sends whose answer never came (at most 5): if the server later holds one
   * of them, that save was this phone's own, and the entry goes on from it without a conflict.
   */
  unanswered: string[];
}

/** The day's tilawat and remark of one student (HR-4). */
export type TilawatEntryState = EntryState<TilawatForm, HifzTilawatView>;

/** Every entry of a student, in the order a Save sends them: the lessons, then the tilawat. */
export const DAY_ENTRY_KINDS: readonly HifzEntryKind[] = [...HIFZ_LESSON_KINDS, 'TILAWAT'];

type AnyForm = LessonForm | TilawatForm;
type AnySaved = HifzLessonView | HifzTilawatView;
type AnyEntry = EntryState<AnyForm, AnySaved>;

interface At {
  studentId: string;
  sectionId: string;
  date: IsoDate;
  submissionId: string;
  baseVersion: number | null;
}

/** What differs between a lesson and the tilawat: the rest of the rules are the same. */
interface KindRules {
  fromSaved(saved: AnySaved): AnyForm;
  start(student: HifzDayStudent): AnyForm;
  invalid(form: AnyForm): boolean;
  same(form: AnyForm, saved: AnySaved | null | undefined): boolean;
  /** The saved entry lacks only what the form adds (HR-14): go on from it, not a conflict. */
  addsTo(form: AnyForm, saved: AnySaved): boolean;
  send(form: AnyForm, at: At): Promise<{ saved: AnySaved; voided: boolean }>;
  /** The saved entry a 409 carries. */
  theirs(body: unknown): AnySaved | null;
}

const UNANSWERED_KEPT = 5;

const RETRY_MS = 15_000;

/**
 * The day screen's rules (the screen only renders this state): one entry per student and kind
 * (and one for the day's tilawat), drafts on the phone at every change, saves per student,
 * conflicts settled silently when the saved entry says the same, retries after a lost connection.
 */
export class HifzDayController {
  private readonly entries = new Map<string, AnyEntry>();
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
      /** PUT /hifz/tilawat; without it a tilawat cannot be saved (an error on Save). */
      sendTilawat?: (input: HifzTilawatInput) => Promise<HifzTilawatResponse>;
      newId: () => string;
      onChange: () => void;
    },
  ) {
    const draft = readHifzDraft(this.key);
    for (const student of day.students) {
      for (const kind of DAY_ENTRY_KINDS) {
        const rules = this.rules(kind);
        const saved = savedOf(student, kind);
        const kept = draft?.entries[entryKey(student.id, kind)];
        this.entries.set(entryKey(student.id, kind), {
          form: kept?.form ?? (saved ? rules.fromSaved(saved) : rules.start(student)),
          saved,
          baseVersion: kept ? kept.baseVersion : (saved?.version ?? null),
          submissionId: kept?.submissionId ?? opts.newId(),
          status: kept ? { kind: 'draft' } : { kind: 'idle' },
          touched: Boolean(kept || saved),
          unanswered: kept?.sent ?? [],
        });
        // A kept draft the server already holds word for word needs no send.
        if (kept && saved && rules.same(kept.form, saved) && kept.baseVersion === saved.version) {
          this.settle(student.id, kind, saved);
        }
      }
    }
    // An entry sent before the page closed (its answer lost) is sent again once started.
    this.pendingOnOpen = day.students.filter((s) =>
      DAY_ENTRY_KINDS.some(
        (k) =>
          draft?.entries[entryKey(s.id, k)]?.state === 'pending' &&
          this.any(s.id, k).status.kind === 'draft',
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

  private rules(kind: HifzEntryKind): KindRules {
    if (kind === 'TILAWAT') {
      return {
        fromSaved: (s) => tilawatFormOf(s as HifzTilawatView),
        start: () => blankTilawat(),
        invalid: (f) => tilawatFormProblems(f as TilawatForm).length > 0,
        same: (f, s) => sameTilawat(f as TilawatForm, s as HifzTilawatView | null | undefined),
        addsTo: () => false,
        send: async (f, at) => {
          if (!this.opts.sendTilawat) throw new Error('NO_TILAWAT_SEND');
          const res = await this.opts.sendTilawat(tilawatInput(f as TilawatForm, at));
          return { saved: res.tilawat, voided: false };
        },
        theirs: (body) =>
          (body as { tilawat?: HifzTilawatView | null } | undefined)?.tilawat ?? null,
      };
    }
    return {
      fromSaved: (s) => formOf(s as HifzLessonView),
      start: (student) => prefill(kind, student),
      invalid: (f) => formProblems(kind, f as LessonForm).length > 0,
      same: (f, s) => sameLesson(f as LessonForm, s as HifzLessonView | null | undefined),
      addsTo: (f, s) => lessonAddsLokma(f as LessonForm, s as HifzLessonView),
      send: async (f, at) => {
        const res = await this.opts.send(lessonInput(f as LessonForm, { ...at, kind }));
        // A retry answered from a lesson voided since: it is not heard any more.
        return { saved: res.lesson, voided: res.lesson.status === 'VOID' };
      },
      theirs: (body) => (body as { lesson?: HifzLessonView | null } | undefined)?.lesson ?? null,
    };
  }

  entry(studentId: string, kind: HifzLessonKind): EntryState;
  entry(studentId: string, kind: 'TILAWAT'): TilawatEntryState;
  entry(studentId: string, kind: HifzEntryKind): EntryState | TilawatEntryState;
  entry(studentId: string, kind: HifzEntryKind): EntryState | TilawatEntryState {
    return this.any(studentId, kind) as EntryState | TilawatEntryState;
  }

  private any(studentId: string, kind: HifzEntryKind): AnyEntry {
    return this.entries.get(entryKey(studentId, kind))!;
  }

  private set(studentId: string, kind: HifzEntryKind, next: Partial<AnyEntry>): void {
    const key = entryKey(studentId, kind);
    this.entries.set(key, { ...this.entries.get(key)!, ...next });
    if (this.ready) this.opts.onChange();
  }

  private student(studentId: string): HifzDayStudent {
    return this.day.students.find((s) => s.id === studentId)!;
  }

  /** Entries of this student that wait to be sent (or were refused and may be sent again). */
  unsent(studentId: string): HifzEntryKind[] {
    return DAY_ENTRY_KINDS.filter((k) =>
      ['draft', 'retrying', 'error'].includes(this.any(studentId, k).status.kind),
    );
  }

  /** Every entry of the day kept on the phone and not confirmed. */
  unsentCount(): number {
    return this.day.students.reduce(
      (n, s) =>
        n +
        DAY_ENTRY_KINDS.filter((k) =>
          ['draft', 'sending', 'retrying', 'error', 'conflict'].includes(
            this.any(s.id, k).status.kind,
          ),
        ).length,
      0,
    );
  }

  /** A change on the phone: kept at once, with a new submission id. */
  edit(studentId: string, kind: HifzLessonKind, patch: Partial<LessonForm>): void;
  edit(studentId: string, kind: 'TILAWAT', patch: Partial<TilawatForm>): void;
  edit(
    studentId: string,
    kind: HifzEntryKind,
    patch: Partial<LessonForm> | Partial<TilawatForm>,
  ): void {
    // While a save is on its way, a change becomes the next revision (sent after its answer).
    const e = this.any(studentId, kind);
    const form = { ...e.form, ...patch } as AnyForm;
    const submissionId = this.opts.newId();
    this.keep(studentId, kind, { form, baseVersion: e.baseVersion, submissionId }, 'draft');
    this.set(studentId, kind, { form, submissionId, status: { kind: 'draft' }, touched: true });
  }

  private keep(
    studentId: string,
    kind: HifzEntryKind,
    e: Pick<AnyEntry, 'form' | 'baseVersion' | 'submissionId'> & { unanswered?: string[] },
    state: 'draft' | 'pending',
  ): void {
    const s = this.student(studentId);
    const sent = e.unanswered ?? this.any(studentId, kind).unanswered;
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
  private settle(studentId: string, kind: HifzEntryKind, saved: AnySaved | null): void {
    const rules = this.rules(kind);
    removeHifzEntry(this.key, studentId, kind);
    this.set(studentId, kind, {
      saved,
      baseVersion: saved?.version ?? null,
      form: saved ? rules.fromSaved(saved) : rules.start(this.student(studentId)),
      submissionId: this.opts.newId(),
      status: { kind: 'idle' },
      touched: saved !== null,
      unanswered: [],
    });
  }

  /** Save this student's changed lessons and tilawat, one request each. */
  async save(studentId: string): Promise<void> {
    for (const kind of this.unsent(studentId)) await this.send(studentId, kind);
  }

  private async send(studentId: string, kind: HifzEntryKind): Promise<void> {
    const rules = this.rules(kind);
    const e = this.any(studentId, kind);
    if (rules.invalid(e.form)) {
      this.set(studentId, kind, { status: { kind: 'error', error: 'INVALID' } });
      return;
    }
    const sent = e.submissionId;
    this.keep(studentId, kind, e, 'pending');
    this.set(studentId, kind, { status: { kind: 'sending' } });
    try {
      const res = await rules.send(e.form, {
        studentId,
        sectionId: this.day.section.id,
        date: this.day.date,
        submissionId: sent,
        baseVersion: e.baseVersion,
      });
      const now = this.any(studentId, kind);
      if (res.voided) {
        if (now.submissionId === sent) return this.settle(studentId, kind, null);
        this.keep(studentId, kind, { ...now, baseVersion: null, unanswered: [] }, 'draft');
        this.set(studentId, kind, { saved: null, baseVersion: null, unanswered: [] });
        return;
      }
      if (now.submissionId === sent) {
        removeHifzEntry(this.key, studentId, kind, sent);
        this.set(studentId, kind, {
          saved: res.saved,
          baseVersion: res.saved.version,
          form: rules.fromSaved(res.saved),
          submissionId: this.opts.newId(),
          status: { kind: 'idle' },
          unanswered: [],
        });
      } else {
        // Changed again while it was on its way: the newer change goes on from this version.
        this.keep(studentId, kind, { ...now, baseVersion: res.saved.version }, 'draft');
        this.set(studentId, kind, { saved: res.saved, baseVersion: res.saved.version });
      }
    } catch (error) {
      // What the phone holds now (it may have changed while the request was on its way).
      const now = this.any(studentId, kind);
      if (error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        const theirs = rules.theirs(error.body);
        // Someone who saved the same: settled.
        if (theirs && rules.same(now.form, theirs)) return this.settle(studentId, kind, theirs);
        if (
          theirs &&
          (now.unanswered.includes(theirs.submissionId) || rules.addsTo(now.form, theirs))
        ) {
          // This phone's own earlier save whose answer was lost, or the same lesson saved by an
          // older page without lokma (HR-14): go on from it, silently.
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

  /** Keep my entry: it goes on from theirs (their version), sent again. */
  async keepMine(studentId: string, kind: HifzEntryKind): Promise<void> {
    const e = this.any(studentId, kind);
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
  keepTheirs(studentId: string, kind: HifzEntryKind): void {
    const e = this.any(studentId, kind);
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
      for (const kind of DAY_ENTRY_KINDS) {
        if (this.any(s.id, kind).status.kind === 'retrying') await this.send(s.id, kind);
      }
    }
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  }
}

/** What the server holds for a student's entry of the day (an old cached day has no tilawat). */
function savedOf(student: HifzDayStudent, kind: HifzEntryKind): AnySaved | null {
  return kind === 'TILAWAT' ? (student.tilawat ?? null) : (student.lessons[kind] ?? null);
}
