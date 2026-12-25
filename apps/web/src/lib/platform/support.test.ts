import { describe, expect, it } from 'vitest';
import { supportCountQuery, uniqueById } from './support';

// The platform's support helpers (P2-7b): the nav's OPEN count and the inbox's pages.

describe('the OPEN count in the platform nav', () => {
  it('is never read on a timer: each platform request renews the 30-minute idle time', () => {
    // docs/platform.md → Session: a poll would keep an unattended platform tab signed in.
    expect(supportCountQuery.refetchInterval).toBe(false);
    expect(supportCountQuery.refetchIntervalInBackground).toBe(false);
    // Read again when the admin comes back to the window (and on each page, in the shell), not
    // when the network comes back (a flapping connection would read it again and again).
    expect(supportCountQuery.refetchOnWindowFocus).toBe(true);
    expect(supportCountQuery.refetchOnReconnect).toBe(false);
    expect(supportCountQuery.queryKey).toEqual(['platform-support', 'count']);
  });
});

describe('uniqueById', () => {
  it('keeps each ticket once when a reply moved it onto a later page', () => {
    const pages = [
      [
        { id: 'a', n: 1 },
        { id: 'b', n: 2 },
      ],
      [
        { id: 'b', n: 3 },
        { id: 'c', n: 4 },
      ],
    ];
    expect(uniqueById(pages)).toEqual([
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
      { id: 'c', n: 4 },
    ]);
    expect(uniqueById(undefined)).toEqual([]);
  });
});
