import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/errors';
import { AuthClient, type AuthEvent } from './auth-client';
import { bootRefreshScript, type BootHandover, type BootResult } from './boot-refresh';
import {
  authBody,
  broadcastSession,
  installFakeBrowser,
  uninstallFakeBrowser,
  type Call,
  type FakeBrowser,
} from './fake-browser';

// The API on the page's own origin (plan C, C1).
const API = '/api';
const runBootScript = () => new Function(bootRefreshScript(API))();
const refreshes = (b: FakeBrowser) => b.calls.filter((c) => c.url === `${API}/auth/refresh`);

/** A hand-over whose result the test settles later; taken once, like the script's. */
function lateHandover(): (result: BootResult) => void {
  let resolve!: (result: BootResult) => void;
  const result = new Promise<BootResult>((r) => (resolve = r));
  let taken = false;
  const handover: BootHandover = {
    session: () => {
      if (taken) return null;
      taken = true;
      return result;
    },
    me: () => null,
  };
  window.__jantrikBoot = handover;
  return resolve;
}

function client() {
  const c = new AuthClient();
  const events: AuthEvent['type'][] = [];
  c.subscribe((e) => events.push(e.type));
  return { c, events };
}

afterEach(uninstallFakeBrowser);

describe('AuthClient without the boot script (switched off, public pages): as before', () => {
  it('restores with its own refresh, broadcasts it and sets the hint', async () => {
    const b = installFakeBrowser({ hint: false });
    const { c, events } = client();
    const restored = c.bootstrap();
    await b.untilCalls(1);
    expect(b.calls[0]!.url).toBe(`${API}/auth/refresh`);
    b.calls[0]!.reply(200, authBody('tok-1'));
    expect(await restored).toMatchObject({ accessToken: 'tok-1' });
    expect(events).toEqual(['session']);
    expect(b.heard).toEqual([
      { type: 'session', session: expect.objectContaining({ accessToken: 'tok-1' }) },
    ]);
    expect(b.cookie()).toContain('jantrik_signed_in=1');
  });
});

describe('AuthClient taking over the boot refresh', () => {
  it('adopts the boot session with no second refresh and no second broadcast', async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    b.calls[0]!.reply(200, authBody('tok-1'));
    await b.untilCalls(2); // the early /me/context
    const { c, events } = client(); // the bundles arrive after the refresh answered
    const session = await c.bootstrap();
    expect(session).toMatchObject({
      accessToken: 'tok-1',
      user: { id: 'u1' },
      tenant: { id: 't1' },
      roles: ['ADMIN'],
    });
    expect(refreshes(b)).toHaveLength(1);
    expect(b.heard).toHaveLength(1); // the script's broadcast only
    expect(events).toEqual(['session']);
  });

  it('builds the same session from the boot refresh as from its own', async () => {
    const own = installFakeBrowser({ hint: false });
    const a = new AuthClient();
    const p = a.bootstrap();
    await own.untilCalls(1);
    own.calls[0]!.reply(200, authBody('tok-1'));
    const fromOwn = (await p)!;
    vi.unstubAllGlobals();

    const boot = installFakeBrowser();
    runBootScript();
    await boot.untilCalls(1);
    boot.calls[0]!.reply(200, authBody('tok-1'));
    const fromBoot = (await new AuthClient().bootstrap())!;
    const shape = (s: typeof fromOwn) => ({ ...s, expiresAt: 0, receivedAt: 0 });
    expect(shape(fromBoot)).toEqual(shape(fromOwn));
    expect(Math.abs(fromBoot.expiresAt - fromOwn.expiresAt)).toBeLessThan(5_000);
  });

  it('waits for a boot refresh still in flight instead of starting its own', async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    const { c } = client(); // the bundles were faster than the refresh
    const restored = c.bootstrap();
    await b.settle();
    expect(refreshes(b)).toHaveLength(1);
    b.calls[0]!.reply(200, authBody('tok-1'));
    expect(await restored).toMatchObject({ accessToken: 'tok-1' });
    expect(refreshes(b)).toHaveLength(1);
  });

  it('a boot 401 signs out everywhere, as its own 401 would', async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    b.calls[0]!.reply(401);
    const { c, events } = client();
    expect(await c.bootstrap()).toBeNull();
    expect(events).toEqual(['signed-out']);
    expect(b.heard).toEqual([{ type: 'logout' }]);
    expect(b.cookie()).not.toContain('jantrik_signed_in');
    expect(refreshes(b)).toHaveLength(1);
  });

  it.each([503, 429])(
    'a boot %i is reported as its own refresh would report it; the retry goes to the API',
    async (status) => {
      const b = installFakeBrowser();
      runBootScript();
      await b.untilCalls(1);
      b.calls[0]!.reply(status);
      const { c } = client();
      const failed = c.bootstrap();
      await expect(failed).rejects.toBeInstanceOf(ApiError); // → "unreachable", backoff
      await expect(failed).rejects.toMatchObject({ status });
      await b.settle();
      expect(refreshes(b)).toHaveLength(1); // no second request at once
      const retried = c.bootstrap();
      await b.untilCalls(2);
      refreshes(b)[1]!.reply(200, authBody('tok-2'));
      expect(await retried).toMatchObject({ accessToken: 'tok-2' });
    },
  );

  it.each([
    ['a boot network error (the network may be back by now)', (c: Call) => c.fail()],
    ['a failure of the script itself (an unreadable answer)', (c: Call) => c.reply(200)],
  ])('%s: its own refresh at once', async (_, answer) => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    answer(b.calls[0]!);
    const { c } = client();
    const restored = c.bootstrap();
    await b.untilCalls(2);
    expect(b.calls[1]!.url).toBe(`${API}/auth/refresh`);
    b.calls[1]!.reply(200, authBody('tok-2'));
    expect(await restored).toMatchObject({ accessToken: 'tok-2' });
  });

  it('a session that reaches it before its restore drops the hand-over: later refreshes go to the API', async () => {
    const b = installFakeBrowser();
    const { c } = client(); // created during the first render
    runBootScript();
    await b.untilCalls(1);
    b.calls[0]!.reply(200, authBody('tok-1'));
    await b.settle(); // the script's broadcast reaches the client before its restore effect runs
    expect(c.getSession()).toMatchObject({ accessToken: 'tok-1' });
    expect(window.__jantrikBoot!.session()).toBeNull(); // dropped (and its channel closed)
    expect(await c.bootstrap()).toMatchObject({ accessToken: 'tok-1' });

    // The scheduled refresh (or a 401's retry) reaches the API, never a stale hand-over.
    const before = refreshes(b).length;
    const again = c.refresh();
    await b.settle();
    expect(refreshes(b)).toHaveLength(before + 1);
    refreshes(b).at(-1)!.reply(200, authBody('tok-2'));
    expect(await again).toMatchObject({ accessToken: 'tok-2' });
  });

  it("two restores at once (React's double effect in development) share one hand-over", async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    const { c } = client();
    const first = c.bootstrap();
    const second = c.bootstrap();
    b.calls[0]!.reply(200, authBody('tok-1'));
    expect(await first).toMatchObject({ accessToken: 'tok-1' });
    expect(await second).toMatchObject({ accessToken: 'tok-1' });
    expect(refreshes(b)).toHaveLength(1);
  });

  it('a boot "logout" (another tab signed out) signs this tab out without broadcasting', async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    b.otherTab.post({ type: 'logout' });
    await b.settle();
    b.calls[0]!.reply(200, authBody('tok-1'));
    const { c, events } = client();
    expect(await c.bootstrap()).toBeNull();
    expect(events).toEqual(['signed-out']);
    expect(c.getSession()).toBeNull();
    expect(b.heard.filter((m) => (m as { type: string }).type === 'logout')).toEqual([]);
  });

  it('what its own channel heard before the hand-over wins over the boot result', async () => {
    const b = installFakeBrowser();
    // A hand-over whose result arrives late, after this tab's client already heard a logout
    // (the two channels of one tab receive a message as separate tasks).
    const resolve = lateHandover();
    const { c, events } = client();
    const restored = c.bootstrap();
    b.otherTab.post({ type: 'logout' });
    await b.settle();
    resolve({ type: 'session', session: broadcastSession('tok-1'), at: Date.now() });
    expect(await restored).toBeNull();
    expect(c.getSession()).toBeNull();
    expect(events).toEqual(['signed-out']);
  });

  it("another tab's session heard before the hand-over is the one kept", async () => {
    const b = installFakeBrowser();
    const resolve = lateHandover();
    const { c } = client();
    const restored = c.bootstrap();
    b.otherTab.post({ type: 'session', session: broadcastSession('tok-2', 't2') });
    await b.settle();
    resolve({ type: 'session', session: broadcastSession('tok-1', 't1'), at: Date.now() });
    expect(await restored).toMatchObject({ accessToken: 'tok-2', tenant: { id: 't2' } });
  });

  it('takes the boot result once: later refreshes go to the API', async () => {
    const b = installFakeBrowser();
    runBootScript();
    await b.untilCalls(1);
    b.calls[0]!.reply(200, authBody('tok-1'));
    const { c } = client();
    await c.bootstrap();
    const again = c.refresh();
    await b.settle();
    const second = refreshes(b)[1]!;
    expect(second).toBeDefined();
    second.reply(200, authBody('tok-2'));
    expect(await again).toMatchObject({ accessToken: 'tok-2' });
  });
});

// The API answers every write to /auth/* that is not JSON with 415 JSON_REQUIRED (login CSRF;
// docs/auth.md → Requests from other sites), body-less ones too. A logout refused that way would
// fail silently (its errors are ignored) and leave the session alive on the server.
describe('every call to /auth is JSON', () => {
  const contentType = (call: Call) => new Headers(call.init.headers).get('Content-Type');

  it('refresh, both logins, the institute switch and logout send Content-Type: application/json', async () => {
    const b = installFakeBrowser({ hint: false });
    const { c } = client();
    const answer = async <T>(pending: Promise<T>, n: number, status: number, body?: unknown) => {
      await b.untilCalls(n);
      b.calls[n - 1]!.reply(status, body);
      return pending;
    };
    await answer(c.bootstrap(), 1, 200, authBody('tok-1'));
    const password = { identifier: '01711111111', password: 'pw' };
    await answer(c.login('/auth/login', password), 2, 200, authBody('tok-2'));
    const code = { phone: '+8801711111111', code: '123456' };
    await answer(c.login('/auth/otp/verify', code), 3, 200, authBody('tok-3'));
    await answer(c.switchTenant('t2'), 4, 200, {
      accessToken: 'tok-4',
      expiresIn: 900,
      tenant: { id: 't2', name: 'Other', slug: 'other' },
      roles: ['ADMIN'],
    });
    await answer(c.logout(), 5, 204);

    expect(b.calls.map((call) => [call.url, call.init.method, contentType(call)])).toEqual([
      [`${API}/auth/refresh`, 'POST', 'application/json'],
      [`${API}/auth/login`, 'POST', 'application/json'],
      [`${API}/auth/otp/verify`, 'POST', 'application/json'],
      [`${API}/auth/switch-tenant`, 'POST', 'application/json'],
      [`${API}/auth/logout`, 'POST', 'application/json'],
    ]);
    // The logout still carries the session's token.
    expect(new Headers(b.calls[4]!.init.headers).get('Authorization')).toBe('Bearer tok-4');
  });
});

describe('a login another route answered (the sign-up’s CREATED, self-serve 6b)', () => {
  it('is adopted as a login is: the session, its broadcast and the hint, with no call', () => {
    const b = installFakeBrowser({ hint: false });
    const { c, events } = client();
    const session = c.acceptLogin(authBody('tok-9', 't9'));
    expect(session).toMatchObject({ accessToken: 'tok-9', tenant: { id: 't9' } });
    expect(c.getSession()).toBe(session);
    expect(events).toEqual(['session']);
    expect(b.heard).toEqual([
      { type: 'session', session: expect.objectContaining({ accessToken: 'tok-9' }) },
    ]);
    expect(b.cookie()).toContain('jantrik_signed_in=1');
    expect(b.calls).toEqual([]);
  });
});
