import type { KioskSound } from './panel';

/*
 * The kiosk's tones (phase 2 item 9, P2-9.6), made in code with Web Audio: no sound files. Rising
 * for IN, falling for OUT, one short note for a repeat, a low double note for unknown or refused,
 * three quick notes for "saved, will send". Browsers allow sound only after a gesture: the page's
 * Start button makes the AudioContext.
 */

/** A note: its pitch (Hz), when it starts after the first (s) and how long it lasts (s). */
export interface Note {
  hz: number;
  start: number;
  length: number;
}

export const TONES: Record<KioskSound, Note[]> = {
  IN: [
    { hz: 660, start: 0, length: 0.12 },
    { hz: 990, start: 0.13, length: 0.18 },
  ],
  OUT: [
    { hz: 990, start: 0, length: 0.12 },
    { hz: 660, start: 0.13, length: 0.18 },
  ],
  REPEAT: [{ hz: 784, start: 0, length: 0.1 }],
  ERROR: [
    { hz: 220, start: 0, length: 0.16 },
    { hz: 220, start: 0.22, length: 0.16 },
  ],
  QUEUED: [
    { hz: 1046, start: 0, length: 0.06 },
    { hz: 1046, start: 0.1, length: 0.06 },
    { hz: 1046, start: 0.2, length: 0.06 },
  ],
};

type AudioCtor = typeof AudioContext;

/** A context made inside the Start button's click (null where Web Audio is missing). */
export function makeAudio(): AudioContext | null {
  const Ctor =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext);
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/** Plays a tone: soft sine notes with a short fade in and out, so they never click. */
export function playTone(ctx: AudioContext | null, sound: KioskSound): void {
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  const t0 = ctx.currentTime + 0.01;
  for (const note of TONES[sound]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = t0 + note.start;
    const end = start + note.length;
    osc.type = sound === 'ERROR' ? 'square' : 'sine';
    osc.frequency.setValueAtTime(note.hz, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(sound === 'ERROR' ? 0.12 : 0.3, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(end + 0.02);
  }
}
