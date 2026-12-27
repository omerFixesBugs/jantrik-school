import { createHash, randomBytes } from 'node:crypto';
import { localDateOf, localTimeOf } from '@jantrik/shared';

// A Hikvision access-control terminal posting its events by ISAPI HTTP Listening to Jantrik's
// receiver (`/hik/<key>`, phase 2 item 10a), with digest authentication (MD5, qop auth) as the
// terminal's MD5digest setting does. The event bodies follow what third parties report of
// DS-K1T341-class terminals; the first real terminal confirms them (docs/devices-supported.md).

export interface HikSimulatorOptions {
  baseUrl: string;
  /** The key in the terminal's URL (`/hik/<key>`). */
  key: string;
  /** The digest user name and password Jantrik showed. */
  user: string;
  password: string;
  /** The zone the terminal's clock shows; default Asia/Dhaka. */
  timeZone?: string;
  /** The terminal's clock = the real clock plus this many seconds. */
  clockSkewSec?: number;
  /** Sent as X-Forwarded-For on every request, to look like another source address. */
  forwardedFor?: string;
  fetchImpl?: typeof fetch;
}

export interface HikExchange {
  status: number;
  body: string;
  /** The HTTP requests it took: 2 when a 401 came first (a new nonce). */
  requests: number;
}

/** One raw request's answer, for tests that send their own Authorization. */
export interface HikRawReply {
  status: number;
  body: string;
  wwwAuthenticate: string | null;
}

export interface HikEventOptions {
  at?: Date;
  /** The access event's minor code; default 75 (face). */
  minor?: number;
  /** Major code; default 5 (access events). */
  major?: number;
  /** `attendanceStatus`; default checkIn, null leaves it out. */
  status?: string | null;
  /** `dateTime` without its offset (read in the institute's zone). */
  noOffset?: boolean;
  /** Send `employeeNo` (a number) instead of `employeeNoString`. */
  numericId?: boolean;
  /** Fields a careless terminal adds to the access event (names, card numbers…). */
  extra?: Record<string, unknown>;
}

export interface HikPostOptions {
  format?: 'json' | 'xml';
  /** Multipart, with a fake JPEG part after the event (or before it with `pictureFirst`). */
  picture?: Uint8Array | string;
  pictureFirst?: boolean;
}

const DEFAULT_ZONE = 'Asia/Dhaka';
const BOUNDARY = 'MIME_boundary';
const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

/** `+06:00`: the zone's offset at that instant. */
function offsetOf(at: Date, zone: string): string {
  const wall = Date.parse(`${localDateOf(at, zone)}T${localTimeOf(at, zone)}Z`);
  const minutes = Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
  const abs = Math.abs(minutes);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** ISAPI's `dateTime` of an instant in a zone: `2026-10-20T08:00:00+06:00`. */
export function hikDateTime(at: Date, zone = DEFAULT_ZONE, withOffset = true): string {
  const wall = `${localDateOf(at, zone)}T${localTimeOf(at, zone)}`;
  return withOffset ? `${wall}${offsetOf(at, zone)}` : wall;
}

/** The fields of an AccessControllerEvent post, before it is written as JSON or XML. */
function accessEvent(
  employeeNo: string | null,
  at: Date,
  zone: string,
  opts: HikEventOptions,
): { top: Record<string, unknown>; access: Record<string, unknown> } {
  const access: Record<string, unknown> = {
    deviceName: 'Main gate',
    majorEventType: opts.major ?? 5,
    subEventType: opts.minor ?? 75,
    cardReaderNo: 1,
    serialNo: 1,
    userType: 'normal',
    currentVerifyMode: 'cardOrFace',
    picturesNumber: 1,
  };
  if (employeeNo !== null) {
    if (opts.numericId) access['employeeNo'] = Number(employeeNo);
    else access['employeeNoString'] = employeeNo;
  }
  if (opts.status !== null) access['attendanceStatus'] = opts.status ?? 'checkIn';
  Object.assign(access, opts.extra ?? {});
  return {
    top: {
      ipAddress: '192.168.1.64',
      portNo: 80,
      protocol: 'HTTP',
      macAddress: '00:00:5e:00:53:01',
      channelID: 1,
      dateTime: hikDateTime(at, zone, !opts.noOffset),
      activePostCount: 1,
      eventType: 'AccessControllerEvent',
      eventState: 'active',
      eventDescription: 'Access Controller Event',
    },
    access,
  };
}

const xmlEscape = (v: unknown) =>
  (typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(
    /[<>&"']/g,
    (c) => `&#${c.charCodeAt(0)};`,
  );

function toXml(top: Record<string, unknown>, access: Record<string, unknown> | null): string {
  const el = (fields: Record<string, unknown>) =>
    Object.entries(fields)
      .map(([k, v]) => `<${k}>${xmlEscape(v)}</${k}>`)
      .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<EventNotificationAlert version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">',
    el(top),
    ...(access ? ['<AccessControllerEvent>', el(access), '</AccessControllerEvent>'] : []),
    '</EventNotificationAlert>',
    '',
  ].join('\n');
}

/** A multipart/form-data body: the event part and a picture part, as terminals post them. */
export function hikMultipart(
  event: { text: string; type: string },
  picture: Uint8Array | string,
  pictureFirst = false,
): { body: Buffer; contentType: string } {
  const pic = typeof picture === 'string' ? Buffer.from(picture, 'latin1') : Buffer.from(picture);
  const eventBytes = Buffer.from(event.text, 'utf8');
  const part = (headers: string[], bytes: Buffer) =>
    Buffer.concat([
      Buffer.from(`--${BOUNDARY}\r\n${headers.join('\r\n')}\r\n\r\n`, 'latin1'),
      bytes,
      Buffer.from('\r\n'),
    ]);
  const eventPart = part(
    [
      'Content-Disposition: form-data; name="event_log"',
      `Content-Type: ${event.type}`,
      `Content-Length: ${eventBytes.length}`,
    ],
    eventBytes,
  );
  const picturePart = part(
    [
      'Content-Disposition: form-data; name="Picture"; filename="Picture.jpg"',
      'Content-Type: image/jpeg',
      `Content-Length: ${pic.length}`,
    ],
    pic,
  );
  return {
    body: Buffer.concat([
      ...(pictureFirst ? [picturePart, eventPart] : [eventPart, picturePart]),
      Buffer.from(`--${BOUNDARY}--\r\n`, 'latin1'),
    ]),
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  };
}

/** A fake JPEG: the markers and some bytes around `inner`, never a real picture. */
export const fakeJpeg = (inner = 'fake-picture'): Buffer =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from(`JFIF\0${inner}`, 'latin1'),
    randomBytes(512),
    Buffer.from([0xff, 0xd9]),
  ]);

export class HikTerminalSimulator {
  /** Every event body sent, in order (for tests). */
  readonly log: string[] = [];
  private readonly baseUrl: string;
  private readonly key: string;
  private readonly user: string;
  private password: string;
  private readonly timeZone: string;
  private readonly clockSkewSec: number;
  private readonly forwardedFor: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private nonce: string | null = null;
  private realm = '';
  private nc = 0;

  constructor(opts: HikSimulatorOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.key = opts.key;
    this.user = opts.user;
    this.password = opts.password;
    this.timeZone = opts.timeZone ?? DEFAULT_ZONE;
    this.clockSkewSec = opts.clockSkewSec ?? 0;
    this.forwardedFor = opts.forwardedFor;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get path(): string {
    return `/hik/${this.key}`;
  }

  /** The nonce in use and the last `nc` sent with it. */
  get session(): { nonce: string | null; nc: number } {
    return { nonce: this.nonce, nc: this.nc };
  }

  /** A typo on the terminal's page, or an old password. */
  setPassword(password: string): void {
    this.password = password;
  }

  /** Forget the nonce, as a terminal that restarted. */
  forgetNonce(): void {
    this.nonce = null;
    this.nc = 0;
  }

  deviceNow(): Date {
    return new Date(Date.now() + this.clockSkewSec * 1000);
  }

  /**
   * The Authorization for the next request with the current nonce (`nc` one higher), or for the
   * given nonce and nc. `uri` defaults to this terminal's path.
   */
  authorization(
    method: string,
    opts: { nonce?: string; nc?: number; uri?: string; realm?: string } = {},
  ): string {
    const nonce = opts.nonce ?? this.nonce;
    if (nonce === null) throw new Error('No nonce yet: send a request first');
    const count = opts.nc ?? (this.nc += 1);
    const nc = count.toString(16).padStart(8, '0');
    const cnonce = randomBytes(8).toString('hex');
    const uri = opts.uri ?? this.path;
    const realm = opts.realm ?? this.realm;
    const ha1 = md5(`${this.user}:${realm}:${this.password}`);
    const ha2 = md5(`${method}:${uri}`);
    const response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
    return (
      `Digest username="${this.user}", realm="${realm}", nonce="${nonce}", uri="${uri}", ` +
      `algorithm=MD5, qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"`
    );
  }

  /** One request as given: no digest handshake. */
  async raw(opts: {
    method?: 'GET' | 'POST';
    path?: string;
    authorization?: string;
    body?: string | Uint8Array;
    contentType?: string;
  }): Promise<HikRawReply> {
    const headers: Record<string, string> = {};
    if (this.forwardedFor) headers['X-Forwarded-For'] = this.forwardedFor;
    if (opts.authorization) headers['Authorization'] = opts.authorization;
    if (opts.body !== undefined) headers['Content-Type'] = opts.contentType ?? 'application/json';
    const init: RequestInit = { method: opts.method ?? 'POST', headers };
    if (opts.body !== undefined) init.body = opts.body as RequestInit['body'];
    const res = await this.fetchImpl(`${this.baseUrl}${opts.path ?? this.path}`, init);
    return {
      status: res.status,
      body: await res.text(),
      wwwAuthenticate: res.headers.get('www-authenticate'),
    };
  }

  /** Reads a 401's challenge and adopts its nonce. Null when it is not a digest challenge. */
  private adopt(header: string | null): { stale: boolean } | null {
    if (!header || !/^Digest\s/i.test(header)) return null;
    const param = (name: string) =>
      new RegExp(`(?:^|[\\s,])${name}=(?:"([^"]*)"|([^\\s,]*))`, 'i').exec(header.slice(7));
    const nonce = param('nonce');
    const realm = param('realm');
    if (!nonce || !realm) return null;
    this.nonce = nonce[1] ?? nonce[2]!;
    this.realm = realm[1] ?? realm[2]!;
    this.nc = 0;
    const stale = param('stale');
    return { stale: (stale?.[1] ?? stale?.[2])?.toLowerCase() === 'true' };
  }

  /**
   * One request with the digest handshake: with the current nonce when there is one; on a 401
   * the nonce it brings is adopted and the request sent again, once for a first or stale nonce.
   * A wrong password ends at its second 401.
   */
  async send(
    method: 'GET' | 'POST',
    body?: string | Uint8Array,
    contentType?: string,
  ): Promise<HikExchange> {
    let requests = 0;
    for (;;) {
      const hadNonce = this.nonce !== null;
      const res = await this.raw({
        method,
        ...(hadNonce ? { authorization: this.authorization(method) } : {}),
        ...(body === undefined ? {} : { body, contentType: contentType ?? 'application/json' }),
      });
      requests += 1;
      if (res.status !== 401) return { status: res.status, body: res.body, requests };
      const challenge = this.adopt(res.wwwAuthenticate);
      const retry = challenge !== null && (!hadNonce || challenge.stale) && requests < 3;
      if (!retry) return { status: res.status, body: res.body, requests };
    }
  }

  /** An event body as the terminal writes it, and its content type. */
  eventBody(
    employeeNo: string | null,
    opts: HikEventOptions & { format?: 'json' | 'xml' } = {},
  ): { text: string; type: string } {
    const { top, access } = accessEvent(
      employeeNo,
      opts.at ?? this.deviceNow(),
      this.timeZone,
      opts,
    );
    if (opts.format === 'xml') return { text: toXml(top, access), type: 'application/xml' };
    return {
      text: JSON.stringify({ ...top, AccessControllerEvent: access }),
      type: 'application/json',
    };
  }

  /** Posts an event body: plain, or multipart with a picture. */
  async post(
    event: { text: string; type: string },
    opts: HikPostOptions = {},
  ): Promise<HikExchange> {
    this.log.push(event.text);
    if (opts.picture === undefined) return this.send('POST', event.text, event.type);
    const { body, contentType } = hikMultipart(event, opts.picture, opts.pictureFirst);
    return this.send('POST', body, contentType);
  }

  /** A punch: an access event (major 5, minor 75 face by default) for this Employee ID. */
  punch(employeeNo: string, opts: HikEventOptions & HikPostOptions = {}): Promise<HikExchange> {
    return this.post(this.eventBody(employeeNo, opts), opts);
  }

  /** Any other access event (a door, a failed verification…), counted and dropped. */
  accessEvent(minor: number, opts: HikEventOptions & HikPostOptions = {}): Promise<HikExchange> {
    return this.post(this.eventBody(null, { ...opts, minor }), opts);
  }

  /** The terminal's heartbeat (only marks it seen). */
  heartbeat(format: 'json' | 'xml' = 'json'): Promise<HikExchange> {
    const top = {
      ipAddress: '192.168.1.64',
      portNo: 80,
      protocol: 'HTTP',
      channelID: 1,
      dateTime: hikDateTime(this.deviceNow(), this.timeZone),
      activePostCount: 1,
      eventType: 'heartBeat',
      eventState: 'active',
      eventDescription: 'heartBeat',
    };
    return format === 'xml'
      ? this.post({ text: toXml(top, null), type: 'application/xml' })
      : this.post({ text: JSON.stringify(top), type: 'application/json' });
  }

  /** The terminal's test from its web page (a GET with no body, as far as known). */
  test(): Promise<HikExchange> {
    return this.send('GET');
  }

  /**
   * What a careless terminal could send: names, card numbers, a temperature, a face picture (in
   * front of the event and after it), face and fingerprint data, all carrying `sentinel`. The
   * receiver must keep none of it. Returns each post's status.
   */
  async sendBiometricPayloads(employeeNo: string, sentinel: string): Promise<number[]> {
    const s = sentinel;
    const extra = {
      name: s,
      cardNo: s,
      cardType: 1,
      currentTemperature: 36.6,
      mask: 'no',
      FaceRect: { height: 0.3, width: 0.2, x: 0.4, y: 0.3 },
      pictureURL: `http://192.168.1.64/pic?${s}`,
      faceData: Buffer.from(s).toString('base64'),
      fingerPrintData: s,
    };
    const statuses: number[] = [];
    const at = this.deviceNow();
    for (const [i, opts] of [
      { format: 'json', picture: fakeJpeg(s) },
      { format: 'json', picture: fakeJpeg(s), pictureFirst: true },
      { format: 'xml', picture: fakeJpeg(s) },
      { format: 'json' },
    ].entries()) {
      // A second apart, so each is a punch of its own.
      const when = new Date(at.getTime() + i * 1000);
      const res = await this.punch(employeeNo, {
        ...(opts as HikPostOptions),
        at: when,
        extra,
      });
      statuses.push(res.status);
    }
    return statuses;
  }
}
