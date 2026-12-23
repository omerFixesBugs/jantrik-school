import type { KioskPerson, KioskTapAnswer } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import {
  answerPanel,
  badReadPanel,
  fullPanel,
  lastDigits,
  queuedPanel,
  sendingPanel,
  slowDownPanel,
} from './panel';
import { TONES } from './tones';

const AT = '2026-10-21T01:52:00.000Z';
const RAHIM: KioskPerson = {
  kind: 'STUDENT',
  name: 'Rahim',
  nameBn: 'রহিম',
  classLevel: { nameBn: 'ষষ্ঠ', nameEn: 'Six' },
  section: 'ক',
  roll: 3,
  photo: null,
};
const tap = (rest: Partial<KioskTapAnswer>): KioskTapAnswer => ({
  id: 't1',
  outcome: 'IN',
  at: AT,
  ...rest,
});

describe('a tap on the panel', () => {
  it('IN and OUT: the person and the time, in their own colour and tone', () => {
    expect(answerPanel(tap({ person: RAHIM }), '2785713557')).toEqual({
      kind: 'IN',
      tone: 'success',
      sound: 'IN',
      person: RAHIM,
      at: AT,
    });
    expect(answerPanel(tap({ outcome: 'OUT', person: RAHIM }), '2785713557')).toMatchObject({
      kind: 'OUT',
      tone: 'info',
      sound: 'OUT',
      at: AT,
    });
  });

  it('REPEAT: the time it was recorded, one short note', () => {
    expect(answerPanel(tap({ outcome: 'REPEAT', person: RAHIM }), '2785713557')).toEqual({
      kind: 'REPEAT',
      tone: 'neutral',
      sound: 'REPEAT',
      person: RAHIM,
      at: AT,
    });
  });

  it('an unknown card: its last four digits only, the low double note', () => {
    expect(answerPanel(tap({ outcome: 'UNKNOWN_CARD' }), '2785713557')).toEqual({
      kind: 'UNKNOWN_CARD',
      tone: 'warning',
      sound: 'ERROR',
      last4: '3557',
    });
  });

  it('not active and refused: the person when known, why, the low double note', () => {
    expect(answerPanel(tap({ outcome: 'NOT_ACTIVE', person: RAHIM }), '2785713557')).toEqual({
      kind: 'NOT_ACTIVE',
      tone: 'destructive',
      sound: 'ERROR',
      person: RAHIM,
      last4: '3557',
    });
    expect(
      answerPanel(tap({ outcome: 'REFUSED', reason: 'NO_DEVICE_ID', person: RAHIM }), '123456'),
    ).toEqual({
      kind: 'REFUSED',
      tone: 'destructive',
      sound: 'ERROR',
      reason: 'NO_DEVICE_ID',
      person: RAHIM,
      last4: '3456',
    });
    expect(answerPanel(tap({ outcome: 'REFUSED', reason: 'TOO_OLD' }), '123456')).toMatchObject({
      kind: 'REFUSED',
      reason: 'TOO_OLD',
    });
  });

  it('a read that is not a card number here is refused without asking the server', () => {
    expect(badReadPanel(' 12ab ')).toEqual({
      kind: 'REFUSED',
      tone: 'destructive',
      sound: 'ERROR',
      reason: 'CARD_FORMAT',
      last4: '12ab',
    });
  });

  it('saved, will send; slow down; the queue full; sending: each its own words and tone', () => {
    expect(queuedPanel('2785713557')).toEqual({
      kind: 'QUEUED',
      tone: 'neutral',
      sound: 'QUEUED',
      last4: '3557',
    });
    expect(slowDownPanel('2785713557', 90)).toEqual({
      kind: 'SLOW_DOWN',
      tone: 'warning',
      sound: 'ERROR',
      last4: '3557',
      retryAfter: 90,
    });
    expect(fullPanel('2785713557')).toMatchObject({ kind: 'FULL', tone: 'destructive' });
    // Sending makes no sound: the answer's tone follows in a moment.
    expect(sendingPanel('2785713557')).toMatchObject({ kind: 'SENDING', sound: null });
    expect(lastDigits('351')).toBe('351');
  });
});

describe('the tones', () => {
  const pitches = (s: keyof typeof TONES) => TONES[s].map((n) => n.hz);
  it('rise for IN, fall for OUT, one note for a repeat, low double, three quick', () => {
    const [inA, inB] = pitches('IN');
    expect(inB!).toBeGreaterThan(inA!);
    const [outA, outB] = pitches('OUT');
    expect(outB!).toBeLessThan(outA!);
    expect(pitches('REPEAT')).toHaveLength(1);
    expect(pitches('ERROR')).toHaveLength(2);
    expect(Math.max(...pitches('ERROR'))).toBeLessThan(Math.min(...pitches('REPEAT')));
    expect(pitches('QUEUED')).toHaveLength(3);
    for (const notes of Object.values(TONES)) {
      for (const n of notes) expect(n.length).toBeLessThanOrEqual(0.2);
    }
  });
});
