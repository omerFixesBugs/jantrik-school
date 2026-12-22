import {
  normalizeCardNo,
  type KioskCardFormat,
  type KioskSeenResult,
  type KioskTapAnswer,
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
  nextChunk,
  pruneOld,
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
  /** Taps given up (older than 12 hours, refused as malformed, the queue full). */
  dropped: number;
  /** Whether the server answered the last request (and the browser says it is online). */
  online: boolean;
  /** 429: nothing is sent until then (ms, this browser's clock). */
  pausedUntil: number | null;
  /** Taps stop: the kiosk was switched off (404) or this person may not run it (403). */
  stopped: 'NOT_FOUND' | 'FORBIDDEN' | null;
}

export interface KioskOptions {
  api: <T>(path: string, init?: RequestInit & { json?: unknown }) => Promise<T>;
  userId: string;
  tenantId: string;
  deviceId: string;
  cardFormat: KioskCardFormat;
  /** The config's server time and when its request went and came back: the first correction. */
  serverTime: string;
  sentAt: number;
  receivedAt: number;
  /** Plays a tone (tones.ts); the page makes the sound only after Start. */
  play: (sound: KioskSound) => void;
  /** This browser's clock (tests move it). */
  now?: () => number;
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
 * One kiosk page at work (phase 2 item 9, P2-9.6, P2-9.9, P2-9.17): reads in, the queue on this
 * computer, the requests to the server, and what the page shows. Plain TypeScript (no React), so
 * the rules live in one place; the page renders `getSnapshot()`.
 *
 * - Every read that is a card number is written to the queue first, then sent: at once, without
 *   `at` (the server's time), when nothing waits before it and the browser is online; otherwise
 *   later, in order, KIOSK_CHUNK at a time, each with its `at` (the corrected clock).
 * - Network errors and 5xx retry with backoff (2 s … 60 s), on `online` and when the tab becomes
 *   visible; a 429 keeps the chunk and waits the pause it names.
 * - The clock is corrected by every answer's server time.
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
  private halted = false;
  /** The tap sent at once and waiting for its answer. */
  private live: { id: string; readAt: number; tried: boolean } | null = null;
  private readonly now: () => number;

  constructor(private readonly o: KioskOptions) {
    this.now = o.now ?? Date.now;
    this.offset = clockOffset(o.serverTime, o.sentAt, o.receivedAt);
    this.key = `jantrik.kiosk:${o.userId}:${o.tenantId}:${o.deviceId}`;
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

  private save(queue: KioskQueueState) {
    this.queue = queue;
    writeQueue(this.key, queue);
    this.set({ queued: queue.taps.length, dropped: queue.dropped });
  }

  /** The browser's clock corrected by the server's (ms). */
  clockNow(): number {
    return this.now() + this.offset;
  }

  // ── lifecycle ──

  /** After Start: the heartbeat, the queue left from before, and the page's events. */
  start() {
    // React StrictMode (development) runs effects twice: start → dispose → start.
    if (!this.disposed) return;
    this.disposed = false;
    this.halted = false;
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
    // Normalised once, with the format the kiosk opened with: queued as the decimal the API stores
    // (so a format changed while taps wait cannot change them) and sent as DECIMAL.
    const cardNo = normalizeCardNo(raw, this.o.cardFormat);
    if (cardNo === null) {
      this.show(randomId(), badReadPanel(raw));
      return;
    }
    const tap: QueuedTap = {
      id: randomId(),
      cardNo,
      at: new Date(this.clockNow()).toISOString(),
    };
    const waiting = this.queue.taps.length > 0;
    const { queue, kept } = enqueue(this.queue, tap);
    this.save(queue);
    if (!kept) {
      this.show(tap.id, fullPanel(cardNo));
      return;
    }
    const pausedUntil = this.state.pausedUntil;
    const paused = pausedUntil !== null && pausedUntil > this.now();
    if (!waiting && this.state.online && !paused && !this.inflight && !this.timer) {
      this.live = { id: tap.id, readAt: this.now(), tried: false };
      this.show(tap.id, sendingPanel(cardNo), false);
    } else if (paused) {
      this.show(tap.id, slowDownPanel(cardNo, Math.ceil((pausedUntil - this.now()) / 1000)));
    } else {
      this.show(tap.id, queuedPanel(cardNo));
    }
    void this.flush();
  }

  /** A tap on the panel (with its tone), and in the list of the last ones unless it waits. */
  private show(id: string, view: KioskPanelView, listed = true) {
    const shown: KioskShown = { id, view, shownAt: this.now() };
    const recent = listed
      ? [shown, ...this.state.recent.filter((r) => r.id !== id)].slice(0, RECENT_MAX)
      : this.state.recent;
    this.set({ panel: shown, recent });
    if (view.sound) this.o.play(view.sound);
  }

  /** The panel for the tap sent at once, if it is still the one shown or recent enough. */
  private showLive(id: string, view: KioskPanelView) {
    const live = this.live;
    if (!live || live.id !== id) return;
    this.live = null;
    if (this.now() - live.readAt <= LIVE_MS) this.show(id, view);
    else if (this.state.panel?.id === id) this.set({ panel: null });
  }

  // ── sending ──

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, ms);
  }

  /** Sends the queue's next chunk, and the next, until it is empty or a request fails. */
  private async flush(): Promise<void> {
    while (!this.disposed && !this.halted && !this.state.stopped && !this.inflight && !this.timer) {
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
    const live = this.live && chunk.some((t) => t.id === this.live!.id) ? this.live : null;
    // The tap sent at once takes the server's time; anything that waited sends its own. The number
    // is the one normalised and stored here (decimal): it says so, or a HEX institute would read
    // it again as hex (another number, or someone else's card).
    const taps: KioskTapsInput['taps'] = chunk.map((t) =>
      live && t.id === live.id && !live.tried
        ? { id: t.id, cardNo: t.cardNo, format: 'DECIMAL' }
        : { id: t.id, cardNo: t.cardNo, format: 'DECIMAL', at: t.at },
    );
    if (live) live.tried = true;
    const sentAt = this.now();
    try {
      const res = await this.o.api<KioskTapsResult>(`/attendance/kiosk/${this.o.deviceId}/taps`, {
        method: 'POST',
        json: { taps },
      });
      this.offset = clockOffset(res.serverTime, sentAt, this.now());
      this.attempt = 0;
      this.save(settle(this.queue, res.taps));
      this.set({ online: true, pausedUntil: null });
      if (live) {
        const answer = res.taps.find((a: KioskTapAnswer) => a.id === live.id);
        if (answer) this.showLive(live.id, answerPanel(answer, cardOf(chunk, live.id)));
      }
      return true;
    } catch (error) {
      return this.failed(error, chunk, live?.id ?? null);
    } finally {
      this.inflight = false;
    }
  }

  /** What a failed request means for the queue; true when the queue may go on at once. */
  private failed(error: unknown, chunk: QueuedTap[], liveId: string | null): boolean {
    if (error instanceof ApiError && error.status === 429) {
      // KIOSK_SLOW_DOWN, or the kiosk's requests a minute: the chunk stays and waits.
      const body = error.body as { retryAfter?: number } | undefined;
      const wait = body?.retryAfter ?? error.retryAfter ?? DEFAULT_PAUSE_SEC;
      this.set({ online: true, pausedUntil: this.now() + wait * 1000 });
      this.schedule(wait * 1000);
      if (liveId) this.showLive(liveId, slowDownPanel(cardOf(chunk, liveId), wait));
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
      if (liveId) {
        this.showLive(liveId, answerPanel({ id: liveId, outcome: 'REFUSED', at: '' }, ''));
      }
      return true;
    }
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      // Switched off, removed, the module off or the role gone: the taps stay queued.
      this.set({ online: true, stopped: error.status === 404 ? 'NOT_FOUND' : 'FORBIDDEN' });
      if (liveId) this.showLive(liveId, queuedPanel(cardOf(chunk, liveId)));
      return false;
    }
    if (error instanceof SignedOutError || error instanceof TenantChangedError) {
      // The app takes over (the login page, the "institute changed" dialog); the queue stays.
      this.halted = true;
      return false;
    }
    // The network, 5xx, a busy server: try again with backoff.
    this.set({ online: !(error instanceof NetworkError) && browserOnline() });
    this.schedule(retryDelay(this.attempt));
    this.attempt += 1;
    if (liveId) this.showLive(liveId, queuedPanel(cardOf(chunk, liveId)));
    return false;
  }

  /** The page's heartbeat: the cutoff counts the kiosk as seen; it also corrects the clock. */
  private async seen(): Promise<void> {
    if (this.disposed || this.halted || this.state.stopped) return;
    const sentAt = this.now();
    try {
      const res = await this.o.api<KioskSeenResult>(`/attendance/kiosk/${this.o.deviceId}/seen`, {
        method: 'POST',
      });
      this.offset = clockOffset(res.serverTime, sentAt, this.now());
      const wasOffline = !this.state.online;
      this.set({ online: true });
      // The server is back while a retry waits: send now.
      if (wasOffline || this.timer) this.onWake();
    } catch (error) {
      if (error instanceof NetworkError) this.set({ online: false });
      else if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
        this.set({ stopped: error.status === 404 ? 'NOT_FOUND' : 'FORBIDDEN' });
      }
    }
  }
}

/** What the browser says (it may be wrong one way only: "online" without a way through). */
const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;

const cardOf = (chunk: QueuedTap[], id: string): string =>
  chunk.find((t) => t.id === id)?.cardNo ?? '';
