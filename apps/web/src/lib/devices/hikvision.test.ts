import { describe, expect, it } from 'vitest';
import { hikDroppedRows, hikDroppedTotal, hikHttpsOffered, isIpHost } from './hikvision';

describe('hikDroppedRows', () => {
  it('one row per code, the most first; unknown codes under OTHER', () => {
    expect(
      hikDroppedRows({
        '5/21': 3,
        BAD_ID: 7,
        'event:VMD': 1,
        OTHER: 2,
        'something else': 1,
        UNREADABLE: 1,
        BAD_TIME: 0,
      }),
    ).toEqual([
      { kind: 'BAD_ID', code: 'BAD_ID', count: 7 },
      { kind: 'access', code: '5/21', count: 3 },
      { kind: 'OTHER', code: 'OTHER', count: 3 },
      { kind: 'UNREADABLE', code: 'UNREADABLE', count: 1 },
      { kind: 'event', code: 'event:VMD', type: 'VMD', count: 1 },
    ]);
  });

  it('nothing for another device, or none dropped', () => {
    expect(hikDroppedRows(null)).toEqual([]);
    expect(hikDroppedRows({})).toEqual([]);
    expect(hikDroppedTotal(null)).toBe(0);
    expect(hikDroppedTotal({ '5/21': 2, BAD_ID: 1 })).toBe(3);
  });
});

describe('hikHttpsOffered', () => {
  it('offers HTTPS on 443 only for a domain name (an IP gets no public certificate)', () => {
    expect(hikHttpsOffered('device.jantrik.app')).toBe(true);
    expect(hikHttpsOffered('203.0.113.7')).toBe(false);
    expect(hikHttpsOffered('2001:db8::7')).toBe(false);
    expect(isIpHost('device.jantrik.app')).toBe(false);
  });
});
