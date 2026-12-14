import {
  DIARY_BODY_MAX,
  DIARY_GENERAL,
  DIARY_KINDS,
  diaryDueProblem,
  type DiaryDay,
  type DiaryEntryInput,
  type DiaryEntryResponse,
  type DiaryEntryView,
  type DiaryImageRef,
  type DiaryKind,
  type IsoDate,
} from '@jantrik/shared';
import { ApiError, NetworkError } from '@/lib/api/errors';
import {
  listDiaryDrafts,
  readDiaryDraft,
  removeDiaryDraft,
  writeDiaryDraft,
  type DiaryDraftKey,
} from './drafts';

/** What a teacher types for one entry. */
export interface DiaryForm {
  body: string;
  /** Homework only. */
  dueOn: IsoDate | null;
}

/** Where one entry's work is (the screen always says it). */
export type DiaryEntryStatus =
  /** Nothing to send: as saved (or nothing written and not touched). */
  | { kind: 'idle' }
  /** Changed on this phone, not sent yet. */
  | { kind: 'draft' }
  | { kind: 'sending' }
  /** The server could not be reached (or failed): kept on the phone, sent again by itself. */
  | { kind: 'retrying' }
  /** Someone else saved (or withdrew) this entry since: keep mine or keep theirs. */
  | { kind: 'conflict'; theirs: DiaryEntryView | null }
  /** Refused (fix it and save again), e.g. the edit window closed; 'INVALID' before sending. */
  | { kind: 'error'; error: unknown };

/** One entry of the day: a section, a subject (or the general note) and a kind. */
export interface DiaryEntryState {
  sectionId: string;
  subjectId: string | null;
  kind: DiaryKind;
  form: DiaryForm;
  /** The live entry as the server last said (null: none). */
  saved: DiaryEntryView | null;
  baseVersion: number | null;
  submissionId: string;
  status: DiaryEntryStatus;
  /** When it was last confirmed (for "saved at 10:42"). */
  savedAt: number | null;
  /**
   * The submission ids of sends whose answer never came (at most 5): if the server later holds one
   * of them, that save was this phone's own, and the entry goes on from it without a conflict.
   */
  unanswered: string[];
}

export interface DiaryPair {
  sectionId: string;
  subjectId: string | null;
}

const UNANSWERED_KEPT = 5;
const RETRY_MS = 15_000;
const UNSENT: DiaryEntryStatus['kind'][] = ['draft', 'sending', 'retrying', 'error', 'conflict'];

export const entryKey = (sectionId: string, subjectId: string | null, kind: DiaryKind): string =>
  `${sectionId}:${subjectId ?? DIARY_GENERAL}:${kind}`;

const blank = (): DiaryForm => ({ body: '', dueOn: null });
const formOf = (e: DiaryEntryView): DiaryForm => ({ body: e.body, dueOn: e.dueOn });

/** What the server would keep: the text trimmed at the ends. */
export const sameAsSaved = (form: DiaryForm, saved: DiaryEntryView | null | undefined): boolean =>
  saved !== null &&
  saved !== undefined &&
  form.body.trim() === saved.body &&
  form.dueOn === saved.dueOn;

/** Why a form cannot be sent (null: it can). */
export function formProblem(
  form: DiaryForm,
  kind: DiaryKind,
  date: IsoDate,
): 'EMPTY' | 'TOO_LONG' | 'DUE_NOT_ALLOWED' | 'DUE_OUT_OF_RANGE' | null {
  const body = form.body.trim();
  if (!/\S/u.test(body)) return 'EMPTY';
  if (body.length > DIARY_BODY_MAX) return 'TOO_LONG';
  return diaryDueProblem(kind, date, form.dueOn);
}

/**
 * The diary day screen's rules (the screen only renders this state): one entry per section,
 * subject (or general note) and kind on the day; every keystroke kept on the phone; sent on Save
 * (never a half-typed sentence), one request per entry, "also post to" copies included; conflicts
 * settled silently when the saved entry says the same or was this phone's own; retries every
 * 15 s and when the phone is back online (HW-29).
 */
export class DiaryDayController {
  private readonly entries = new Map<string, DiaryEntryState>();
  /** Withdrawn entries of the day (the server's, and those withdrawn here). */
  private withdrawnViews: DiaryEntryView[];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** No change is announced while the constructor runs (React is rendering then). */
  private ready = false;
  /**
   * Set when the day's screen goes: a send still on its way then neither retries nor touches the
   * phone's drafts, which the day opened again (or another tab) may hold newer by now.
   */
  private destroyed = false;
  private readonly onOnline = () => void this.retryAll();
  private readonly pendingOnOpen: string[] = [];

  constructor(
    readonly day: DiaryDay,
    private readonly opts: {
      userId: string;
      tenantId: string;
      send: (input: DiaryEntryInput) => Promise<DiaryEntryResponse>;
      withdraw: (id: string, reason: string) => Promise<DiaryEntryResponse>;
      newId: () => string;
      onChange: () => void;
    },
  ) {
    this.withdrawnViews = day.entries.filter((e) => e.status === 'WITHDRAWN');
    for (const e of day.entries) {
      if (e.status === 'LIVE') this.create(day.section.id, e.subject?.id ?? null, e.kind);
    }
    for (const pair of this.pairs()) {
      for (const kind of DIARY_KINDS) this.create(day.section.id, pair.subjectId, kind);
    }
    // Drafts of this section and day kept for a pair that cannot be written now (a subject
    // deactivated meanwhile, the window closed): shown with the reason, never dropped silently.
    for (const d of listDiaryDrafts(opts.userId, opts.tenantId)) {
      if (d.sectionId === day.section.id && d.date === day.date) {
        this.create(d.sectionId, d.subjectId, d.kind);
      }
    }
    this.ready = true;
  }

  /** The pairs this person writes in the day's section: the writable subjects, the general note. */
  pairs(): DiaryPair[] {
    const sectionId = this.day.section.id;
    return [
      ...(this.day.general ? [{ sectionId, subjectId: null }] : []),
      ...this.day.subjects.filter((s) => s.writable).map((s) => ({ sectionId, subjectId: s.id })),
    ];
  }

  private draftKey(sectionId: string, subjectId: string | null, kind: DiaryKind): DiaryDraftKey {
    return {
      userId: this.opts.userId,
      tenantId: this.opts.tenantId,
      sectionId,
      subjectId,
      date: this.day.date,
      kind,
    };
  }

  private writable(sectionId: string, subjectId: string | null): boolean {
    if (sectionId === this.day.section.id) {
      return subjectId === null
        ? this.day.general
        : Boolean(this.day.subjects.find((s) => s.id === subjectId)?.writable);
    }
    const sib = this.day.siblings.find((s) => s.section.id === sectionId);
    return Boolean(sib && (subjectId === null ? sib.general : sib.subjectIds.includes(subjectId)));
  }

  /** The entry's state, made the first time it is asked for (a kept draft goes on from there). */
  private create(sectionId: string, subjectId: string | null, kind: DiaryKind): DiaryEntryState {
    const key = entryKey(sectionId, subjectId, kind);
    const existing = this.entries.get(key);
    if (existing) return existing;
    const entries =
      sectionId === this.day.section.id
        ? this.day.entries
        : (this.day.siblings.find((s) => s.section.id === sectionId)?.entries ?? []);
    const saved =
      entries.find(
        (e) => e.status === 'LIVE' && (e.subject?.id ?? null) === subjectId && e.kind === kind,
      ) ?? null;
    const kept = readDiaryDraft(this.draftKey(sectionId, subjectId, kind));
    const state: DiaryEntryState = {
      sectionId,
      subjectId,
      kind,
      form: kept ? { body: kept.body, dueOn: kept.dueOn } : saved ? formOf(saved) : blank(),
      saved,
      baseVersion: kept ? kept.baseVersion : (saved?.version ?? null),
      submissionId: kept?.submissionId ?? this.opts.newId(),
      status: kept
        ? this.writable(sectionId, subjectId)
          ? { kind: 'draft' }
          : { kind: 'error', error: 'READ_ONLY' }
        : { kind: 'idle' },
      savedAt: null,
      unanswered: kept?.sent ?? [],
    };
    this.entries.set(key, state);
    // A kept draft the server already holds word for word needs no send.
    if (kept && saved && sameAsSaved(state.form, saved) && kept.baseVersion === saved.version) {
      this.settle(key, saved);
    } else if (kept?.state === 'pending' && state.status.kind === 'draft') {
      // Sent before the page closed (its answer lost): sent again once started.
      this.pendingOnOpen.push(key);
    }
    return this.entries.get(key)!;
  }

  /**
   * Listen for the connection coming back and send what was pending when the page opened. Also
   * after destroy() on the same controller: React's StrictMode runs the effect's cleanup and the
   * effect again in development, before anything is typed or sent.
   */
  start(): void {
    this.destroyed = false;
    if (typeof window !== 'undefined') window.addEventListener('online', this.onOnline);
    const pending = this.pendingOnOpen.splice(0);
    if (pending.length > 0) {
      setTimeout(() => {
        void (async () => {
          for (const key of pending) await this.send(key);
        })();
      }, 0);
    }
  }

  entry(sectionId: string, subjectId: string | null, kind: DiaryKind): DiaryEntryState {
    return (
      this.entries.get(entryKey(sectionId, subjectId, kind)) ??
      this.create(sectionId, subjectId, kind)
    );
  }

  private set(key: string, next: Partial<DiaryEntryState>): void {
    if (this.destroyed) return;
    this.entries.set(key, { ...this.entries.get(key)!, ...next });
    if (this.ready) this.opts.onChange();
  }

  /** The day's live entries of its section as this phone knows them, and the withdrawn ones. */
  dayEntries(): DiaryEntryView[] {
    const live = [...this.entries.values()]
      .filter((e) => e.sectionId === this.day.section.id && e.saved)
      .map((e) => e.saved!);
    const ids = new Set(live.map((e) => e.id));
    return [...live, ...this.withdrawnViews.filter((e) => !ids.has(e.id))];
  }

  /** Every entry kept on the phone and not confirmed (any section of the day). */
  unsentCount(): number {
    return [...this.entries.values()].filter((e) => UNSENT.includes(e.status.kind)).length;
  }

  /**
   * How many entries are in one state: 'retrying' ones are what "Send now" sends (saved, the
   * server not reached); 'draft' ones wait for their own Save.
   */
  statusCount(kind: DiaryEntryStatus['kind']): number {
    return [...this.entries.values()].filter((e) => e.status.kind === kind).length;
  }

  /** Entries someone else changed meanwhile, or the server refused: each kept until dropped. */
  problems(): DiaryEntryState[] {
    return [...this.entries.values()].filter(
      (e) => e.status.kind === 'conflict' || e.status.kind === 'error',
    );
  }

  /** A change on the phone: kept at once, with a new submission id. */
  edit(
    sectionId: string,
    subjectId: string | null,
    kind: DiaryKind,
    patch: Partial<DiaryForm>,
  ): void {
    const e = this.entry(sectionId, subjectId, kind);
    const key = entryKey(sectionId, subjectId, kind);
    const form = { ...e.form, ...patch };
    const submissionId = this.opts.newId();
    // While a save is on its way, a change becomes the next revision (sent after its answer).
    this.keep({ ...e, form, submissionId }, 'draft');
    this.set(key, {
      form,
      submissionId,
      status: e.status.kind === 'sending' ? e.status : { kind: 'draft' },
    });
  }

  private keep(e: DiaryEntryState, state: 'draft' | 'pending'): void {
    if (this.destroyed) return;
    writeDiaryDraft(this.draftKey(e.sectionId, e.subjectId, e.kind), {
      body: e.form.body,
      dueOn: e.form.dueOn,
      baseVersion: e.baseVersion,
      submissionId: e.submissionId,
      state,
      ...(e.unanswered.length > 0 ? { sent: e.unanswered } : {}),
    });
  }

  /** As the server holds it: nothing left on the phone. */
  private settle(key: string, saved: DiaryEntryView | null): void {
    if (this.destroyed) return;
    const e = this.entries.get(key)!;
    removeDiaryDraft(this.draftKey(e.sectionId, e.subjectId, e.kind));
    this.set(key, {
      saved,
      baseVersion: saved?.version ?? null,
      form: saved ? formOf(saved) : blank(),
      submissionId: this.opts.newId(),
      status: { kind: 'idle' },
      unanswered: [],
    });
  }

  /**
   * Save one entry of a pair, the kind of the composer whose Save was pressed (the other kind's
   * text stays on the phone until its own Save: never a half-typed sentence, HW-29), and copy it
   * to the ticked sections of "also post to" (HW-6): each copy is its own entry, draft and request
   * there, sent from that section's entry (its version) when it has one.
   */
  async save(pair: DiaryPair, kind: DiaryKind, alsoTo: string[] = []): Promise<void> {
    const e = this.entry(pair.sectionId, pair.subjectId, kind);
    if (!['draft', 'retrying', 'error'].includes(e.status.kind)) return;
    const copies = alsoTo.filter(
      (id) => id !== pair.sectionId && this.writable(id, pair.subjectId),
    );
    for (const sectionId of copies) {
      const copy = this.entry(sectionId, pair.subjectId, kind);
      if (!(copy.status.kind === 'idle' && sameAsSaved(e.form, copy.saved))) {
        this.edit(sectionId, pair.subjectId, kind, { ...e.form });
      }
    }
    await this.send(entryKey(pair.sectionId, pair.subjectId, kind));
    for (const sectionId of copies) {
      const key = entryKey(sectionId, pair.subjectId, kind);
      if (this.entries.get(key)!.status.kind === 'draft') await this.send(key);
    }
  }

  private async send(key: string): Promise<void> {
    if (this.destroyed) return;
    const e = this.entries.get(key)!;
    if (!this.writable(e.sectionId, e.subjectId)) {
      this.set(key, { status: { kind: 'error', error: 'READ_ONLY' } });
      return;
    }
    const problem = formProblem(e.form, e.kind, this.day.date);
    if (problem) {
      this.set(key, { status: { kind: 'error', error: problem } });
      return;
    }
    const sent = e.submissionId;
    this.keep(e, 'pending');
    this.set(key, { status: { kind: 'sending' } });
    try {
      const res = await this.opts.send({
        sectionId: e.sectionId,
        subjectId: e.subjectId,
        date: this.day.date,
        kind: e.kind,
        body: e.form.body,
        dueOn: e.kind === 'HOMEWORK' ? e.form.dueOn : null,
        submissionId: sent,
        baseVersion: e.baseVersion,
      });
      const now = this.entries.get(key)!;
      if (res.entry.status === 'WITHDRAWN') {
        // A retry answered from an entry withdrawn since: it is not on anyone's page any more.
        this.withdrawnViews = [
          ...this.withdrawnViews.filter((x) => x.id !== res.entry.id),
          res.entry,
        ];
        if (now.submissionId === sent) return this.settle(key, null);
        const rebased = { ...now, saved: null, baseVersion: null, unanswered: [] };
        this.keep(rebased, 'draft');
        this.set(key, {
          saved: null,
          baseVersion: null,
          unanswered: [],
          status: { kind: 'draft' },
        });
        return;
      }
      if (this.destroyed) return;
      if (now.submissionId === sent) {
        removeDiaryDraft(this.draftKey(e.sectionId, e.subjectId, e.kind), sent);
        this.set(key, {
          saved: res.entry,
          baseVersion: res.entry.version,
          form: formOf(res.entry),
          submissionId: this.opts.newId(),
          status: { kind: 'idle' },
          savedAt: Date.now(),
          unanswered: [],
        });
      } else {
        // Changed again while it was on its way: the newer change goes on from this version.
        const rebased = { ...now, saved: res.entry, baseVersion: res.entry.version };
        this.keep(rebased, 'draft');
        this.set(key, {
          saved: res.entry,
          baseVersion: res.entry.version,
          status: { kind: 'draft' },
        });
      }
    } catch (error) {
      // What the phone holds now (it may have changed while the request was on its way).
      const now = this.entries.get(key)!;
      if (error instanceof ApiError && error.status === 409 && error.code === 'VERSION_CONFLICT') {
        const theirs = (error.body as { entry?: DiaryEntryView | null } | undefined)?.entry ?? null;
        // Someone who saved the same: settled.
        if (theirs && sameAsSaved(now.form, theirs)) return this.settle(key, theirs);
        if (theirs && now.unanswered.includes(theirs.submissionId)) {
          // This phone's own earlier save whose answer was lost: go on from it, silently.
          const rebased = { ...now, saved: theirs, baseVersion: theirs.version, unanswered: [] };
          this.keep(rebased, 'draft');
          this.set(key, { ...rebased, status: { kind: 'draft' } });
          return this.send(key);
        }
        this.keep(now, 'draft');
        this.set(key, { status: { kind: 'conflict', theirs } });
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
        // Only the text that was sent is pending: a change typed after Save stays a draft (never
        // sent by itself when the day opens again).
        this.keep({ ...now, unanswered }, now.submissionId === sent ? 'pending' : 'draft');
        this.set(key, {
          status: now.submissionId === sent ? { kind: 'retrying' } : { kind: 'draft' },
          unanswered,
        });
        this.scheduleRetry();
        return;
      }
      this.keep(now, 'draft');
      this.set(key, { status: { kind: 'error', error } });
    }
  }

  /**
   * Photos changed on the server (diary item 11): each entry's photos as answered. Its text,
   * version and draft are untouched (a photo is never part of the text's save).
   */
  /** A saved entry's photos as this day knows them (none: not one of this day's entries). */
  imagesOf(entryId: string): readonly DiaryImageRef[] {
    for (const e of this.entries.values()) if (e.saved?.id === entryId) return e.saved.images;
    return [];
  }

  photosChanged(entries: DiaryEntryView[]): void {
    for (const view of entries) {
      const key = entryKey(view.sectionId, view.subject?.id ?? null, view.kind);
      const e = this.entries.get(key);
      if (e?.saved?.id === view.id) this.set(key, { saved: { ...e.saved, images: view.images } });
    }
  }

  /** Keep mine: it goes on from theirs (their version, or a new entry), sent again. */
  async keepMine(sectionId: string, subjectId: string | null, kind: DiaryKind): Promise<void> {
    const key = entryKey(sectionId, subjectId, kind);
    const e = this.entries.get(key);
    if (e?.status.kind !== 'conflict') return;
    const theirs = e.status.theirs;
    this.set(key, {
      saved: theirs,
      baseVersion: theirs?.version ?? null,
      submissionId: this.opts.newId(),
      status: { kind: 'draft' },
    });
    await this.send(key);
  }

  /** Keep theirs (or drop a refused change): my change is dropped. */
  keepTheirs(sectionId: string, subjectId: string | null, kind: DiaryKind): void {
    const key = entryKey(sectionId, subjectId, kind);
    const e = this.entries.get(key);
    if (!e) return;
    this.settle(key, e.status.kind === 'conflict' ? e.status.theirs : e.saved);
  }

  /** Withdraw a live entry with a reason; the error (refused, offline) is the caller's to show. */
  async withdraw(entry: DiaryEntryView, reason: string): Promise<void> {
    const res = await this.opts.withdraw(entry.id, reason);
    this.withdrawnViews = [...this.withdrawnViews.filter((x) => x.id !== res.entry.id), res.entry];
    const key = entryKey(entry.sectionId, entry.subject?.id ?? null, entry.kind);
    const e = this.entries.get(key);
    if (e?.saved?.id === entry.id) {
      // The day is free for a new entry; a change typed meanwhile stays as a new draft.
      if (e.status.kind === 'idle') this.settle(key, null);
      else {
        const rebased = { ...e, saved: null, baseVersion: null };
        this.keep(rebased, 'draft');
        this.set(key, { saved: null, baseVersion: null });
      }
    } else if (this.ready) {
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
    for (const [key, e] of [...this.entries]) {
      if (e.status.kind === 'retrying') await this.send(key);
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.onOnline);
  }
}
