import type { CardAssignPerson } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { assignKey, nextWithoutCard, undoGone, withCard } from './assign';

const person = (
  id: string,
  cards = 0,
  kind: 'STUDENT' | 'STAFF' = 'STUDENT',
): CardAssignPerson => ({
  person: { kind, id, name: id, nameBn: null },
  roll: null,
  roles: [],
  deviceUserId: null,
  cards: Array.from({ length: cards }, (_, i) => ({
    id: `${id}-c${i}`,
    cardNo: `35100${i}`,
    updatedAt: '2026-10-21T02:00:00.000Z',
  })),
});

describe('tap to assign: who is next', () => {
  const people = [person('a', 1), person('b'), person('c', 1), person('d'), person('e')];

  it('starts at the first person without an active card', () => {
    expect(nextWithoutCard(people, null)).toBe('STUDENT:b');
    expect(nextWithoutCard([person('a', 1)], null)).toBeNull();
    expect(nextWithoutCard([], null)).toBeNull();
  });

  it('moves to the next one without, going round once, never staying', () => {
    expect(nextWithoutCard(people, 'STUDENT:b')).toBe('STUDENT:d');
    expect(nextWithoutCard(people, 'STUDENT:d')).toBe('STUDENT:e');
    // After the last: round to the ones skipped before.
    expect(nextWithoutCard(people, 'STUDENT:e')).toBe('STUDENT:b');
    // Chosen by hand, though they have a card: on to the next without.
    expect(nextWithoutCard(people, 'STUDENT:c')).toBe('STUDENT:d');
    expect(nextWithoutCard([person('a', 1), person('b')], 'STUDENT:b')).toBeNull();
  });

  it('a student and a staff member with the same id are two people', () => {
    expect(assignKey(person('x'))).not.toBe(assignKey(person('x', 0, 'STAFF')));
  });

  it('marks a card given or taken back before the list is fetched again', () => {
    const card = { id: 'new', cardNo: '3510000101', updatedAt: '2026-10-21T02:00:00.000Z' };
    const given = withCard(people, 'STUDENT:b', card);
    expect(given[1]!.cards.map((c) => c.id)).toEqual(['new']);
    expect(nextWithoutCard(given, null)).toBe('STUDENT:d');
    const back = withCard(given, 'STUDENT:b', card, true);
    expect(back[1]!.cards).toEqual([]);
    expect(back[0]).toBe(people[0]);
  });
});

describe('an undo refused for good', () => {
  it('a card changed or ended meanwhile leaves the undo list; other errors keep it', () => {
    expect(undoGone(new ApiError(409, 'STALE', 'changed'))).toBe(true);
    expect(undoGone(new ApiError(409, 'CARD_ENDED', 'ended'))).toBe(true);
    expect(undoGone(new ApiError(409, 'CARD_TAKEN', 'taken'))).toBe(false);
    expect(undoGone(new ApiError(500, undefined, 'down'))).toBe(false);
    expect(undoGone(new NetworkError())).toBe(false);
  });
});
