import { execFileSync } from 'node:child_process';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request } from 'node:https';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { APP_URL, PLATFORM_URL, PROXY_RUN } from '../playwright.config';
import { DEMO, totpNow } from './helpers';

// The proxy run only (plan C, PC-7; CI, after the main run): the real deploy/Caddyfile in front of
// the built API and the web app's standalone server (as in the production image: no /api
// rewrite), serving https://app.localhost:8443 and https://platform.localhost:8443 from Caddy's
// local CA (CI hands Node its root: NODE_EXTRA_CA_CERTS). These probe what the Caddyfile itself
// decides (docs/plans/plan-c-same-origin.md → Tests): the API under /api, the platform's API never
// on the app's host, the cookies' paths, no CORS, one HSTS header; and the device host
// (https://device.localhost:8443), which sends only /hik/* to the device receiver (10b).

test.skip(!PROXY_RUN, 'Only behind Caddy (E2E_PROXY=1)');

const APP = new URL(APP_URL).host;
const PLATFORM = new URL(PLATFORM_URL).host;
/** The device host (ci.yml → Start Caddy: DEVICE_HOST); its receiver listens on 4080 here. */
const DEVICE = 'device.localhost:8443';

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * One request exactly as written: Node's own https client, so a path keeps its `//`, `/./` and
 * escapes (a URL object would clean them up). To Caddy on this machine, with the host's name, on
 * a connection of its own (no keep-alive pool), with a Content-Length for a body: Node sends a
 * GET's body with neither that nor chunking, and the server then reads the leftover bytes as the
 * next request on a reused connection (a 400 that the next probe received).
 */
function probe(
  host: string,
  method: string,
  rawPath: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<Answer> {
  // `host` is the origin's host with its port (CI serves on 8443, playwright.config.ts →
  // APP_URL); the certificate's name is the host alone.
  const { hostname, port } = new URL(`https://${host}`);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: Number(port || 443),
        servername: hostname,
        method,
        path: rawPath,
        agent: false,
        headers: {
          host,
          ...(body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(body)) }),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** The web server itself, behind Caddy (playwright.config.ts → the proxy run's web server). */
const WEB_SERVER = 'http://127.0.0.1:3000';

/** A plain GET straight to a server on this machine, past Caddy. */
function plainGet(origin: string, rawPath: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${rawPath}`, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

/** What the platform's web app sends with a same-origin call. */
const PLATFORM_CALL = { 'Sec-Fetch-Site': 'same-origin', 'X-Jantrik-Client': 'platform' };
const JSON_BODY = { 'Content-Type': 'application/json' };

const corsHeaders = (headers: IncomingHttpHeaders) =>
  Object.keys(headers).filter((h) => h.toLowerCase().startsWith('access-control-'));

/** A platform admin of this spec's own, made with the CLI as an operator would. */
function createPlatformAdmin(phone: string): void {
  execFileSync(
    process.execPath,
    [
      'packages/db/dist/cli/main.js',
      'create',
      '--phone',
      phone,
      '--name',
      'Proxy Probe',
      '--password-stdin',
    ],
    {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      input: DEMO.password,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, DATABASE_MIGRATION_URL: process.env['DATABASE_MIGRATION_URL_E2E'] },
    },
  );
}

test.describe('Caddy in front (the proxy run)', () => {
  test("app.: the API under /api, never the platform's API", async () => {
    const health = await probe(APP, 'GET', '/api/health');
    expect(health.status).toBe(200);
    expect(health.headers['content-type']).toMatch(/^application\/json/);
    expect(health.headers['strict-transport-security']).toBe('max-age=31536000');
    expect(health.headers['x-content-type-options']).toBe('nosniff');

    // Caddy's own 404 (an empty body; the API's would be JSON), for every spelling: its path
    // matcher lower-cases, decodes and cleans the path first. The API's host rule stays a
    // backstop, but must never be what answers here (PCB-16).
    const platformMe = await probe(APP, 'GET', '/api/platform/auth/me', PLATFORM_CALL);
    expect(platformMe.status).toBe(404);
    expect(platformMe.body).toBe('');
    expect(platformMe.headers['strict-transport-security']).toBe('max-age=31536000');
    for (const odd of [
      '/api/PLATFORM/auth/me',
      '/api/Platform/auth/me',
      '/API/platform/auth/me',
      '/api//platform/auth/me',
      '/api/./platform/auth/me',
      '/api/%70latform/auth/me',
      '/api/%2Fplatform/auth/me',
      '/api/x/../platform/auth/me',
      '/api/platform%2Fauth%2Fme',
    ]) {
      const res = await probe(APP, 'GET', odd, PLATFORM_CALL);
      expect(`${res.status} ${res.body.slice(0, 120)}`, odd).toBe('404 ');
    }
    const login = await probe(
      APP,
      'POST',
      '/api/platform/auth/login',
      { ...PLATFORM_CALL, ...JSON_BODY, Origin: `https://${APP}` },
      JSON.stringify({ identifier: DEMO.platformAdmin, password: DEMO.password }),
    );
    expect(login.status).toBe(404);

    // The platform's pages live on its own host; the app's pages are the web app's.
    const platformPage = await probe(APP, 'GET', '/platform/login');
    expect(platformPage.status).toBe(302);
    expect(platformPage.headers['location']).toBe(`https://${PLATFORM}/platform/login`);
    expect(platformPage.headers['strict-transport-security']).toBe('max-age=31536000');
    const loginPage = await probe(APP, 'GET', '/login');
    expect(loginPage.status).toBe(200);
    expect(loginPage.headers['content-type']).toMatch(/^text\/html/);
    expect(loginPage.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  test('platform.: its pages and its API, nothing else', async () => {
    // It reaches the API: no cookie → 401; without the platform's headers, the API's own 403.
    const me = await probe(PLATFORM, 'GET', '/api/platform/auth/me', PLATFORM_CALL);
    expect(me.status).toBe(401);
    // One HSTS header, Caddy's: it replaces the API's own (helmet's) instead of adding a second.
    expect(me.headers['strict-transport-security']).toBe('max-age=31536000');
    const bare = await probe(PLATFORM, 'GET', '/api/platform/auth/me');
    expect(bare.status).toBe(403);
    expect(JSON.parse(bare.body)).toMatchObject({ code: 'PLATFORM_ORIGIN_REFUSED' });

    // Everything else is Caddy's own 404 (an empty body): never the web app's page, never the API.
    for (const [method, rawPath] of [
      ['POST', '/api/auth/refresh'],
      ['POST', '/api/auth/login'],
      ['GET', '/api/health'],
      ['GET', '/api/students'],
      ['GET', '/api/me/context'],
      ['POST', '/api/platform/../auth/refresh'],
      ['GET', '/login'],
      ['GET', '/dashboard'],
    ] as const) {
      const res =
        method === 'POST'
          ? await probe(
              PLATFORM,
              method,
              rawPath,
              { ...JSON_BODY, 'X-Jantrik-Client': 'web' },
              '{}',
            )
          : await probe(PLATFORM, method, rawPath, { 'X-Jantrik-Client': 'web' });
      expect(`${res.status} ${res.body.slice(0, 120)}`, `${method} ${rawPath}`).toBe('404 ');
      expect(res.headers['set-cookie'], `${method} ${rawPath}`).toBeUndefined();
    }
    const root = await probe(PLATFORM, 'GET', '/');
    expect(root.status).toBe(302);
    expect(root.headers['location']).toBe('/platform');
    expect(root.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  test('the web server has no /api: only Caddy sends it to the API', async () => {
    // Behind Caddy the web app runs as in the production image: the standalone server, with no
    // rewrite. A Caddyfile that lost its /api route (or sent it to the web) cannot pass thanks to
    // Next forwarding /api itself.
    const direct = await plainGet(WEB_SERVER, '/api/health');
    expect(direct.status).toBe(404);
    const health = await probe(APP, 'GET', '/api/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toMatchObject({ status: 'ok' });
  });

  test('no CORS: a preflight from another site gets no Access-Control-* header', async () => {
    for (const [host, rawPath] of [
      [APP, '/api/auth/refresh'],
      [APP, '/api/students'],
      [PLATFORM, '/api/platform/auth/me'],
    ] as const) {
      const res = await probe(host, 'OPTIONS', rawPath, {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,x-jantrik-client,authorization',
      });
      expect(corsHeaders(res.headers), `${host}${rawPath}`).toEqual([]);
    }
  });

  test("the cookies: the app's on /api/auth, the platform's on /api/platform, host-only and Secure", async () => {
    const login = await probe(
      APP,
      'POST',
      '/api/auth/login',
      { ...JSON_BODY, 'Sec-Fetch-Site': 'same-origin', Origin: `https://${APP}` },
      JSON.stringify({ identifier: DEMO.shaplaTeacher, password: DEMO.password }),
    );
    expect(login.status).toBe(200);
    const rt = (login.headers['set-cookie'] ?? []).find((c) => c.startsWith('jantrik_rt='));
    expect(rt).toBeDefined();
    expect(rt).toMatch(/; Path=\/api\/auth(;|$)/);
    expect(rt).toMatch(/; Secure(;|$)/);
    expect(rt).toMatch(/; HttpOnly(;|$)/);
    expect(rt).toMatch(/; SameSite=Strict(;|$)/);
    expect(rt).not.toMatch(/Domain=/i);
    expect(login.headers['strict-transport-security']).toBe('max-age=31536000');

    const phone = '01700000078';
    createPlatformAdmin(phone);
    const headers = { ...PLATFORM_CALL, ...JSON_BODY, Origin: `https://${PLATFORM}` };
    const step1 = await probe(
      PLATFORM,
      'POST',
      '/api/platform/auth/login',
      headers,
      JSON.stringify({ identifier: phone, password: DEMO.password }),
    );
    expect(step1.status).toBe(200);
    const { challengeId, enrol } = JSON.parse(step1.body) as {
      challengeId: string;
      enrol?: { secret: string };
    };
    expect(enrol?.secret).toMatch(/^[A-Z2-7]+$/);
    const step2 = await probe(
      PLATFORM,
      'POST',
      '/api/platform/auth/verify',
      headers,
      JSON.stringify({ challengeId, code: totpNow(enrol!.secret) }),
    );
    expect(step2.status).toBe(200);
    const ps = (step2.headers['set-cookie'] ?? []).find((c) => c.startsWith('jantrik_ps='));
    expect(ps).toBeDefined();
    expect(ps).toMatch(/; Path=\/api\/platform(;|$)/);
    expect(ps).toMatch(/; Secure(;|$)/);
    expect(ps).toMatch(/; HttpOnly(;|$)/);
    expect(ps).toMatch(/; SameSite=Strict(;|$)/);
    expect(ps).not.toMatch(/Domain=/i);

    // The session works on the platform's host, and never on the app's.
    const cookie = ps!.split(';')[0]!;
    const onPlatform = await probe(PLATFORM, 'GET', '/api/platform/auth/me', {
      ...PLATFORM_CALL,
      Cookie: cookie,
    });
    expect(onPlatform.status).toBe(200);
    const onApp = await probe(APP, 'GET', '/api/platform/auth/me', {
      ...PLATFORM_CALL,
      Cookie: cookie,
    });
    expect(onApp.status).toBe(404);
  });

  test("device.: /hik/* reaches the receiver; anything else is Caddy's own 404, without HSTS", async () => {
    // The receiver answers /hik/x, whatever it says (an unknown route's `404 Not Found` before 10a;
    // a key that cannot be one with 10a): never Caddy's own empty 404, never a 502 (Caddy could
    // not reach it).
    for (const rawPath of ['/hik/x', '/hik/x?y=1']) {
      const hik = await probe(DEVICE, 'GET', rawPath);
      expect(hik.status, rawPath).toBeLessThan(500);
      expect(`${hik.status} ${hik.body}`, rawPath).not.toBe('404 ');
      expect(hik.headers['content-type'], rawPath).toMatch(/^text\/plain/);
    }
    // ZKTeco devices dial plain HTTP on 4080, never this site; nor do the app's paths live here.
    for (const [method, rawPath] of [
      ['GET', '/'],
      ['GET', '/hik'],
      ['GET', '/iclock/cdata?SN=DEMO00000001'],
      ['POST', '/iclock/cdata?SN=DEMO00000001&table=ATTLOG'],
      ['GET', '/iclock/getrequest?SN=DEMO00000001'],
      ['GET', '/health'],
      ['GET', '/api/health'],
      ['GET', '/login'],
    ] as const) {
      const res =
        method === 'POST'
          ? await probe(DEVICE, method, rawPath, { 'Content-Type': 'text/plain' }, 'x')
          : await probe(DEVICE, method, rawPath);
      expect(`${res.status} ${res.body.slice(0, 120)}`, `${method} ${rawPath}`).toBe('404 ');
      // Not `common`: terminals are not browsers, and HSTS would cover port 4080 too.
      expect(res.headers['strict-transport-security'], rawPath).toBeUndefined();
    }
  });
});
