import type { CardAssignPerson, PersonCardView } from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';

/*
 * Tap to assign's order (phase 2 item 9b-2, P2-9.17): the page starts at the first person
 * without an active card and, after each card or skip, moves to the next one without. Plain
 * TypeScript, tested in assign.test.ts.
 */

/** A person's key on the list: a student and a staff member may share an id. */
export const assignKey = (p: CardAssignPerson): string => `${p.person.kind}:${p.person.id}`;

/**
 * The next person after `after` (from the start when null) without an active card, going round
 * to the start once; never `after` itself. Null when nobody else is without one.
 */
export function nextWithoutCard(people: CardAssignPerson[], after: string | null): string | null {
  const from = after === null ? 0 : people.findIndex((p) => assignKey(p) === after) + 1;
  for (let i = 0; i < people.length; i++) {
    const p = people[(from + i) % people.length]!;
    if (p.cards.length === 0 && assignKey(p) !== after) return assignKey(p);
  }
  return null;
}

/** The list with a card given (or, `ended`, taken back), before the server's list comes back. */
export function withCard(
  people: CardAssignPerson[],
  key: string,
  card: Pick<PersonCardView, 'id' | 'cardNo' | 'updatedAt'>,
  ended = false,
): CardAssignPerson[] {
  return people.map((p) => {
    if (assignKey(p) !== key) return p;
    const cards = p.cards.filter((c) => c.id !== card.id);
    return {
      ...p,
      cards: ended
        ? cards
        : [...cards, { id: card.id, cardNo: card.cardNo, updatedAt: card.updatedAt }],
    };
  });
}

/**
 * An undo the server refused for good: the card was changed (409 STALE) or ended (409 CARD_ENDED)
 * elsewhere meanwhile. The entry leaves the undo list, or Undo would stay stuck on it.
 */
export const undoGone = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 409 && (e.code === 'STALE' || e.code === 'CARD_ENDED');
