import type { KioskPerson, KioskRefusal, KioskTapAnswer } from '@jantrik/shared';

/*
 * What the kiosk's large panel shows for a tap (phase 2 item 9, P2-9.6, P2-9.11): colour, icon,
 * words and a tone together, never colour alone. Plain TypeScript, tested in panel.test.ts.
 */

/** The tones (tones.ts): rising, falling, one note, a low double note, three quick notes. */
export type KioskSound = 'IN' | 'OUT' | 'REPEAT' | 'ERROR' | 'QUEUED';

export type KioskPanelTone = 'success' | 'info' | 'neutral' | 'warning' | 'destructive';

/** The words under `devices.kiosk.outcome`, one per kind of panel. */
export type KioskPanelKind =
  | 'IN'
  | 'OUT'
  | 'REPEAT'
  | 'UNKNOWN_CARD'
  | 'NOT_ACTIVE'
  | 'REFUSED'
  /** Sent, the answer not in yet (a moment on a slow network). */
  | 'SENDING'
  /** Not answered yet: saved on this computer, will be sent. */
  | 'QUEUED'
  /** 429 KIOSK_SLOW_DOWN: too many unknown cards lately; the tap stays queued. */
  | 'SLOW_DOWN'
  /** The queue holds KIOSK_QUEUE_MAX taps: this one was not kept. */
  | 'FULL';

export interface KioskPanelView {
  kind: KioskPanelKind;
  tone: KioskPanelTone;
  /** Null: no tone (the answer's own comes next). */
  sound: KioskSound | null;
  /** REFUSED: why. */
  reason?: KioskRefusal;
  /** IN, OUT: the tap's time; REPEAT: the punch it repeats (ISO). */
  at?: string;
  /** The card's last four digits, for a panel that names no person. */
  last4?: string;
  person?: KioskPerson;
  /** SLOW_DOWN: seconds to wait. */
  retryAfter?: number;
}

const TONE: Record<KioskPanelKind, KioskPanelTone> = {
  IN: 'success',
  OUT: 'info',
  REPEAT: 'neutral',
  UNKNOWN_CARD: 'warning',
  NOT_ACTIVE: 'destructive',
  REFUSED: 'destructive',
  SENDING: 'neutral',
  QUEUED: 'neutral',
  SLOW_DOWN: 'warning',
  FULL: 'destructive',
};

const SOUND: Record<KioskPanelKind, KioskSound | null> = {
  IN: 'IN',
  OUT: 'OUT',
  REPEAT: 'REPEAT',
  UNKNOWN_CARD: 'ERROR',
  NOT_ACTIVE: 'ERROR',
  REFUSED: 'ERROR',
  SENDING: null,
  QUEUED: 'QUEUED',
  SLOW_DOWN: 'ERROR',
  FULL: 'ERROR',
};

/** "…3557": the end of a card number, enough to tell cards apart without showing the whole. */
export const lastDigits = (cardNo: string): string => cardNo.slice(-4);

const view = (kind: KioskPanelKind, rest: Partial<KioskPanelView> = {}): KioskPanelView => ({
  kind,
  tone: TONE[kind],
  sound: SOUND[kind],
  ...rest,
});

/** The panel for the server's answer to a tap of `cardNo`. */
export function answerPanel(answer: KioskTapAnswer, cardNo: string): KioskPanelView {
  const person = answer.person ? { person: answer.person } : {};
  switch (answer.outcome) {
    case 'IN':
    case 'OUT':
    case 'REPEAT':
      return view(answer.outcome, { ...person, at: answer.at });
    case 'UNKNOWN_CARD':
      return view('UNKNOWN_CARD', { last4: lastDigits(cardNo) });
    case 'NOT_ACTIVE':
      return view('NOT_ACTIVE', { ...person, last4: lastDigits(cardNo) });
    case 'REFUSED':
      return view('REFUSED', {
        ...person,
        last4: lastDigits(cardNo),
        ...(answer.reason ? { reason: answer.reason } : {}),
      });
  }
}

/** A tap sent at once, its answer not in yet. */
export const sendingPanel = (cardNo: string): KioskPanelView =>
  view('SENDING', { last4: lastDigits(cardNo) });

/** A tap kept on this computer to send later. */
export const queuedPanel = (cardNo: string): KioskPanelView =>
  view('QUEUED', { last4: lastDigits(cardNo) });

/** A tap the kiosk must wait to send (429): it stays queued. */
export const slowDownPanel = (cardNo: string, retryAfter: number): KioskPanelView =>
  view('SLOW_DOWN', { last4: lastDigits(cardNo), retryAfter });

/** A tap not kept: the queue is full. */
export const fullPanel = (cardNo: string): KioskPanelView =>
  view('FULL', { last4: lastDigits(cardNo) });

/** A read that is not a card number in the institute's format: refused here, never sent. */
export const badReadPanel = (raw: string): KioskPanelView =>
  view('REFUSED', { reason: 'CARD_FORMAT', last4: lastDigits(raw.trim()) });
