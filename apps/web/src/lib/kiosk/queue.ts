import { KIOSK_TAP_MAX_AGE_MS, type KioskTapAnswer } from '@jantrik/shared';

/*
 * The kiosk's taps on this computer (phase 2 item 9, P2-9.9, P2-9.17), so a gate never stops for
 * the network. Every read is written here before it is sent; the server's answer removes it.
 *
 * - Kept in localStorage under `jantrik.kiosk:<user>:<tenant>:<device>`: the normalised number,
 *   the tap's time (the browser's clock corrected by the server's) and the page's own id. Never
 *   names or photos.
 * - Sent in order, KIOSK_CHUNK at a time (docs/devices.md → Card kiosk: a request whose unknown
 *   cards would pass the limit is refused whole, so small chunks keep a refusal small).
 * - At most KIOSK_QUEUE_MAX taps: past it a new tap is not kept and counted, so the oldest (the
 *   morning's arrivals) are the ones sent. A tap older than 12 hours is dropped and counted: the
 *   server would refuse it (TOO_OLD).
 *
 * Plain TypeScript, tested in queue.test.ts.
 */

export const KIOSK_QUEUE_MAX = 500;
/** Taps a request sends from the queue. */
export const KIOSK_CHUNK = 5;
/** Waits between attempts while the server cannot be reached (ms). */
export const KIOSK_RETRY_DELAYS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000];

export interface QueuedTap {
  /** The page's own id for the tap (the answer names it). */
  id: string;
  /** The number as normalised with the institute's format. */
  cardNo: string;
  /** When the card was read (ISO), by the corrected clock. */
  at: string;
}

export interface KioskQueueState {
  v: 1;
  /** Oldest first. */
  taps: QueuedTap[];
  /** Taps given up (too old, refused, or the queue full) since the operator last cleared it. */
  dropped: number;
}

export const emptyQueue = (): KioskQueueState => ({ v: 1, taps: [], dropped: 0 });

export const queueKey = (userId: string, tenantId: string, deviceId: string): string =>
  `jantrik.kiosk:${userId}:${tenantId}:${deviceId}`;

/** A new tap at the end; past KIOSK_QUEUE_MAX it is not kept (and counted). */
export function enqueue(
  q: KioskQueueState,
  tap: QueuedTap,
): { queue: KioskQueueState; kept: boolean } {
  if (q.taps.length >= KIOSK_QUEUE_MAX) {
    return { queue: { ...q, dropped: q.dropped + 1 }, kept: false };
  }
  return { queue: { ...q, taps: [...q.taps, tap] }, kept: true };
}

/** Drops (and counts) the taps more than 12 hours older than `now` (ms, the corrected clock). */
export function pruneOld(q: KioskQueueState, now: number): KioskQueueState {
  const keep = q.taps.filter((t) => now - Date.parse(t.at) <= KIOSK_TAP_MAX_AGE_MS);
  if (keep.length === q.taps.length) return q;
  return { ...q, taps: keep, dropped: q.dropped + (q.taps.length - keep.length) };
}

/** The next taps to send, oldest first. */
export const nextChunk = (q: KioskQueueState): QueuedTap[] => q.taps.slice(0, KIOSK_CHUNK);

/** Refusals that mean a tap was never stored, though the card was right: counted as dropped. */
const LOST: ReadonlySet<string> = new Set(['TOO_OLD', 'FUTURE', 'DROPPED']);

/**
 * After the server answered a chunk: its taps leave the queue; those it refused for their time
 * (TOO_OLD past 12 hours, FUTURE ahead of its clock) or as a flood (DROPPED) are counted as
 * dropped, so the page shows the operator taps that were lost.
 */
export function settle(q: KioskQueueState, answers: readonly KioskTapAnswer[]): KioskQueueState {
  const answered = new Set(answers.map((a) => a.id));
  const lost = answers.filter(
    (a) => a.outcome === 'REFUSED' && a.reason !== undefined && LOST.has(a.reason),
  ).length;
  return {
    ...q,
    taps: q.taps.filter((t) => !answered.has(t.id)),
    dropped: q.dropped + lost,
  };
}

/** A chunk the server refused as malformed (400): dropped and counted, so it cannot block. */
export function dropTaps(q: KioskQueueState, ids: readonly string[]): KioskQueueState {
  const gone = new Set(ids);
  const taps = q.taps.filter((t) => !gone.has(t.id));
  return { ...q, taps, dropped: q.dropped + (q.taps.length - taps.length) };
}

/** The wait before the next attempt after `attempt` failed ones in a row (ms). */
export const retryDelay = (attempt: number): number =>
  KIOSK_RETRY_DELAYS[Math.min(attempt, KIOSK_RETRY_DELAYS.length - 1)]!;

/**
 * A clock that never steps (ms, about the epoch): `Date.now()` jumps when the computer's time is
 * set (time sync after a dead CMOS battery), this does not. Tap times are this plus the offset.
 */
export const monotonicNow = (): number =>
  typeof performance === 'undefined' ? Date.now() : performance.timeOrigin + performance.now();

/**
 * The server's clock against this browser's (ms to add to `monotonicNow()`; `sentAt` and
 * `receivedAt` are by that clock): its time at the middle of the request that answered it.
 */
export const clockOffset = (serverTime: string, sentAt: number, receivedAt: number): number =>
  Date.parse(serverTime) - Math.round((sentAt + receivedAt) / 2);

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // blocked storage (some private modes): the queue lives in memory only
  }
}

const isTap = (t: unknown): t is QueuedTap => {
  const x = t as QueuedTap | null;
  return (
    typeof x?.id === 'string' &&
    typeof x.cardNo === 'string' &&
    typeof x.at === 'string' &&
    !Number.isNaN(Date.parse(x.at))
  );
};

/** The stored queue; anything unreadable is an empty one. */
export function readQueue(key: string): KioskQueueState {
  const raw = storage()?.getItem(key);
  if (!raw) return emptyQueue();
  try {
    const q = JSON.parse(raw) as KioskQueueState;
    if (q?.v !== 1 || !Array.isArray(q.taps)) return emptyQueue();
    return {
      v: 1,
      taps: q.taps.filter(isTap),
      dropped: Number.isInteger(q.dropped) && q.dropped > 0 ? q.dropped : 0,
    };
  } catch {
    return emptyQueue();
  }
}

/**
 * Taps waiting in this browser for this kiosk under other accounts (each account's queue is its
 * own: only it can send them). A count only: the Start screen says to sign in as them.
 */
export function otherAccountsWaiting(userId: string, tenantId: string, deviceId: string): number {
  const s = storage();
  if (!s) return 0;
  const own = queueKey(userId, tenantId, deviceId);
  const suffix = `:${tenantId}:${deviceId}`;
  let count = 0;
  try {
    for (let i = 0; i < s.length; i++) {
      const key = s.key(i);
      if (key === null || key === own) continue;
      if (key.startsWith('jantrik.kiosk:') && key.endsWith(suffix)) {
        count += readQueue(key).taps.length;
      }
    }
  } catch {
    return count;
  }
  return count;
}

/** Writes the queue at once (a killed tab keeps every tap); an empty one is removed. */
export function writeQueue(key: string, q: KioskQueueState): void {
  const s = storage();
  if (!s) return;
  try {
    if (q.taps.length === 0 && q.dropped === 0) s.removeItem(key);
    else s.setItem(key, JSON.stringify(q));
  } catch {
    // Storage full: the queue stays in memory for this page.
  }
}
