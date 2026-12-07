import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from './api/errors';
import {
  barPercent,
  bazarAttemptAfter,
  bazarEntryBody,
  bazarFieldsLocked,
  bazarFormProblem,
  bazarPersonName,
  canAddPhoto,
  dayNeighbours,
  defaultBuyer,
  monthNeighbours,
  orderBuyers,
  sendPendingPhotos,
  type BazarFormState,
  type PendingPhoto,
} from './bazar';

// Build program item 8: the bazar ledger's screen rules (docs/plans/bazar-ledger.md).

describe('dayNeighbours', () => {
  const window = { from: '2026-11-01', to: '2026-12-07' };

  it('the day before inside the window, the day after up to today', () => {
    expect(dayNeighbours({ date: '2026-12-03', today: '2026-12-07', window })).toEqual({
      prev: '2026-12-02',
      next: '2026-12-04',
    });
  });

  it('none before the window’s first day, none after today', () => {
    expect(dayNeighbours({ date: '2026-11-01', today: '2026-12-07', window })).toEqual({
      prev: null,
      next: '2026-11-02',
    });
    expect(dayNeighbours({ date: '2026-12-07', today: '2026-12-07', window })).toEqual({
      prev: '2026-12-06',
      next: null,
    });
  });
});

describe('monthNeighbours', () => {
  it('any month before; after only up to this month', () => {
    expect(monthNeighbours('2026-11', '2026-12-07')).toEqual({ prev: '2026-10', next: '2026-12' });
    expect(monthNeighbours('2026-12', '2026-12-07')).toEqual({ prev: '2026-11', next: null });
    expect(monthNeighbours('2027-01', '2027-01-01')).toEqual({ prev: '2026-12', next: null });
  });
});

describe('barPercent', () => {
  it('a bar is its share of the largest, never a sliver under 2%', () => {
    expect(barPercent(450_325, 450_325)).toBe(100);
    expect(barPercent(120_050, 450_325)).toBe(27);
    expect(barPercent(1, 450_325)).toBe(2);
    expect(barPercent(0, 450_325)).toBe(0);
    expect(barPercent(5, 0)).toBe(0);
  });
});

describe('the entry form', () => {
  const ok: BazarFormState = {
    amountPaisa: 450_000,
    items: 'চাল ২৫ কেজি',
    buyer: { kind: 'name', name: 'রহিম' },
    method: 'CASH',
    reference: '',
  };

  it('needs an amount, what was bought and who bought it', () => {
    expect(bazarFormProblem(ok)).toBeNull();
    expect(bazarFormProblem({ ...ok, amountPaisa: null })).toBe('amount');
    expect(bazarFormProblem({ ...ok, amountPaisa: 0 })).toBe('amount');
    expect(bazarFormProblem({ ...ok, items: '   ' })).toBe('items');
    expect(bazarFormProblem({ ...ok, items: 'x'.repeat(501) })).toBe('items');
    // Characters as the API and the database count them (code points).
    expect(bazarFormProblem({ ...ok, items: '😀'.repeat(500) })).toBeNull();
    expect(bazarFormProblem({ ...ok, items: '😀'.repeat(501) })).toBe('items');
    expect(bazarFormProblem({ ...ok, buyer: { kind: 'name', name: ' ' } })).toBe('buyer');
    expect(bazarFormProblem({ ...ok, buyer: { kind: 'staff', userId: '' } })).toBe('buyer');
    expect(bazarFormProblem({ ...ok, buyer: { kind: 'staff', userId: 'u1' } })).toBeNull();
  });

  it('cash has no reference; bKash may have one', () => {
    expect(bazarFormProblem({ ...ok, reference: 'TRX-1' })).toBe('reference');
    expect(bazarFormProblem({ ...ok, method: 'BKASH', reference: 'TRX-1' })).toBeNull();
  });

  it('the body names one buyer and sends no reference for cash', () => {
    const extra = { spentOn: '2026-12-07', category: 'BAZAR', shopName: '', note: '' };
    expect(bazarEntryBody({ ...ok, ...extra, reference: 'stale' }, 'r1')).toMatchObject({
      clientRequestId: 'r1',
      reference: null,
      buyerUserId: null,
      buyerName: 'রহিম',
    });
    expect(
      bazarEntryBody(
        {
          ...ok,
          ...extra,
          method: 'NAGAD',
          reference: ' NG-7 ',
          buyer: { kind: 'staff', userId: 'u1' },
        },
        'r2',
      ),
    ).toMatchObject({ reference: 'NG-7', buyerUserId: 'u1', buyerName: null });
  });
});

describe('the save attempt (BZ-15)', () => {
  it('keeps the request id only when no answer came, and the fields stay locked meanwhile', () => {
    // A lost connection: the entry may be saved, so the same id goes again with the same fields.
    expect(bazarAttemptAfter(new NetworkError(), 'r1')).toBe('r1');
    // Any answer ends the attempt: the next save is a new request.
    for (const answer of [
      new ApiError(422, 'IDEMPOTENCY_MISMATCH', 'x'),
      new ApiError(422, 'FUTURE_DATE', 'x'),
      new ApiError(500, undefined, 'x'),
      new Error('x'),
    ]) {
      expect(bazarAttemptAfter(answer, 'r1')).toBeNull();
    }
    expect(bazarFieldsLocked({ saving: false, saved: false, pendingId: 'r1' })).toBe(true);
    expect(bazarFieldsLocked({ saving: true, saved: false, pendingId: null })).toBe(true);
    expect(bazarFieldsLocked({ saving: false, saved: true, pendingId: null })).toBe(true);
    expect(bazarFieldsLocked({ saving: false, saved: false, pendingId: null })).toBe(false);
  });
});

describe('the buyer (BZ-8)', () => {
  const list = [
    { userId: 'a', name: 'Abdul', nameBn: null },
    { userId: 'me', name: 'Me', nameBn: null },
    { userId: 'z', name: 'Zakir', nameBn: null },
  ];

  it('the person entering first, when they are staff here; the rest in the list’s order', () => {
    expect(orderBuyers(list, 'me').map((b) => b.userId)).toEqual(['me', 'a', 'z']);
    expect(orderBuyers(list, 'guest').map((b) => b.userId)).toEqual(['a', 'me', 'z']);
    expect(orderBuyers(list, undefined).map((b) => b.userId)).toEqual(['a', 'me', 'z']);
  });

  it('is by default the person entering when they are staff here, else none (a typed name)', () => {
    expect(defaultBuyer(list, 'me')).toBe('me');
    expect(defaultBuyer(list, 'guest')).toBeNull();
    expect(defaultBuyer(list, undefined)).toBeNull();
  });
});

describe('memo photos', () => {
  it('one more while the entry is live, changeable and has fewer than four', () => {
    const photo = { id: 'p', fileId: 'f', position: 1, width: 1, height: 1, sizeBytes: 1 };
    expect(canAddPhoto({ status: 'ACTIVE', canChange: true, photos: [] })).toBe(true);
    expect(canAddPhoto({ status: 'ACTIVE', canChange: true, photos: Array(4).fill(photo) })).toBe(
      false,
    );
    expect(canAddPhoto({ status: 'ACTIVE', canChange: false, photos: [] })).toBe(false);
    expect(canAddPhoto({ status: 'VOID', canChange: true, photos: [] })).toBe(false);
  });

  it('sends the unsent ones in order; a failure stays failed and the rest still go', async () => {
    const file = {} as File;
    const photos: PendingPhoto[] = [
      { key: 'a', file, requestId: 'ra', state: 'done' },
      { key: 'b', file, requestId: 'rb', state: 'failed' },
      { key: 'c', file, requestId: 'rc', state: 'waiting' },
      { key: 'd', file, requestId: 'rd', state: 'waiting' },
    ];
    const sent: string[] = [];
    const states: string[] = [];
    const ok = await sendPendingPhotos(
      photos,
      async (p) => {
        sent.push(p.requestId);
        if (p.key === 'c') throw new Error('offline');
      },
      (key, state) => states.push(`${key}:${state}`),
    );
    expect(ok).toBe(false);
    expect(sent).toEqual(['rb', 'rc', 'rd']);
    expect(states).toEqual(['b:sending', 'b:done', 'c:sending', 'c:failed', 'd:sending', 'd:done']);
    expect(
      await sendPendingPhotos(
        [],
        async () => {},
        () => {},
      ),
    ).toBe(true);
  });
});

describe('bazarPersonName', () => {
  it('the Bangla name in Bangla when set, else the other', () => {
    expect(bazarPersonName({ name: 'Kashem', nameBn: 'কাশেম' }, 'bn')).toBe('কাশেম');
    expect(bazarPersonName({ name: 'Kashem', nameBn: 'কাশেম' }, 'en')).toBe('Kashem');
    expect(bazarPersonName({ name: 'Kashem', nameBn: null }, 'bn')).toBe('Kashem');
    expect(bazarPersonName({ name: '', nameBn: 'কাশেম' }, 'en')).toBe('কাশেম');
  });
});
