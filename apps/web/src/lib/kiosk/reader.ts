/*
 * The kiosk's reader check (phase 2 item 9, P2-9.6, P2-9.17): a USB card reader is a keyboard
 * that types the whole number at once and presses Enter. A number counts only when every
 * character and the Enter come within READER_WINDOW_MS of the first; slower typing is dropped
 * silently, so nobody types a friend's number at the kiosk. A gap of more than the window after
 * a character starts a new number (a stray key before a tap does not spoil it). Plain
 * TypeScript, tested in reader.test.ts.
 */

/** All of a number, Enter included, within this many ms of its first character. */
export const READER_WINDOW_MS = 500;
/** Longer than any card number a reader types (the API takes at most 100 characters). */
export const READER_MAX_CHARS = 100;

interface Typed {
  chars: string;
  /** When the first and the last character came (ms, the events' clock). */
  first: number;
  last: number;
}

/** Keys from the reader in, numbers out. `at` is the key event's time in ms (`event.timeStamp`). */
export class CardReader {
  private typed: Typed | null = null;

  /**
   * One key. Returns the number read when this is the Enter that ends one in time; otherwise
   * null (a character kept, a key that is not a character, or a number typed too slowly).
   */
  key(key: string, at: number): string | null {
    const typed = this.typed;
    if (key === 'Enter') {
      this.typed = null;
      if (!typed || at - typed.first > READER_WINDOW_MS) return null;
      return typed.chars.length > READER_MAX_CHARS ? null : typed.chars;
    }
    // Shift, Tab, arrows and the like: not part of a number.
    if ([...key].length !== 1) return null;
    if (!typed || at - typed.last > READER_WINDOW_MS) {
      this.typed = { chars: key, first: at, last: at };
    } else {
      // One past the limit is kept, so an over-long read is known as one at Enter.
      typed.chars = (typed.chars + key).slice(0, READER_MAX_CHARS + 1);
      typed.last = at;
    }
    return null;
  }

  /**
   * A number is being typed at `at`: an Enter now is the reader's, so the page keeps it from
   * pressing a focused button.
   */
  pending(at: number): boolean {
    return this.typed !== null && at - this.typed.last <= READER_WINDOW_MS;
  }

  /** Forget a number half typed (the page paused, a dialog opened). */
  reset(): void {
    this.typed = null;
  }
}
