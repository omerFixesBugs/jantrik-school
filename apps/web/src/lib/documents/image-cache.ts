// The print page's images (sprint 1 P8, review round 2 of #41): object URLs kept by key for as
// long as the print page is open, across its parts, and a one-time wait for the photo throttle.

/**
 * Object URLs by key (a photo's file, hash and print size; an institute image's file). The print
 * page owns one and clears it when it closes: every URL is revoked then, none before (a part
 * going back to an earlier one reuses its photos).
 */
export class ImageCache {
  private readonly urls = new Map<string, string>();

  constructor(private readonly revoke: (url: string) => void = (u) => URL.revokeObjectURL(u)) {}

  get(key: string): string | undefined {
    return this.urls.get(key);
  }

  /** Keeps the first URL of a key; a second one for the same key is revoked at once. */
  set(key: string, url: string): string {
    const kept = this.urls.get(key);
    if (kept !== undefined) {
      if (kept !== url) this.revoke(url);
      return kept;
    }
    this.urls.set(key, url);
    return url;
  }

  clear(): void {
    for (const url of this.urls.values()) this.revoke(url);
    this.urls.clear();
  }
}

/** The longest Retry-After waited for, in seconds. */
export const RETRY_AFTER_MAX_SEC = 30;

/**
 * `call`, and once more after the Retry-After of a 429 (at least 1 s, at most 30 s): the photo
 * throttle answers 429 to a page that asked too fast, which should wait, not print without photos.
 * Any other error, or a second 429, is thrown.
 */
export async function withRetryAfter<T>(
  call: () => Promise<T>,
  sleep: (seconds: number) => Promise<void>,
): Promise<T> {
  try {
    return await call();
  } catch (e) {
    const { status, retryAfter } = e as { status?: number; retryAfter?: number };
    if (status !== 429) throw e;
    await sleep(Math.min(RETRY_AFTER_MAX_SEC, Math.max(1, retryAfter ?? 1)));
    return call();
  }
}
