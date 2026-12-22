import { KIOSK_TAP_MAX_AGE_MS, type KioskTapAnswer } from '@jantrik/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  KIOSK_CHUNK,
  KIOSK_QUEUE_MAX,
  clockOffset,
  dropTaps,
  emptyQueue,
  enqueue,
  nextChunk,
  otherAccountsWaiting,
  pruneOld,
  queueKey,
  readQueue,
  retryDelay,
  settle,
  writeQueue,
  type KioskQueueState,
  type QueuedTap,
} from './queue';

const store = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    },
  },
});

const T0 = Date.parse('2026-10-21T02:00:00Z');
const tap = (n: number, at = T0 + n * 1000): QueuedTap => ({
  id: `t${n}`,
  cardNo: String(3510000100 + n),
  at: new Date(at).toISOString(),
});
const queueOf = (n: number): KioskQueueState => {
  let q = emptyQueue();
  for (let i = 1; i <= n; i++) q = enqueue(q, tap(i)).queue;
  return q;
};
const answer = (id: string, rest: Partial<KioskTapAnswer> = {}): KioskTapAnswer => ({
  id,
  outcome: 'IN',
  at: new Date(T0).toISOString(),
  ...rest,
});

describe('the kiosk queue', () => {
  beforeEach(() => store.clear());

  it('sends in order, at most five taps a chunk', () => {
    let q = queueOf(12);
    const sent: string[][] = [];
    while (q.taps.length > 0) {
      const chunk = nextChunk(q);
      expect(chunk.length).toBeLessThanOrEqual(KIOSK_CHUNK);
      sent.push(chunk.map((t) => t.id));
      q = settle(
        q,
        chunk.map((t) => answer(t.id)),
      );
    }
    expect(sent).toEqual([
      ['t1', 't2', 't3', 't4', 't5'],
      ['t6', 't7', 't8', 't9', 't10'],
      ['t11', 't12'],
    ]);
    expect(KIOSK_CHUNK).toBe(5);
  });

  it('a chunk that got no answer (a 429, the network) stays at the front', () => {
    const q = queueOf(7);
    // Nothing settled: the same chunk again.
    expect(nextChunk(q).map((t) => t.id)).toEqual(nextChunk(q).map((t) => t.id));
    // A tap read meanwhile goes to the end, after the waiting ones.
    const more = enqueue(q, tap(8)).queue;
    expect(nextChunk(more).map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(more.taps.at(-1)!.id).toBe('t8');
  });

  it('counts the taps the server dropped (too old, in the future, a flood); the others simply leave', () => {
    const q = settle(queueOf(5), [
      answer('t1', { outcome: 'REFUSED', reason: 'TOO_OLD' }),
      answer('t2', { outcome: 'REPEAT' }),
      answer('t3', { outcome: 'REFUSED', reason: 'CARD_FORMAT' }),
      answer('t4', { outcome: 'REFUSED', reason: 'FUTURE' }),
      answer('t5', { outcome: 'REFUSED', reason: 'DROPPED' }),
    ]);
    expect(q).toEqual({ v: 1, taps: [], dropped: 3 });
  });

  it('drops and counts taps older than 12 hours by the corrected clock', () => {
    let q = emptyQueue();
    q = enqueue(q, tap(1, T0)).queue;
    q = enqueue(q, tap(2, T0 + 60_000)).queue;
    // Exactly 12 hours: kept; a millisecond later: dropped.
    expect(pruneOld(q, T0 + KIOSK_TAP_MAX_AGE_MS)).toBe(q);
    const pruned = pruneOld(q, T0 + KIOSK_TAP_MAX_AGE_MS + 1);
    expect(pruned.taps.map((t) => t.id)).toEqual(['t2']);
    expect(pruned.dropped).toBe(1);
    expect(pruneOld(pruned, T0 + 2 * KIOSK_TAP_MAX_AGE_MS).dropped).toBe(2);
  });

  it('keeps at most 500 taps: a new one past that is not kept, and counted', () => {
    const full = queueOf(KIOSK_QUEUE_MAX);
    expect(full.taps).toHaveLength(500);
    const r = enqueue(full, tap(501));
    expect(r.kept).toBe(false);
    expect(r.queue.taps).toHaveLength(500);
    expect(r.queue.taps.at(-1)!.id).toBe('t500');
    expect(r.queue.dropped).toBe(1);
  });

  it('drops a chunk the server refused as malformed (400), and counts it', () => {
    const q = dropTaps(queueOf(6), ['t1', 't2', 't3', 't4', 't5']);
    expect(q.taps.map((t) => t.id)).toEqual(['t6']);
    expect(q.dropped).toBe(5);
  });

  it('backs off 2 s, 4 s, 8 s, 15 s, 30 s, then every 60 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(retryDelay)).toEqual([
      2_000, 4_000, 8_000, 15_000, 30_000, 60_000, 60_000, 60_000,
    ]);
  });

  it("corrects the clock by the server's time at the middle of the request", () => {
    const sent = T0;
    const back = T0 + 400;
    // The server said 10:00:05.200 when this browser thought 10:00:00.200: 5 s ahead.
    expect(clockOffset(new Date(T0 + 5_200).toISOString(), sent, back)).toBe(5_000);
    expect(clockOffset(new Date(T0 - 1_800).toISOString(), sent, back)).toBe(-2_000);
  });

  it('is kept per person, institute and kiosk: the number, the time and the id only', () => {
    const key = queueKey('u1', 'ten1', 'dev1');
    expect(key).toBe('jantrik.kiosk:u1:ten1:dev1');
    writeQueue(key, queueOf(2));
    expect(JSON.parse(store.get(key)!)).toEqual({
      v: 1,
      taps: [tap(1), tap(2)],
      dropped: 0,
    });
    expect(Object.keys(JSON.parse(store.get(key)!).taps[0])).toEqual(['id', 'cardNo', 'at']);
    expect(readQueue(key)).toEqual(queueOf(2));
    // Someone else's queue on this computer is another key.
    expect(readQueue(queueKey('u2', 'ten1', 'dev1'))).toEqual(emptyQueue());
    // Empty again: the key goes.
    writeQueue(key, emptyQueue());
    expect(store.has(key)).toBe(false);
  });

  it('reads anything unreadable as an empty queue, and skips bad entries', () => {
    const key = queueKey('u1', 'ten1', 'dev1');
    store.set(key, 'not json');
    expect(readQueue(key)).toEqual(emptyQueue());
    store.set(key, JSON.stringify({ v: 2, taps: [] }));
    expect(readQueue(key)).toEqual(emptyQueue());
    store.set(
      key,
      JSON.stringify({
        v: 1,
        taps: [tap(1), { id: 'x' }, { ...tap(2), at: 'never' }],
        dropped: -3,
      }),
    );
    expect(readQueue(key)).toEqual({ v: 1, taps: [tap(1)], dropped: 0 });
  });
});

describe("another account's taps in this browser", () => {
  beforeEach(() => store.clear());

  it("counts the taps other accounts left for this kiosk, not this account's or other kiosks'", () => {
    writeQueue(queueKey('u1', 'ten1', 'dev1'), queueOf(2));
    writeQueue(queueKey('u2', 'ten1', 'dev1'), queueOf(3));
    writeQueue(queueKey('u3', 'ten1', 'dev1'), queueOf(1));
    writeQueue(queueKey('u2', 'ten1', 'dev2'), queueOf(4));
    writeQueue(queueKey('u2', 'ten2', 'dev1'), queueOf(5));
    store.set('jantrik.other', 'x');
    expect(otherAccountsWaiting('u1', 'ten1', 'dev1')).toBe(4);
    expect(otherAccountsWaiting('u2', 'ten1', 'dev1')).toBe(3);
    expect(otherAccountsWaiting('u1', 'ten1', 'dev3')).toBe(0);
  });
});
