import { describe, expect, it } from 'vitest';
import {
  HIK_KEY_RE,
  hikDeviceTime,
  hikPath,
  hikState,
  parseHikDateTime,
  parseHikEvent,
} from './hikvision.js';
import { punchDirection } from './devices.js';

/** An access event as ISAPI's JSON shows it, with the fields Jantrik must never keep. */
const accessEvent = (ace: Record<string, unknown>, root: Record<string, unknown> = {}) =>
  JSON.stringify({
    ipAddress: '192.168.1.64',
    portNo: 80,
    protocol: 'HTTP',
    macAddress: 'aa:bb:cc:dd:ee:ff',
    channelID: 1,
    dateTime: '2026-12-28T07:45:10+06:00',
    activePostCount: 1,
    eventType: 'AccessControllerEvent',
    eventState: 'active',
    eventDescription: 'Access Controller Event',
    AccessControllerEvent: {
      deviceName: 'Main gate',
      majorEventType: 5,
      subEventType: 75,
      name: 'Tasnim Akter',
      cardNo: '0012345678',
      cardType: 1,
      employeeNoString: '20260042',
      serialNo: 4711,
      userType: 'normal',
      currentVerifyMode: 'cardOrFaceOrFp',
      attendanceStatus: 'checkIn',
      mask: 'no',
      pictureURL: 'http://192.168.1.64/picture/1.jpg',
      picturesNumber: 1,
      ...ace,
    },
    ...root,
  });

describe('parseHikEvent (JSON)', () => {
  it('a face punch: the ID, the time, the code, the state and the verify mode, nothing else', () => {
    const event = parseHikEvent(accessEvent({}));
    expect(event).toEqual({
      kind: 'punch',
      deviceUserId: '20260042',
      time: { wallClock: '2026-12-28 07:45:10', offsetMinutes: 360 },
      minor: 75,
      state: 0,
      verify: 15,
    });
    // Names, cards and pictures never come out.
    expect(JSON.stringify(event)).not.toMatch(/Tasnim|0012345678|picture/);
  });

  it('the allow-list: card 1, fingerprint 38, face 75; codes as numbers or digits', () => {
    expect(parseHikEvent(accessEvent({ subEventType: 1 }))).toMatchObject({ minor: 1, verify: 4 });
    expect(parseHikEvent(accessEvent({ subEventType: '38' }))).toMatchObject({
      minor: 38,
      verify: 1,
    });
    expect(parseHikEvent(accessEvent({ subEventType: 75 }))).toMatchObject({ verify: 15 });
    // Not a known pass code (it may be a failure that still names the person): counted, dropped.
    expect(parseHikEvent(accessEvent({ subEventType: 113 }))).toEqual({
      kind: 'dropped',
      code: '5/113',
    });
    // The search API's names (major, minor) are read too.
    expect(
      parseHikEvent(
        accessEvent({ majorEventType: undefined, subEventType: undefined, major: 5, minor: 75 }),
      ),
    ).toMatchObject({ kind: 'punch', minor: 75 });
  });

  it('other access events are dropped by their code', () => {
    for (const [major, minor] of [
      [5, 21],
      [5, 22],
      [5, 37],
      [5, 76],
      [3, 75],
    ]) {
      expect(parseHikEvent(accessEvent({ majorEventType: major, subEventType: minor }))).toEqual({
        kind: 'dropped',
        code: `${major}/${minor}`,
      });
    }
    for (const ace of [{ subEventType: 'x' }, { subEventType: 75.5 }, { majorEventType: null }]) {
      expect(parseHikEvent(accessEvent(ace))).toEqual({ kind: 'dropped', code: 'UNREADABLE' });
    }
  });

  it('the ID: employeeNoString, else employeeNo, and only a Jantrik device ID', () => {
    expect(
      parseHikEvent(accessEvent({ employeeNoString: undefined, employeeNo: 9001 })),
    ).toMatchObject({ deviceUserId: '9001' });
    expect(parseHikEvent(accessEvent({ employeeNoString: '', employeeNo: '123' }))).toMatchObject({
      deviceUserId: '123',
    });
    for (const id of ['042', '12', '1234567890', 'A123', ' ', '12 34']) {
      expect(parseHikEvent(accessEvent({ employeeNoString: id, employeeNo: 555 }))).toEqual(
        id.trim() === ''
          ? expect.objectContaining({ deviceUserId: '555' })
          : {
              kind: 'dropped',
              code: 'BAD_ID',
            },
      );
    }
    expect(
      parseHikEvent(accessEvent({ employeeNoString: undefined, employeeNo: undefined })),
    ).toEqual({ kind: 'dropped', code: 'BAD_ID' });
  });

  it('a missing or impossible time is BAD_TIME', () => {
    for (const dateTime of [undefined, '', '2026-02-30T07:00:00+06:00', '2026-12-28 07:45:10', 7]) {
      expect(parseHikEvent(accessEvent({}, { dateTime }))).toEqual({
        kind: 'dropped',
        code: 'BAD_TIME',
      });
    }
  });

  it('heartbeats, other events and unreadable bodies', () => {
    expect(parseHikEvent(JSON.stringify({ eventType: 'heartBeat' }))).toEqual({
      kind: 'heartbeat',
    });
    expect(
      parseHikEvent(JSON.stringify({ eventType: 'videoloss', eventState: 'inactive' })),
    ).toEqual({ kind: 'heartbeat' });
    expect(parseHikEvent(JSON.stringify({ eventType: 'videoloss', eventState: 'active' }))).toEqual(
      { kind: 'dropped', code: 'event:videoloss' },
    );
    // Only a known type is copied into what admins see, in its own spelling; any other word is
    // `other`, so a sender cannot write its own words there.
    expect(parseHikEvent(JSON.stringify({ eventType: 'vmd' }))).toEqual({
      kind: 'dropped',
      code: 'event:VMD',
    });
    expect(parseHikEvent(JSON.stringify({ eventType: 'IDCardInfoEvent' }))).toEqual({
      kind: 'dropped',
      code: 'event:IDCardInfoEvent',
    });
    for (const word of ['faceSnap', 'Hello', 'CallAdmin']) {
      expect(parseHikEvent(JSON.stringify({ eventType: word }))).toEqual({
        kind: 'dropped',
        code: 'event:other',
      });
    }
    expect(parseHikEvent(JSON.stringify({ eventType: 'a b<c>' }))).toEqual({
      kind: 'dropped',
      code: 'event:other',
    });
    // An access event type without its object.
    expect(parseHikEvent(JSON.stringify({ eventType: 'AccessControllerEvent' }))).toEqual({
      kind: 'dropped',
      code: 'event:AccessControllerEvent',
    });
    for (const body of ['{not json', '[1,2]', 'null', 'hello', '"text"']) {
      expect(parseHikEvent(body)).toEqual({ kind: 'dropped', code: 'UNREADABLE' });
    }
    expect(parseHikEvent('')).toBeNull();
    expect(parseHikEvent(' \r\n ')).toBeNull();
  });
});

describe('parseHikEvent (XML)', () => {
  const xml = (inner: string, root = '') => `<?xml version="1.0" encoding="UTF-8"?>
<EventNotificationAlert version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
<ipAddress>192.168.1.64</ipAddress>
<dateTime>2026-12-28T07:45:10+06:00</dateTime>
<eventType>AccessControllerEvent</eventType>
<eventState>active</eventState>${root}
<AccessControllerEvent>
<deviceName>Main gate</deviceName>
<name>Tasnim Akter</name>
<cardNo>0012345678</cardNo>
${inner}
</AccessControllerEvent>
</EventNotificationAlert>`;

  it('reads the same fields as the JSON', () => {
    expect(
      parseHikEvent(
        xml(`<majorEventType>5</majorEventType><subEventType>38</subEventType>
<employeeNoString>20260042</employeeNoString><attendanceStatus>checkOut</attendanceStatus>`),
      ),
    ).toEqual({
      kind: 'punch',
      deviceUserId: '20260042',
      time: { wallClock: '2026-12-28 07:45:10', offsetMinutes: 360 },
      minor: 38,
      state: 1,
      verify: 1,
    });
    // employeeNo alone, a prefixed namespace.
    expect(
      parseHikEvent(
        xml(`<majorEventType>5</majorEventType><subEventType>75</subEventType>
<isapi:employeeNo>9001</isapi:employeeNo>`),
      ),
    ).toMatchObject({ deviceUserId: '9001', verify: 15, state: null });
  });

  it('drops other codes and reads heartbeats', () => {
    expect(
      parseHikEvent(xml('<majorEventType>5</majorEventType><subEventType>22</subEventType>')),
    ).toEqual({ kind: 'dropped', code: '5/22' });
    expect(
      parseHikEvent(
        '<EventNotificationAlert><eventType>videoloss</eventType><eventState>inactive</eventState></EventNotificationAlert>',
      ),
    ).toEqual({ kind: 'heartbeat' });
    expect(parseHikEvent('<html><body>hi</body></html>')).toEqual({
      kind: 'dropped',
      code: 'UNREADABLE',
    });
  });
});

describe('time and direction', () => {
  it('parseHikDateTime: with an offset, Z, none; a fraction dropped', () => {
    expect(parseHikDateTime('2016-12-12T17:30:08+08:00')).toEqual({
      wallClock: '2016-12-12 17:30:08',
      offsetMinutes: 480,
    });
    expect(parseHikDateTime('2026-12-28T01:45:10Z')).toEqual({
      wallClock: '2026-12-28 01:45:10',
      offsetMinutes: 0,
    });
    expect(parseHikDateTime('2026-12-28T07:45:10.123-0330')).toEqual({
      wallClock: '2026-12-28 07:45:10',
      offsetMinutes: -210,
    });
    expect(parseHikDateTime('2026-12-28T07:45:10')).toEqual({
      wallClock: '2026-12-28 07:45:10',
      offsetMinutes: null,
    });
    for (const bad of ['2026-12-28T24:00:00', '2026-13-01T00:00:00', '2026-12-28T07:45:10+15:00']) {
      expect(parseHikDateTime(bad)).toBeNull();
    }
  });

  it('hikDeviceTime: an exact instant as the institute zone shows it; no offset as sent', () => {
    // A terminal left on GMT+8 with the right clock: the same instant, Dhaka's wall clock.
    expect(hikDeviceTime(parseHikDateTime('2026-12-28T09:45:10+08:00')!, 'Asia/Dhaka')).toBe(
      '2026-12-28 07:45:10',
    );
    expect(hikDeviceTime(parseHikDateTime('2026-12-27T19:00:00Z')!, 'Asia/Dhaka')).toBe(
      '2026-12-28 01:00:00',
    );
    expect(hikDeviceTime(parseHikDateTime('2026-12-28T07:45:10')!, 'Asia/Dhaka')).toBe(
      '2026-12-28 07:45:10',
    );
  });

  it('attendanceStatus gives the direction on a BOTH device (P2-10.4)', () => {
    const dir = (s: string | null) => punchDirection('BOTH', hikState(s));
    expect(['checkIn', 'breakIn', 'overtimeIn', 'CHECKIN'].map(dir)).toEqual([
      'IN',
      'IN',
      'IN',
      'IN',
    ]);
    expect(['checkOut', 'breakOut', 'overtimeOut'].map(dir)).toEqual(['OUT', 'OUT', 'OUT']);
    expect([null, 'undefined', 'none', ''].map(dir)).toEqual(['IN', 'IN', 'IN', 'IN']);
    // An IN or OUT device decides by itself.
    expect(punchDirection('OUT', hikState('checkIn'))).toBe('OUT');
  });

  it('the key and its path', () => {
    expect(HIK_KEY_RE.test('AbCdEfGhIjKlMnOpQrSt_-')).toBe(true);
    for (const k of ['short', 'A'.repeat(23), `${'A'.repeat(21)}=`, `${'A'.repeat(21)}/`]) {
      expect(HIK_KEY_RE.test(k)).toBe(false);
    }
    expect(hikPath('AbCdEfGhIjKlMnOpQrSt_-')).toHaveLength(27);
  });
});
