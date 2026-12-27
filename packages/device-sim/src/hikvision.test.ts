import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeJpeg, hikDateTime, hikMultipart, HikTerminalSimulator } from './hikvision.js';

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
const KEY = 'AbCdEfGhIjKlMnOpQrStUv';
const USER = 'jtabc12345';
const PASSWORD = 'Secret2Secret3ab';

interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

let server: Server;
let baseUrl: string;
let seen: Seen[];
/** The server's nonces, and whether the next request's nonce counts as stale. */
let nonces: string[];
let staleNext: boolean;

/** A digest check like the receiver's, enough to see the simulator answer it right. */
function digestOk(req: Seen): boolean {
  const header = req.headers.authorization;
  if (!header) return false;
  const p = (name: string) => new RegExp(`${name}="?([^",]*)"?`).exec(header)?.[1];
  const ha1 = md5(`${p('username')}:Jantrik:${PASSWORD}`);
  const ha2 = md5(`${req.method}:${p('uri')}`);
  const expected = md5(`${ha1}:${p('nonce')}:${p('nc')}:${p('cnonce')}:auth:${ha2}`);
  return p('uri') === req.path && nonces.includes(p('nonce') ?? '') && p('response') === expected;
}

beforeEach(async () => {
  seen = [];
  nonces = [];
  staleNext = false;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s: Seen = {
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      seen.push(s);
      const ok = digestOk(s) && !staleNext;
      if (ok) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('OK');
        return;
      }
      const stale = staleNext;
      staleNext = false;
      const nonce = `nonce${nonces.length}`.padEnd(22, 'x');
      nonces.push(nonce);
      res.writeHead(401, {
        'WWW-Authenticate':
          `Digest realm="Jantrik", qop="auth", nonce="${nonce}", algorithm=MD5` +
          (stale ? ', stale=true' : ''),
      });
      res.end('ERROR');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const make = (password = PASSWORD) =>
  new HikTerminalSimulator({
    baseUrl,
    key: KEY,
    user: USER,
    password,
    forwardedFor: '198.51.100.9',
  });

describe('digest handshake', () => {
  it('answers the first 401 and reuses the nonce with a growing nc', async () => {
    const sim = make();
    const at = new Date('2026-10-20T02:00:00Z');
    expect(await sim.punch('101', { at })).toEqual({ status: 200, body: 'OK', requests: 2 });
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[0]!.headers['x-forwarded-for']).toBe('198.51.100.9');
    expect(seen[1]!.path).toBe(`/hik/${KEY}`);
    expect(seen[1]!.headers.authorization).toMatch(
      /^Digest username="jtabc12345", realm="Jantrik", nonce="nonce0x+", uri="\/hik\/AbCdEfGhIjKlMnOpQrStUv", algorithm=MD5, qop=auth, nc=00000001, cnonce="[0-9a-f]{16}", response="[0-9a-f]{32}"$/,
    );
    expect(await sim.heartbeat()).toEqual({ status: 200, body: 'OK', requests: 1 });
    expect(seen[2]!.headers.authorization).toContain('nc=00000002');
    expect(sim.session).toEqual({ nonce: nonces[0], nc: 2 });
  });

  it('takes a new nonce when told the old one is stale', async () => {
    const sim = make();
    await sim.heartbeat();
    staleNext = true;
    expect(await sim.heartbeat()).toEqual({ status: 200, body: 'OK', requests: 2 });
    expect(seen.at(-1)!.headers.authorization).toContain(`nonce="${nonces[1]}"`);
    expect(seen.at(-1)!.headers.authorization).toContain('nc=00000001');
  });

  it('stops at the second 401 with a wrong password', async () => {
    expect(await make('Wrong2Wrong3abcd').heartbeat()).toEqual({
      status: 401,
      body: 'ERROR',
      requests: 2,
    });
  });

  it('a GET test has no body', async () => {
    expect((await make().test()).status).toBe(200);
    expect(seen.map((s) => [s.method, s.body.length])).toEqual([
      ['GET', 0],
      ['GET', 0],
    ]);
  });
});

describe('event bodies', () => {
  it('JSON: an AccessControllerEvent with the Employee ID, time and status', async () => {
    const sim = make();
    const at = new Date('2026-10-20T02:00:00Z');
    await sim.punch('101', { at, status: 'checkOut', minor: 1 });
    const body = JSON.parse(seen[1]!.body.toString()) as Record<string, unknown>;
    expect(seen[1]!.headers['content-type']).toBe('application/json');
    expect(body).toMatchObject({
      eventType: 'AccessControllerEvent',
      dateTime: '2026-10-20T08:00:00+06:00',
      AccessControllerEvent: {
        majorEventType: 5,
        subEventType: 1,
        employeeNoString: '101',
        attendanceStatus: 'checkOut',
      },
    });
  });

  it('XML, a numeric employeeNo, no offset', () => {
    const at = new Date('2026-10-20T02:00:00Z');
    const { text, type } = make().eventBody('205', {
      at,
      format: 'xml',
      numericId: true,
      noOffset: true,
    });
    expect(type).toBe('application/xml');
    expect(text).toContain('<EventNotificationAlert version="2.0"');
    expect(text).toContain('<dateTime>2026-10-20T08:00:00</dateTime>');
    expect(text).toContain('<employeeNo>205</employeeNo>');
    expect(text).not.toContain('employeeNoString');
  });

  it('multipart: the event part, then a picture part, as terminals post them', async () => {
    const sim = make();
    await sim.punch('101', { picture: fakeJpeg('x') });
    const req = seen[1]!;
    expect(req.headers['content-type']).toBe('multipart/form-data; boundary=MIME_boundary');
    const text = req.body.toString('latin1');
    expect(
      text.startsWith('--MIME_boundary\r\nContent-Disposition: form-data; name="event_log"'),
    ).toBe(true);
    expect(text.indexOf('application/json')).toBeLessThan(text.indexOf('image/jpeg'));
    expect(text.endsWith('--MIME_boundary--\r\n')).toBe(true);
    const first = hikMultipart({ text: '{}', type: 'application/json' }, 'pic', true);
    expect(first.body.toString('latin1').indexOf('image/jpeg')).toBeLessThan(
      first.body.toString('latin1').indexOf('application/json'),
    );
  });

  it('dateTime carries the zone offset', () => {
    expect(hikDateTime(new Date('2026-10-20T02:00:05Z'))).toBe('2026-10-20T08:00:05+06:00');
    expect(hikDateTime(new Date('2026-10-20T02:00:05Z'), 'UTC')).toBe('2026-10-20T02:00:05+00:00');
    expect(hikDateTime(new Date('2026-10-20T02:00:05Z'), 'Asia/Dhaka', false)).toBe(
      '2026-10-20T08:00:05',
    );
  });

  it('biometric payloads carry the sentinel in names, cards and pictures', async () => {
    const statuses = await make().sendBiometricPayloads('101', 'SENTINEL-77');
    expect(statuses).toEqual([200, 200, 200, 200]);
    const posts = seen.filter((s) => s.headers.authorization);
    expect(posts.every((s) => s.body.toString('latin1').includes('SENTINEL-77'))).toBe(true);
  });
});
