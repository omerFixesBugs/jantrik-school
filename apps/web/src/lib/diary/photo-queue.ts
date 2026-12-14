import { useSyncExternalStore } from 'react';

/** A photo waiting to upload, and the entries ("also post to" copies) it goes to after. */
export interface QueuedPhoto {
  readonly key: number;
  readonly entryId: string;
  readonly file: File;
  readonly copyTo: readonly string[];
}

/** One upload: sent, offline (stays queued, tried again later) or dropped (the sender said why). */
export type PhotoSend = (photo: QueuedPhoto) => Promise<'sent' | 'offline' | 'dropped'>;

export interface PhotoQueueState {
  readonly items: readonly QueuedPhoto[];
  readonly sending: boolean;
}

/**
 * Photos waiting to upload (diary item 11, DI-1, HW-17). They live for the page's life outside any
 * card, so closing a card or changing the kind or the day never drops one, and the leave warning
 * counts them. The day screen's sender sends them one at a time, in order: right away when online,
 * and again when the connection or the tab comes back, and every 30 s while any wait.
 */
export class PhotoQueue {
  private state: PhotoQueueState = { items: [], sending: false };
  private readonly listeners = new Set<() => void>();
  private send: PhotoSend | null = null;
  private nextKey = 1;

  constructor(private readonly online: () => boolean = () => navigator.onLine) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = (): PhotoQueueState => this.state;

  add(entryId: string, file: File, copyTo: readonly string[]): void {
    const photo = { key: this.nextKey++, entryId, file, copyTo };
    this.set({ ...this.state, items: [...this.state.items, photo] });
    void this.flush();
  }

  /** The sender for this page; returns its detach. */
  attach(send: PhotoSend): () => void {
    this.send = send;
    void this.flush();
    return () => {
      if (this.send === send) this.send = null;
    };
  }

  /**
   * Sends what waits, in order, stopping at the first one that finds no connection. While a turn
   * runs, the same turn (it also takes photos added meanwhile).
   */
  flush(): Promise<void> {
    if (this.running) return this.running;
    if (!this.send || this.state.items.length === 0 || !this.online()) return Promise.resolve();
    this.running = this.turn().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private running: Promise<void> | null = null;

  private async turn(): Promise<void> {
    this.set({ ...this.state, sending: true });
    const tried = new Set<number>();
    try {
      for (;;) {
        const photo = this.state.items.find((p) => !tried.has(p.key));
        const send = this.send;
        if (!photo || !send) break;
        tried.add(photo.key);
        if ((await send(photo)) === 'offline') break;
        this.set({ ...this.state, items: this.state.items.filter((p) => p.key !== photo.key) });
      }
    } finally {
      this.set({ ...this.state, sending: false });
    }
  }

  private set(state: PhotoQueueState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

const IDLE: PhotoQueueState = { items: [], sending: false };

/** The page's one queue. */
export const photoQueue = new PhotoQueue();

export function usePhotoQueue(): PhotoQueueState {
  return useSyncExternalStore(photoQueue.subscribe, photoQueue.snapshot, () => IDLE);
}
