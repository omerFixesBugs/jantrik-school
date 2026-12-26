import {
  normalizeCardNo,
  type KioskCardFormat,
  type KioskTapAnswer,
  type KioskTapsResult,
} from '@jantrik/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NetworkError, SignedOutError, TenantChangedError } from '@/lib/api/errors';
import { KioskController, LIVE_MS, RECENT_MS, SEEN_EVERY_MS } from './controller';
import { monotonicNow, queueKey, readQueue, writeQueue, type QueuedTap } from './queue';

// The page's storage and events, as the controller uses them (no browser here).
const store = new Map<string, string>();
const events = new Map<string, () => void>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    addEventListener: (name: string, fn: () => void) => events.set(name, fn),
    removeEventListener: (name: string) => events.delete(name),
  },
  document: {
    visibilityState: 'visible',
    addEventListener: (name: string, fn: () => void) => events.set(name, fn),
    removeEventListener: (name: string) => events.delete(name),
  },
});

const T0 = Date.parse('2026-10-21T02:00:00Z');
const KEY = queueKey('u1', 'ten1', 'dev1');
const TAPS = '/attendance/kiosk/dev1/taps';

type Sent = { taps: { id: string; cardNo: string; format?: KioskCardFormat; at?: string }[] };
type Handler = (body: Sent) => KioskTapsResult | Promise<KioskTapsResult>;

/**
 * A fake API: `/seen` answers the server time (or what `seenWith` says); taps go to `onTaps` (IN
 * for each by default). The server's clock is its own: T0 plus the time passed, whatever this
 * computer's clock (Date) is set to.
 */
function harness(opts: { serverAhead?: number; cardFormat?: KioskCardFormat } = {}) {
  const ahead = opts.serverAhead ?? 0;
  const sent: Sent[] = [];
  // The institute's card format as the heartbeat answers it.
  let format: KioskCardFormat = opts.cardFormat ?? 'DECIMAL';
  const serverTime = () => new Date(T0 + performance.now() + ahead).toISOString();
  let onSeen: () => unknown = () => ({ serverTime: serverTime(), cardFormat: format });
  let onTaps: Handler = (body) => ({
    taps: body.taps.map((t): KioskTapAnswer => ({ id: t.id, outcome: 'IN', at: serverTime() })),
    serverTime: serverTime(),
  });
  const api = vi.fn(async (path: string, init?: { json?: unknown }) => {
    if (path.endsWith('/seen')) return onSeen();
    expect(path).toBe(TAPS);
    const body = init!.json as Sent;
    sent.push(structuredClone(body));
    return onTaps(body);
  });
  const play = vi.fn();
  const onConfigChange = vi.fn();
  const kiosk = new KioskController({
    api: api as never,
    userId: 'u1',
    tenantId: 'ten1',
    deviceId: 'dev1',
    cardFormat: opts.cardFormat ?? 'DECIMAL',
    serverTime: serverTime(),
    sentAt: monotonicNow(),
    receivedAt: monotonicNow(),
    play,
    onConfigChange,
  });
  return {
    kiosk,
    api,
    play,
    onConfigChange,
    sent,
    answerWith: (h: Handler) => (onTaps = h),
    setFormat: (f: KioskCardFormat) => (format = f),
    seenWith: (fn: () => unknown) => (onSeen = fn),
    state: () => kiosk.getSnapshot(),
  };
}

/** Lets the fake API's promises settle. */
const settleAll = () => vi.advanceTimersByTimeAsync(0);

/** A student the fake server finds for a card. */
const holder = (cardNo: string) => ({
  kind: 'STUDENT' as const,
  name: `Holder of ${cardNo}`,
  nameBn: null,
  classLevel: null,
  section: null,
  roll: null,
  photo: null,
});

/** A server that answers each request only when the test says so (IN for every tap). */
function heldAnswers(h: ReturnType<typeof harness>) {
  const pending: (() => void)[] = [];
  h.answerWith(
    (body) =>
      new Promise((resolve) =>
        pending.push(() =>
          resolve({
            taps: body.taps.map((t): KioskTapAnswer => ({
              id: t.id,
              outcome: 'IN',
              at: new Date().toISOString(),
              person: holder(t.cardNo),
            })),
            serverTime: new Date().toISOString(),
          }),
        ),
      ),
  );
  return { answerNext: () => pending.shift()!() };
}

describe('the kiosk at work', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    store.clear();
    events.clear();
  });
  afterEach(() => vi.useRealTimers());

  it('a live tap is written first, sent at once with its time, and its answer fills the panel', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.kiosk.read('0003510000101');
    // On this computer before anything is sent (a killed tab keeps it).
    expect(readQueue(KEY).taps.map((t) => t.cardNo)).toEqual(['3510000101']);
    expect(h.state().panel?.view.kind).toBe('SENDING');
    await settleAll();
    expect(h.sent).toEqual([
      {
        taps: [
          {
            id: expect.any(String),
            cardNo: '3510000101',
            format: 'DECIMAL',
            at: new Date(T0).toISOString(),
          },
        ],
      },
    ]);
    expect(h.state().panel?.view).toMatchObject({ kind: 'IN', sound: 'IN' });
    expect(h.play).toHaveBeenCalledWith('IN');
    expect(h.state().queued).toBe(0);
    expect(store.has(KEY)).toBe(false);
    expect(h.state().recent).toHaveLength(1);
    h.kiosk.dispose();
  });

  it('a HEX institute: the stored decimal goes with format DECIMAL, so the server reads the same card', async () => {
    // A reader that types hex; the card is stored as 0xA60A0B95 in decimal.
    const STORED = '2785676181';
    const h = harness({ cardFormat: 'HEX' });
    h.kiosk.start();
    await settleAll();
    h.kiosk.read('a6:0a:0b:95');
    await settleAll();
    // Then one queued while offline, sent later with its time.
    h.answerWith(() => {
      throw new NetworkError();
    });
    h.kiosk.read('A60A0B95');
    await settleAll();
    expect(readQueue(KEY).taps.map((t) => t.cardNo)).toEqual([STORED]);
    h.answerWith((body) => ({
      taps: body.taps.map((t) => ({ id: t.id, outcome: 'REPEAT', at: t.at! })),
      serverTime: new Date().toISOString(),
    }));
    events.get('online')!();
    await settleAll();
    const posted = h.sent.flatMap((b) => b.taps);
    expect(posted).toHaveLength(3);
    // As the API normalises a tap: its own format, else the institute's (HEX here).
    for (const t of posted) expect(normalizeCardNo(t.cardNo, t.format ?? 'HEX')).toBe(STORED);
    h.kiosk.dispose();
  });

  it('a card format changed while the kiosk runs is read with from the next heartbeat', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    expect(h.onConfigChange).not.toHaveBeenCalled();
    // Still DECIMAL: a hex read is refused on the spot.
    h.kiosk.read('A60A0B95');
    expect(h.state().panel?.view).toMatchObject({ kind: 'REFUSED', reason: 'CARD_FORMAT' });
    // The institute switches to HEX; the next heartbeat says so.
    h.setFormat('HEX');
    await vi.advanceTimersByTimeAsync(SEEN_EVERY_MS);
    expect(h.onConfigChange).toHaveBeenCalledTimes(1);
    h.kiosk.read('A60A0B95');
    await settleAll();
    expect(h.sent.at(-1)!.taps[0]).toMatchObject({ cardNo: '2785676181', format: 'DECIMAL' });
    // An all-digit read is hex now too: not the decimal it used to be.
    h.kiosk.read('12345678');
    await settleAll();
    expect(h.sent.at(-1)!.taps[0]).toMatchObject({ cardNo: '305419896', format: 'DECIMAL' });
    // The same format again: no reload.
    await vi.advanceTimersByTimeAsync(SEEN_EVERY_MS);
    expect(h.onConfigChange).toHaveBeenCalledTimes(1);
    h.kiosk.dispose();
  });

  it('a busy gate: each tap keeps its own panel and tone; an earlier answer updates its row', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    const server = heldAnswers(h);
    h.kiosk.read('3510000101'); // A: sent at once
    await settleAll();
    const a = h.state().panel!.id;
    await vi.advanceTimersByTimeAsync(800);
    h.kiosk.read('3510000102'); // B, while A's request is in flight: a normal tap, not "saved"
    const b = h.state().panel!.id;
    expect(h.state().panel?.view.kind).toBe('SENDING');
    expect(h.play).not.toHaveBeenCalled();

    server.answerNext(); // A's answer: A's row, not the panel, and no tone
    await settleAll();
    expect(h.state().panel).toMatchObject({ id: b, view: { kind: 'SENDING' } });
    expect(h.state().recent.find((r) => r.id === a)?.view).toMatchObject({
      kind: 'IN',
      person: { name: 'Holder of 3510000101' },
    });
    expect(h.play).not.toHaveBeenCalled();
    // B went right after A.
    expect(h.sent.map((x) => x.taps.map((t) => t.cardNo))).toEqual([
      ['3510000101'],
      ['3510000102'],
    ]);

    server.answerNext(); // B's answer: B's panel and B's tone
    await settleAll();
    expect(h.state().panel).toMatchObject({
      id: b,
      view: { kind: 'IN', person: { name: 'Holder of 3510000102' } },
    });
    expect(h.play.mock.calls).toEqual([['IN']]);
    expect(h.state().recent.map((r) => [r.id, r.view.kind])).toEqual([
      [b, 'IN'],
      [a, 'IN'],
    ]);
    expect(h.state().queued).toBe(0);
    h.kiosk.dispose();
  });

  it("a step of this computer's clock (time sync) does not move a tap's time", async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    // A dead CMOS battery: Windows time sync steps the clock five minutes ahead.
    vi.setSystemTime(Date.now() + 300_000);
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.sent.at(-1)!.taps[0]!.at).toBe(new Date(T0).toISOString());
    // Then ten minutes back; two seconds pass.
    vi.setSystemTime(Date.now() - 600_000);
    await vi.advanceTimersByTimeAsync(2_000);
    h.kiosk.read('3510000102');
    await settleAll();
    expect(h.sent.at(-1)!.taps[0]!.at).toBe(new Date(T0 + 2_000).toISOString());
    expect(h.state().queued).toBe(0);
    h.kiosk.dispose();
  });

  it('every tap carries its read time in whole seconds; a retry carries the same `at`', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    vi.advanceTimersByTime(1_700);
    let fail = 1;
    h.answerWith((body) => {
      if (fail-- > 0) throw new NetworkError();
      return {
        taps: body.taps.map((t) => ({ id: t.id, outcome: 'IN', at: t.at! })),
        serverTime: new Date().toISOString(),
      };
    });
    h.kiosk.read('3510000101');
    await settleAll();
    // A live tap: its read time too, so a retry is the same punch (the server answers REPEAT).
    expect(h.sent[0]!.taps[0]!.at).toBe(new Date(T0 + 1_000).toISOString());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.taps[0]!.at).toBe(new Date(T0 + 1_000).toISOString());
    expect(h.state().queued).toBe(0);
    h.kiosk.dispose();
  });

  it('a read that is no card number here is refused on the spot, never sent', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.kiosk.read('12');
    await settleAll();
    expect(h.state().panel?.view).toMatchObject({ kind: 'REFUSED', reason: 'CARD_FORMAT' });
    expect(h.sent).toEqual([]);
    expect(store.has(KEY)).toBe(false);
    h.kiosk.dispose();
  });

  it('offline: saved, will send (its own tone); sent with its time once the network is back', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.answerWith(() => {
      throw new NetworkError();
    });
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.state().panel?.view).toMatchObject({ kind: 'QUEUED', last4: '0101' });
    expect(h.play).toHaveBeenLastCalledWith('QUEUED');
    expect(h.state().online).toBe(false);
    // The next tap while offline: queued at once, not sent ahead of the first.
    vi.advanceTimersByTime(1_200);
    h.kiosk.read('3510000102');
    expect(h.state().panel?.view.kind).toBe('QUEUED');
    expect(h.state().queued).toBe(2);
    const stored = readQueue(KEY).taps;
    // Each read time in whole seconds.
    expect(stored.map((t) => t.at)).toEqual([
      new Date(T0).toISOString(),
      new Date(T0 + 1_000).toISOString(),
    ]);

    // Back online: both in order, each with its own time.
    h.answerWith((body) => ({
      taps: body.taps.map((t) => ({ id: t.id, outcome: 'IN', at: t.at! })),
      serverTime: new Date().toISOString(),
    }));
    events.get('online')!();
    await settleAll();
    expect(h.sent.at(-1)).toEqual({ taps: stored.map((t) => ({ ...t, format: 'DECIMAL' })) });
    expect(h.state().queued).toBe(0);
    expect(h.state().online).toBe(true);
    // A queued tap's answer comes long after: it does not take over the panel.
    expect(h.state().panel?.view.kind).toBe('QUEUED');
    h.kiosk.dispose();
  });

  it('retries with backoff while the server cannot be reached', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    let fail = 3;
    h.answerWith((body) => {
      if (fail-- > 0) throw new ApiError(503, undefined, 'down');
      return {
        taps: body.taps.map((t) => ({ id: t.id, outcome: 'IN', at: t.at! })),
        serverTime: new Date().toISOString(),
      };
    });
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(h.sent).toHaveLength(4);
    expect(h.state().queued).toBe(0);
    // Every attempt carries the tap's own time.
    expect(h.sent.map((b) => b.taps[0]!.at)).toEqual(Array(4).fill(new Date(T0).toISOString()));
    h.kiosk.dispose();
  });

  it('a request with no answer in 15 s is given up as offline; the tap stays and goes again', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    // A hung connection: the POST never answers.
    h.answerWith(() => new Promise<KioskTapsResult>(() => undefined));
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.sent).toHaveLength(1);
    const init = h.api.mock.calls.at(-1)![1] as { signal?: AbortSignal };
    expect(init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(h.state().online).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    // Given up: the request is aborted, the page says offline, the tap waits.
    expect(init.signal?.aborted).toBe(true);
    expect(h.state().online).toBe(false);
    expect(h.state().queued).toBe(1);
    // The panel no longer says "sending" (the tap is past LIVE_MS: back to "tap your card").
    expect(h.state().panel).toBeNull();
    // The server answers again: the retry (2 s later) sends the same tap, the same time.
    h.answerWith((body) => ({
      taps: body.taps.map((t) => ({ id: t.id, outcome: 'IN', at: t.at! })),
      serverTime: new Date().toISOString(),
    }));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]).toEqual(h.sent[0]);
    expect(h.state().queued).toBe(0);
    expect(h.state().online).toBe(true);
    h.kiosk.dispose();
  });

  it('a heartbeat with no answer in 15 s counts as offline', async () => {
    const h = harness();
    h.api.mockImplementation(() => new Promise(() => undefined));
    h.kiosk.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.state().online).toBe(false);
    const init = h.api.mock.calls[0]![1] as { signal?: AbortSignal };
    expect(h.api.mock.calls[0]![0]).toBe('/attendance/kiosk/dev1/seen');
    expect(init.signal?.aborted).toBe(true);
    h.kiosk.dispose();
  });

  it('sends a backlog in chunks of five, in order', async () => {
    const taps: QueuedTap[] = Array.from({ length: 12 }, (_, i) => ({
      id: `q${i + 1}`,
      cardNo: String(3510000101 + i),
      at: new Date(T0 - 3_600_000 + i * 1000).toISOString(),
    }));
    writeQueue(KEY, { v: 1, taps, dropped: 0 });
    const h = harness();
    expect(h.state().queued).toBe(12);
    h.kiosk.start();
    await settleAll();
    expect(h.sent.map((b) => b.taps.map((t) => t.id))).toEqual([
      ['q1', 'q2', 'q3', 'q4', 'q5'],
      ['q6', 'q7', 'q8', 'q9', 'q10'],
      ['q11', 'q12'],
    ]);
    expect(h.sent.flatMap((b) => b.taps)).toEqual(taps.map((t) => ({ ...t, format: 'DECIMAL' })));
    expect(h.state().queued).toBe(0);
    h.kiosk.dispose();
  });

  it('a 429 keeps the chunk queued and tries again after the pause; a live tap says slow down', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    let refuse = true;
    h.answerWith((body) => {
      if (refuse) {
        throw new ApiError(429, 'KIOSK_SLOW_DOWN', 'slow down', 120, {
          code: 'KIOSK_SLOW_DOWN',
          retryAfter: 120,
        });
      }
      return {
        taps: body.taps.map((t) => ({ id: t.id, outcome: 'UNKNOWN_CARD', at: t.at! })),
        serverTime: new Date().toISOString(),
      };
    });
    h.kiosk.read('9990000001');
    await settleAll();
    expect(h.state().panel?.view).toMatchObject({ kind: 'SLOW_DOWN', retryAfter: 120 });
    expect(h.state().queued).toBe(1);
    expect(h.state().pausedUntil).toBe(T0 + 120_000);
    // While paused, a tap waits too and says so; going online does not cut the pause short.
    h.kiosk.read('9990000002');
    expect(h.state().panel?.view.kind).toBe('SLOW_DOWN');
    events.get('online')!();
    await settleAll();
    expect(h.sent).toHaveLength(1);
    refuse = false;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.taps.map((t) => t.cardNo)).toEqual(['9990000001', '9990000002']);
    expect(h.state().queued).toBe(0);
    expect(h.state().pausedUntil).toBeNull();
    h.kiosk.dispose();
  });

  it("a tap's time is the browser's clock corrected by the server's", async () => {
    // The server is 90 s ahead of this browser.
    const h = harness({ serverAhead: 90_000 });
    h.answerWith(() => {
      throw new NetworkError();
    });
    h.kiosk.start();
    await settleAll();
    h.kiosk.read('3510000101');
    await settleAll();
    expect(readQueue(KEY).taps[0]!.at).toBe(new Date(T0 + 90_000).toISOString());
    expect(h.kiosk.clockNow()).toBe(T0 + 90_000);
    h.kiosk.dispose();
  });

  it('drops and counts queued taps older than 12 hours, and a tap past 500 queued', async () => {
    const old: QueuedTap = {
      id: 'old',
      cardNo: '3510000101',
      at: new Date(T0 - 13 * 3_600_000).toISOString(),
    };
    writeQueue(KEY, { v: 1, taps: [old], dropped: 0 });
    const h = harness();
    h.kiosk.start();
    await settleAll();
    expect(h.sent).toEqual([]);
    expect(h.state().dropped).toBe(1);
    h.kiosk.clearDropped();
    expect(h.state().dropped).toBe(0);
    h.kiosk.dispose();

    const full: QueuedTap[] = Array.from({ length: 500 }, (_, i) => ({
      id: `f${i}`,
      cardNo: '3510000101',
      at: new Date(T0).toISOString(),
    }));
    writeQueue(KEY, { v: 1, taps: full, dropped: 0 });
    const g = harness();
    g.answerWith(() => {
      throw new NetworkError();
    });
    g.kiosk.start();
    await settleAll();
    g.kiosk.read('3510000102');
    expect(g.state().panel?.view.kind).toBe('FULL');
    expect(g.state().queued).toBe(500);
    expect(g.state().dropped).toBe(1);
    g.kiosk.dispose();
  });

  it('the last taps stay listed for 10 seconds; a late answer does not take the panel', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.kiosk.read('3510000101');
    await settleAll();
    vi.advanceTimersByTime(3_000);
    h.kiosk.read('3510000102');
    await settleAll();
    expect(h.state().recent.map((r) => r.view.kind)).toEqual(['IN', 'IN']);
    await vi.advanceTimersByTimeAsync(RECENT_MS - 3_000 + 1_000);
    expect(h.state().recent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.state().recent).toHaveLength(0);
    expect(h.state().panel).toBeNull();

    // An answer slower than LIVE_MS: the panel goes back to waiting instead.
    let release!: () => void;
    h.answerWith(
      (body) =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              taps: body.taps.map((t) => ({ id: t.id, outcome: 'IN', at: T0.toString() })),
              serverTime: new Date().toISOString(),
            });
        }),
    );
    h.kiosk.read('3510000103');
    await settleAll();
    expect(h.state().panel?.view.kind).toBe('SENDING');
    await vi.advanceTimersByTimeAsync(LIVE_MS + 1);
    release();
    await settleAll();
    expect(h.state().panel).toBeNull();
    h.kiosk.dispose();
  });

  it('a kiosk switched off (404) stops taking taps; they stay queued', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.answerWith(() => {
      throw new ApiError(404, 'NOT_FOUND', 'Kiosk not found');
    });
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.state().stopped).toBe('NOT_FOUND');
    expect(h.state().queued).toBe(1);
    h.kiosk.read('3510000102');
    expect(h.state().queued).toBe(1);
    h.kiosk.dispose();
  });

  it('stopped by the heartbeat while a live tap waits behind a request: it waits, not "sending"', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    const server = heldAnswers(h);
    // Five seconds before the next heartbeat.
    await vi.advanceTimersByTimeAsync(SEEN_EVERY_MS - 5_000);
    h.kiosk.read('3510000101'); // A: in flight, its answer held
    await settleAll();
    h.kiosk.read('3510000102'); // B: live, going right after A
    expect(h.state().panel?.view.kind).toBe('SENDING');
    h.seenWith(() => {
      throw new ApiError(404, 'NOT_FOUND', 'Kiosk not found');
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.state().stopped).toBe('NOT_FOUND');
    server.answerNext(); // A's answer comes; B is not sent (the kiosk stopped)
    await settleAll();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.sent).toHaveLength(1);
    expect(h.state().queued).toBe(1);
    expect(h.state().panel?.view.kind).not.toBe('SENDING');
    h.kiosk.dispose();
  });

  it('signed out or another institute: the page says it stopped, never "sending" for ever', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    h.answerWith(() => {
      throw new TenantChangedError();
    });
    h.kiosk.read('3510000101');
    await settleAll();
    expect(h.state().stopped).toBe('HALTED');
    expect(h.state().queued).toBe(1);
    expect(h.state().panel?.view.kind).not.toBe('SENDING');
    // A card read now is not taken (the alert says why); nothing more is sent.
    h.kiosk.read('3510000102');
    await vi.advanceTimersByTimeAsync(LIVE_MS + 60_000);
    expect(h.state().panel?.view.kind).not.toBe('SENDING');
    expect(h.state().queued).toBe(1);
    expect(h.sent).toHaveLength(1);
    h.kiosk.dispose();
  });

  it('a controller left behind (the page closed, another opened) never writes the stored queue', async () => {
    const h = harness();
    h.kiosk.start();
    await settleAll();
    const held = heldAnswers(h);
    h.kiosk.read('3510000101');
    await settleAll();
    h.kiosk.dispose();
    // The kiosk opened again meanwhile, with a tap of its own waiting.
    const waiting: QueuedTap = { id: 'new', cardNo: '3510000102', at: new Date(T0).toISOString() };
    writeQueue(KEY, { v: 1, taps: [waiting], dropped: 0 });
    // The old request's answer comes back late: the stored queue stays the new page's.
    held.answerNext();
    await settleAll();
    expect(readQueue(KEY).taps).toEqual([waiting]);
  });

  it('a kiosk login (9c): taps and heartbeat go to /kiosk; its queue is the login’s; 401 stops it', async () => {
    const paths: string[] = [];
    let signedOut = false;
    const serverTime = () => new Date(T0 + performance.now()).toISOString();
    const api = vi.fn(async (path: string, init?: { json?: unknown }) => {
      paths.push(path);
      if (signedOut) throw new SignedOutError();
      if (path.endsWith('/seen')) return { serverTime: serverTime(), cardFormat: 'DECIMAL' };
      const body = init!.json as Sent;
      return {
        taps: body.taps.map((t): KioskTapAnswer => ({ id: t.id, outcome: 'IN', at: serverTime() })),
        serverTime: serverTime(),
      };
    });
    const kiosk = new KioskController({
      api: api as never,
      userId: 'login-c1',
      tenantId: 'ten1',
      deviceId: 'dev1',
      base: '/kiosk',
      cardFormat: 'DECIMAL',
      serverTime: serverTime(),
      sentAt: monotonicNow(),
      receivedAt: monotonicNow(),
      play: vi.fn(),
    });
    kiosk.start();
    await settleAll();
    kiosk.read('3510000101');
    await settleAll();
    expect(paths).toEqual(['/kiosk/seen', '/kiosk/taps']);
    expect(kiosk.getSnapshot().panel?.view.kind).toBe('IN');
    // Revoked: the next tap stays queued under the login's own key, and the kiosk stops.
    signedOut = true;
    kiosk.read('3510000102');
    await settleAll();
    expect(kiosk.getSnapshot().stopped).toBe('HALTED');
    expect(readQueue(queueKey('login-c1', 'ten1', 'dev1')).taps.map((t) => t.cardNo)).toEqual([
      '3510000102',
    ]);
    expect(readQueue(KEY).taps).toEqual([]);
    kiosk.dispose();
  });
});
