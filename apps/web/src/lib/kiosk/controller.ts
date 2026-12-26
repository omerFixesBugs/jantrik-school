import {
  normalizeCardNo,
  type KioskCardFormat,
  type KioskSeenResult,
  type KioskTapsInput,
  type KioskTapsResult,
} from '@jantrik/shared';
import { ApiError, NetworkError, SignedOutError, TenantChangedError } from '@/lib/api/errors';
import { randomId } from '@/lib/uuid';
import {
  answerPanel,
  badReadPanel,
  fullPanel,
  queuedPanel,
  sendingPanel,
  slowDownPanel,
  type KioskPanelView,
  type KioskSound,
} from './panel';
import {
  clockOffset,
  dropTaps,
  enqueue,
  monotonicNow,
  nextChunk,
  pruneOld,
  queueKey,
  readQueue,
  retryDelay,
  settle,
  writeQueue,
  type KioskQueueState,
  type QueuedTap,
} from './queue';

/** A tap on the panel or in the list of the last ones. */
export interface KioskShown {
  /** The tap's id (a read refused here has one too). */
  id: string;
  view: KioskPanelView;
  /** When it was shown (ms, this browser's clock). */
  shownAt: number;
}

export interface KioskState {
  /** The large panel: the latest tap; null while waiting for a card. */
  panel: KioskShown | null;
  /** The last taps answered or kept here, newest first: at most RECENT_MAX, each for RECENT_MS. */
  recent: KioskShown[];
  /** Taps waiting on this computer. */
  queued: number;
  /** Taps given up (older than 12 hours, refused for their time, a flood or as malformed, the queue full). */
  dropped: number;
  /** Whether the server answered the last request (and the browser says it is online). */
  online: boolean;
  /** 429: nothing is sent until then (ms, this browser's clock). */
  pausedUntil: number | null;
  /**
   * Taps stop: the kiosk was switched off (404), this person may not run it (403), or the session
   * ended or now belongs to another institute (HALTED: the app takes over; for a kiosk login, the
   * login ended: revoked or never paired, so the tablet is paired again). Queued taps stay.
   */
  stopped: 'NOT_FOUND' | 'FORBIDDEN' | 'HALTED' | null;
}

export interface KioskOptions {
  api: <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
  /**
   * Whose queue this is: the signed-in person's id, or `login-<id>` for a kiosk login (9c). Taps
   * queued here go only under the same one.
   */
  userId: string;
  tenantId: string;
  deviceId: string;
  /**
   * Where the kiosk's taps and heartbeat go: `/attendance/kiosk/<deviceId>` for a person (the
   * default), `/kiosk` for a kiosk login (9c: its own kiosk, no id in the path).
   */
  base?: string;
  /** The institute's card format when the kiosk opened (the heartbeat answers it again). */
  cardFormat: KioskCardFormat;
  /** The heartbeat answered another card format: the page reads its config again. */
  onConfigChange?: () => void;
  /**
   * The config's server time and when its request went and came back, by `monotonicNow()` (never
   * `Date.now()`, which steps with the computer's clock): the first correction.
   */
  serverTime: string;
  sentAt: number;
  receivedAt: number;
  /** Plays a tone (tones.ts); the page makes the sound only after Start. */
  play: (sound: KioskSound) => void;
  /** This browser's clock, for what the page shows (tests move it). */
  now?: () => number;
  /** The clock that never steps, for tap times (default `monotonicNow`). */
  mono?: () => number;
}

/** The last taps listed, each for this long. */
export const RECENT_MAX = 3;
export const RECENT_MS = 10_000;
/** The panel goes back to "tap your card" after this long. */
export const PANEL_MS = 10_000;
/** A tap sent at once fills the panel only when its answer comes this soon after the read. */
export const LIVE_MS = 10_000;
/** The page's heartbeat (`…/seen`). */
export const SEEN_EVERY_MS = 60_000;
/** A 429 without a wait in it waits this long (s). */
const DEFAULT_PAUSE_SEC = 60;
/**
 * A request with no answer by then is aborted and counts as the network down: the taps stay
 * queued and go again (the same `at`, so a tap the server did store is answered as a repeat).
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * One kiosk page at work (phase 2 item 9, P2-9.6, P2-9.9, P2-9.17): reads in, the queue on this
 * computer, the requests to the server, and what the page shows. Plain TypeScript (no React), so
 * the rules live in one place; the page renders `getSnapshot()`.
 *
 * - Every read that is a card number is written to the queue first, then sent. With the way
 *   clear (online, not paused, nothing waiting but other live taps) it is a live tap: sent at
 *   once, or right after the request in flight, and its answer fills the panel while it is the
 *   tap shown. Otherwise it is "saved, will send" and goes later, in order, KIOSK_CHUNK at a time.
 *   Every tap goes with `at`, its read time in whole seconds, the same on every retry.
 * - An answer for a tap no longer on the panel only updates its row in the last taps: at a busy
 *   gate the panel and the tone are always the newest tap's.
 * - Network errors, 5xx and a request with no answer in REQUEST_TIMEOUT_MS retry with backoff
 *   (2 s … 60 s), on `online` and when the tab becomes visible; a 429 keeps the chunk and waits
 *   the pause it names.
 * - The clock is corrected by every answer's server time (against a monotonic clock, so a step of
 *   the computer's clock cannot move taps); the card format by every heartbeat.
 */
export class KioskController {
  private queue: KioskQueueState;
  private readonly key: string;
  private state: KioskState;
  private readonly listeners = new Set<() => void>();
  private offset: number;
  private attempt = 0;
  private inflight = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private disposed = true;
  /**
   * Taps read while the way was clear (online, not paused, nothing waiting but other such taps):
   * sent at once or right after the request in flight; their answers fill the panel while they
   * are the tap on it. The value is when each was read (ms, the monotonic clock).
   */
  private readonly live = new Map<string, number>();
  /** The card format reads are normalised with: the config's, then each heartbeat's. */
  private format: KioskCardFormat;
  private readonly now: () => number;
  private readonly mono: () => number;
  private readonly base: string;

  constructor(private readonly o: KioskOptions) {
    this.base = o.base ?? `/attendance/kiosk/${o.deviceId}`;
    this.now = o.now ?? Date.now;
    this.mono = o.mono ?? monotonicNow;
    this.offset = clockOffset(o.serverTime, o.sentAt, o.receivedAt);
    this.format = o.cardFormat;
    this.key = queueKey(o.userId, o.tenantId, o.deviceId);
    this.queue = readQueue(this.key);
    this.state = {
      panel: null,
      recent: [],
      queued: this.queue.taps.length,
      dropped: this.queue.dropped,
      online: true,
      pausedUntil: null,
      stopped: null,
    };
  }

  // ── store interface (useSyncExternalStore) ──
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.state;

  private set(patch: Partial<KioskState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  /**
   * The queue, written at once. Never after dispose: a controller left behind (a request answered
   * after the page closed, the StrictMode remount) must not overwrite what a newer one stored.
   * Two tabs of the same kiosk (same account) each keep the queue in memory and write it whole, so
   * the last write wins: a tap waiting in one tab can vanish from storage while that tab still
   * sends it, and is lost only if that tab closes first. Run one tab per kiosk.
   */
  private save(queue: KioskQueueState) {
    if (this.disposed) return;
    this.queue = queue;
    writeQueue(this.key, queue);
    this.set({ queued: queue.taps.length, dropped: queue.dropped });
  }

  /**
   * The server's clock as this page keeps it (ms): the monotonic clock plus the last offset, so a
   * step of the computer's clock (time sync) between two answers cannot move a tap's time.
   */
  clockNow(): number {
    return this.mono() + this.offset;
  }

  // ── lifecycle ──

  /** After Start: the heartbeat, the queue left from before, and the page's events. */
  start() {
    // React StrictMode (development) runs effects twice: start → dispose → start.
    if (!this.disposed) return;
    this.disposed = false;
    // What is stored now: another controller may have written it since this one was made.
    this.queue = readQueue(this.key);
    window.addEventListener('online', this.onWake);
    window.addEventListener('offline', this.onOffline);
    document.addEventListener('visibilitychange', this.onVisible);
    this.ticker = setInterval(this.expire, 1_000);
    this.heartbeat = setInterval(() => void this.seen(), SEEN_EVERY_MS);
    this.save(pruneOld(this.queue, this.clockNow()));
    this.set({ online: browserOnline() });
    void this.seen();
    void this.flush();
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearInterval(this.ticker);
    clearInterval(this.heartbeat);
    window.removeEventListener('online', this.onWake);
    window.removeEventListener('offline', this.onOffline);
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  /** Back online, or the tab shown again: send now, unless a 429 pause still runs. */
  private onWake = () => {
    const paused = this.state.pausedUntil;
    if (paused !== null && paused > this.now()) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = 0;
    void this.flush();
  };
  private onOffline = () => this.set({ online: false });
  private onVisible = () => document.visibilityState === 'visible' && this.onWake();

  /** Every second: the panel and the list of last taps clear after their time; a pause ends. */
  private expire = () => {
    const now = this.now();
    const { panel, recent, pausedUntil } = this.state;
    const patch: Partial<KioskState> = {};
    // A panel waiting for an answer stays until the answer or the retry replaces it.
    if (panel && panel.view.kind !== 'SENDING' && now - panel.shownAt > PANEL_MS) {
      patch.panel = null;
    }
    const fresh = recent.filter((r) => now - r.shownAt <= RECENT_MS);
    if (fresh.length !== recent.length) patch.recent = fresh;
    if (pausedUntil !== null && pausedUntil <= now) patch.pausedUntil = null;
    if (Object.keys(patch).length > 0) this.set(patch);
  };

  /** The operator saw the count of dropped taps. */
  clearDropped() {
    this.save({ ...this.queue, dropped: 0 });
  }

  // ── reading ──

  /** A number the reader typed (it passed the reader check). */
  read(raw: string) {
    if (this.disposed || this.state.stopped) return;
    // Normalised once, with the institute's format as last heard: queued as the decimal the API
    // stores (so a format changed while taps wait cannot change them) and sent as DECIMAL.
    const cardNo = normalizeCardNo(raw, this.format);
    if (cardNo === null) {
      this.show(randomId(), badReadPanel(raw));
      return;
    }
    // The read time by the corrected clock, in whole seconds (a punch's precision). Sent with
    // every attempt, live or queued, so a retry after a lost answer is the same punch: the server
    // answers it as a repeat instead of storing it again.
    const tap: QueuedTap = {
      id: randomId(),
      cardNo,
      at: new Date(Math.floor(this.clockNow() / 1000) * 1000).toISOString(),
    };
    // Only live taps ahead of it (in flight, or going right after): the way is clear.
    const clear = this.queue.taps.every((t) => this.live.has(t.id));
    const { queue, kept } = enqueue(this.queue, tap);
    this.save(queue);
    if (!kept) {
      this.show(tap.id, fullPanel(cardNo));
      return;
    }
    const pausedUntil = this.state.pausedUntil;
    const paused = pausedUntil !== null && pausedUntil > this.now();
    if (clear && this.state.online && !paused && !this.timer) {
      this.live.set(tap.id, this.mono());
      this.show(tap.id, sendingPanel(cardNo));
    } else if (paused) {
      this.show(tap.id, slowDownPanel(cardNo, Math.ceil((pausedUntil - this.now()) / 1000)));
    } else {
      this.show(tap.id, queuedPanel(cardNo));
    }
    void this.flush();
  }

  /** A tap on the panel (with its tone) and at the top of the last taps. */
  private show(id: string, view: KioskPanelView) {
    const shown: KioskShown = { id, view, shownAt: this.now() };
    const recent = [shown, ...this.state.recent.filter((r) => r.id !== id)].slice(0, RECENT_MAX);
    this.set({ panel: shown, recent });
    if (view.sound) this.o.play(view.sound);
  }

  /**
   * What became of a tap (its answer, or that it now waits). A live tap still on the panel takes
   * it again, with its tone, within LIVE_MS (later, the panel goes back to waiting). Otherwise
   * only its row in the last taps changes, quietly: at a busy gate the panel and the tone are
   * always the newest tap's.
   */
  private update(id: string, view: KioskPanelView) {
    const readAt = this.live.get(id);
    this.live.delete(id);
    const onPanel = this.state.panel?.id === id;
    if (onPanel && readAt !== undefined && this.mono() - readAt <= LIVE_MS) {
      this.show(id, view);
      return;
    }
    const patch: Partial<KioskState> = {};
    if (this.state.recent.some((r) => r.id === id)) {
      patch.recent = this.state.recent.map((r) => (r.id === id ? { ...r, view } : r));
    }
    if (onPanel && readAt !== undefined) patch.panel = null;
    if (Object.keys(patch).length > 0) this.set(patch);
  }

  /** The live taps still waiting, after a failure that stops sending: they wait like any other. */
  private liveNowWait(view: (cardNo: string) => KioskPanelView) {
    const cards = new Map(this.queue.taps.map((t) => [t.id, t.cardNo]));
    for (const id of [...this.live.keys()]) {
      const cardNo = cards.get(id);
      if (cardNo === undefined) this.live.delete(id);
      else this.update(id, view(cardNo));
    }
  }

  // ── sending ──

  /** One API call, aborted after REQUEST_TIMEOUT_MS: a hung connection must not stop the gate. */
  private request<T>(path: string, init: RequestInit & { json?: unknown }): Promise<T> {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new NetworkError());
      }, REQUEST_TIMEOUT_MS);
    });
    return Promise.race([this.o.api<T>(path, { ...init, signal: abort.signal }), timeout]).finally(
      () => clearTimeout(timer),
    );
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, ms);
  }

  /** Sends the queue's next chunk, and the next, until it is empty or a request fails. */
  private async flush(): Promise<void> {
    while (!this.disposed && !this.state.stopped && !this.inflight && !this.timer) {
      this.save(pruneOld(this.queue, this.clockNow()));
      const chunk = nextChunk(this.queue);
      if (chunk.length === 0) return;
      const ok = await this.send(chunk);
      if (!ok) return;
    }
  }

  /** One request; true when the queue may go on at once. */
  private async send(chunk: QueuedTap[]): Promise<boolean> {
    this.inflight = true;
    // Each tap with its own read time. The number is the one normalised and stored here
    // (decimal): it says so, or a HEX institute would read it again as hex (another number, or
    // someone else's card).
    const taps: KioskTapsInput['taps'] = chunk.map((t) => ({
      id: t.id,
      cardNo: t.cardNo,
      format: 'DECIMAL',
      at: t.at,
    }));
    const sentAt = this.mono();
    try {
      const res = await this.request<KioskTapsResult>(`${this.base}/taps`, {
        method: 'POST',
        json: { taps },
      });
      this.offset = clockOffset(res.serverTime, sentAt, this.mono());
      this.attempt = 0;
      this.save(settle(this.queue, res.taps));
      this.set({ online: true, pausedUntil: null });
      for (const answer of res.taps) {
        this.update(answer.id, answerPanel(answer, cardOf(chunk, answer.id)));
      }
      return true;
    } catch (error) {
      return this.failed(error, chunk);
    } finally {
      this.inflight = false;
    }
  }

  /** What a failed request means for the queue; true when the queue may go on at once. */
  private failed(error: unknown, chunk: QueuedTap[]): boolean {
    if (error instanceof ApiError && error.status === 429) {
      // KIOSK_SLOW_DOWN, or the kiosk's requests a minute: the chunk stays and waits.
      const body = error.body as { retryAfter?: number } | undefined;
      const wait = body?.retryAfter ?? error.retryAfter ?? DEFAULT_PAUSE_SEC;
      this.set({ online: true, pausedUntil: this.now() + wait * 1000 });
      this.schedule(wait * 1000);
      this.liveNowWait((cardNo) => slowDownPanel(cardNo, wait));
      return false;
    }
    if (error instanceof ApiError && error.status === 400) {
      // Malformed (it never should be): dropped and counted, so the rest can go.
      this.save(
        dropTaps(
          this.queue,
          chunk.map((t) => t.id),
        ),
      );
      for (const t of chunk) {
        this.update(t.id, answerPanel({ id: t.id, outcome: 'REFUSED', at: '' }, t.cardNo));
      }
      return true;
    }
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      // Switched off, removed, the module off or the role gone: the taps stay queued.
      this.set({ online: true, stopped: error.status === 404 ? 'NOT_FOUND' : 'FORBIDDEN' });
      this.liveNowWait(queuedPanel);
      return false;
    }
    if (error instanceof SignedOutError || error instanceof TenantChangedError) {
      // The app takes over (the login page, the "institute changed" dialog); the queue stays.
      this.set({ stopped: 'HALTED' });
      this.liveNowWait(queuedPanel);
      return false;
    }
    // The network, 5xx, a busy server: try again with backoff.
    this.set({ online: !(error instanceof NetworkError) && browserOnline() });
    this.schedule(retryDelay(this.attempt));
    this.attempt += 1;
    this.liveNowWait(queuedPanel);
    return false;
  }

  /** The page's heartbeat: the cutoff counts the kiosk as seen; it also corrects the clock. */
  private async seen(): Promise<void> {
    if (this.disposed || this.state.stopped) return;
    const sentAt = this.mono();
    try {
      const res = await this.request<KioskSeenResult>(`${this.base}/seen`, {
        method: 'POST',
      });
      this.offset = clockOffset(res.serverTime, sentAt, this.mono());
      // The format changed while the page stays open (it may for days): reads use the new one.
      if (res.cardFormat && res.cardFormat !== this.format) {
        this.format = res.cardFormat;
        this.o.onConfigChange?.();
      }
      const wasOffline = !this.state.online;
      this.set({ online: true });
      // The server is back while a retry waits: send now.
      if (wasOffline || this.timer) this.onWake();
    } catch (error) {
      if (error instanceof NetworkError) {
        this.set({ online: false });
        return;
      }
      if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
        this.set({ stopped: error.status === 404 ? 'NOT_FOUND' : 'FORBIDDEN' });
      } else if (error instanceof SignedOutError || error instanceof TenantChangedError) {
        this.set({ stopped: 'HALTED' });
      } else {
        return;
      }
      // Stopped: nothing more is sent, so a live tap waiting behind a request waits like any
      // other (its panel would say "sending" for ever).
      this.liveNowWait(queuedPanel);
    }
  }
}

/** What the browser says (it may be wrong one way only: "online" without a way through). */
const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

const cardOf = (chunk: QueuedTap[], id: string): string =>
  chunk.find((t) => t.id === id)?.cardNo ?? '';
