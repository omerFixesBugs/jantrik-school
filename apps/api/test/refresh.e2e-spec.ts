import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { withContext } from '@jantrik/db';
import type { AuthResponse } from '@jantrik/shared';
import {
  COMMIT_TIMEOUT_MS,
  REDIS_TIMEOUT_MS,
  REFRESH_LOCK_TTL_MS,
  REFRESH_LOCK_WAIT_MS,
  SessionService,
} from '../src/auth/session.service.js';
import { TokenService } from '../src/auth/token.service.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  randomIp,
  type Harness,
} from './support/harness.js';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

describe('refresh tokens: rotation, grace window, reuse detection', () => {
  let h: Harness;
  let tenantId: string;

  beforeAll(async () => {
    h = await createHarness();
    tenantId = (await createTenant(h)).id;
  });

  afterAll(async () => {
    await h.close();
  });

  const refresh = (refreshToken: string) =>
    http(h).post('/auth/refresh').set('X-Forwarded-For', randomIp()).send({ refreshToken });

  async function login(): Promise<AuthResponse & { userId: string }> {
    const { phone, userId } = await addMember(h, tenantId);
    return { ...(await otpLogin(h, phone)), userId };
  }

  async function session(userId: string, accessToken: string) {
    const sid = JSON.parse(Buffer.from(accessToken.split('.')[1]!, 'base64url').toString()).sid;
    return withContext(h.prisma, { userId }, (tx) =>
      tx.session.findUniqueOrThrow({ where: { id: sid } }),
    );
  }

  it('rotates: new tokens, keeps the tenant, old access token still valid', async () => {
    const first = await login();
    const res = await refresh(first.refreshToken!).expect(200);
    const second = res.body as AuthResponse;

    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.tenant?.id).toBe(tenantId);
    await http(h).get('/auth/me').set(bearer(second.accessToken)).expect(200);
    await refresh(second.refreshToken!).expect(200);
  });

  it('retry within 30 s (replacement unused) returns the same pair', async () => {
    const first = await login();
    const a = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
    const b = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;

    expect(b.refreshToken).toBe(a.refreshToken);
    expect(b.accessToken).toBe(a.accessToken);
    expect((await session(first.userId, a.accessToken)).revokedAt).toBeNull();
    await refresh(a.refreshToken!).expect(200); // the replacement still works
  });

  it('retry after the replacement was used → reuse: whole session revoked', async () => {
    const first = await login();
    const second = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
    const third = (await refresh(second.refreshToken!).expect(200)).body as AuthResponse;

    await refresh(first.refreshToken!).expect(401); // replacement already used

    const s = await session(first.userId, third.accessToken);
    expect(s.revokedAt).not.toBeNull();
    expect(s.revokeReason).toBe('REUSE_DETECTED');
    await refresh(third.refreshToken!).expect(401); // newest token dead too
    await http(h).get('/auth/me').set(bearer(third.accessToken)).expect(401); // and access token
  });

  it('retry after the 30 s window → reuse: session revoked', async () => {
    const first = await login();
    const second = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;

    // Simulate the window passing: grace entry expired, rotation 31 s ago.
    await h.redis.del(`rt:grace:${sha256(first.refreshToken!)}`);
    await withContext(h.prisma, { userId: first.userId }, (tx) =>
      tx.refreshToken.update({
        where: { tokenHash: sha256(first.refreshToken!) },
        data: { rotatedAt: new Date(Date.now() - 31_000) },
      }),
    );

    await refresh(first.refreshToken!).expect(401);
    expect((await session(first.userId, second.accessToken)).revokeReason).toBe('REUSE_DETECTED');
    await refresh(second.refreshToken!).expect(401);
  });

  it('unknown or malformed refresh token → 401', async () => {
    await refresh('x'.repeat(43)).expect(401);
    await http(h).post('/auth/refresh').send({}).expect(401);
  });

  it('logout revokes the session and its access token immediately', async () => {
    const first = await login();
    await http(h).post('/auth/logout').type('json').set(bearer(first.accessToken)).expect(204);
    await http(h).get('/auth/me').set(bearer(first.accessToken)).expect(401);
    await refresh(first.refreshToken!).expect(401);
  });

  it('web: refresh token only in an httpOnly Secure SameSite=Strict cookie', async () => {
    const { phone } = await addMember(h, tenantId);
    const ip = randomIp();
    await http(h).post('/auth/otp/request').set('X-Forwarded-For', ip).send({ phone }).expect(202);
    const { waitForOtp } = await import('./support/harness.js');
    const code = await waitForOtp(h, phone);
    const res = await http(h)
      .post('/auth/otp/verify')
      .set('X-Forwarded-For', ip)
      .send({ phone, code, client: 'web' })
      .expect(200);

    expect(res.body.refreshToken).toBeUndefined();
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!;
    expect(cookie).toMatch(/^jantrik_rt=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    // The browser reaches the API under /api on the app's own origin (plan C, C3): the cookie goes
    // only to the auth routes, and it is host-only (no Domain), so no sibling host ever gets it.
    expect(cookie).toMatch(/; Path=\/api\/auth(;|$)/);
    expect(cookie).not.toMatch(/Domain=/i);

    const jar = cookie.split(';')[0]!;
    // Without the client header the cookie is ignored (CSRF defence).
    await http(h).post('/auth/refresh').set('Cookie', jar).send({}).expect(401);
    const ok = await http(h)
      .post('/auth/refresh')
      .set('Cookie', jar)
      .set('X-Jantrik-Client', 'web')
      .send({})
      .expect(200);
    expect(ok.body.refreshToken).toBeUndefined();
    const rotated = ([] as string[]).concat(ok.headers['set-cookie'] ?? [])[0]!;
    expect(rotated).toMatch(/^jantrik_rt=.*; Path=\/api\/auth(;|$)/);
    expect(rotated).not.toMatch(/Domain=/i);

    // Logout clears it on the same path (a cookie is cleared only on its own path).
    const out = await http(h)
      .post('/auth/logout')
      .type('json')
      .set(bearer(ok.body.accessToken as string))
      .expect(204);
    const cleared = ([] as string[]).concat(out.headers['set-cookie'] ?? [])[0]!;
    expect(cleared).toMatch(/^jantrik_rt=;.*Path=\/api\/auth(;|$)/);
    expect(cleared).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('stores device info on the session', async () => {
    const { phone, userId } = await addMember(h, tenantId);
    const body = await otpLogin(h, phone);
    const s = await session(userId, body.accessToken);
    expect(s).toMatchObject({ client: 'MOBILE', revokedAt: null });
    expect(s.ip).toMatch(/^10\./);
    expect(s.lastUsedAt).toBeInstanceOf(Date);
  });

  // The race behind the exams e2e sign-out (docs/plans/fix-refresh-race.md): a refresh whose
  // answer the browser lost (a page navigated away) and the next page's refresh with the same
  // old token. Neither may sign the user out or revoke the session.
  describe('two refreshes of the same token', () => {
    const sessions = () => h.app.get(SessionService);

    afterEach(() => {
      vi.restoreAllMocks();
      const s = sessions();
      s.refreshLockWaitMs = REFRESH_LOCK_WAIT_MS;
      s.refreshLockTtlMs = REFRESH_LOCK_TTL_MS;
      s.redisTimeoutMs = REDIS_TIMEOUT_MS;
      s.commitTimeoutMs = COMMIT_TIMEOUT_MS;
    });

    const lockOf = (raw: string) => `rt:lock:${sha256(raw)}`;

    /** Waits until no lock is held on these tokens (the release is sent, not awaited). */
    const noLocks = (...raws: string[]) =>
      vi.waitFor(
        async () => {
          for (const raw of raws) {
            if (await h.redis.exists(lockOf(raw))) throw new Error(`lock held: ${lockOf(raw)}`);
          }
        },
        { timeout: 3000, interval: 20 },
      );

    /** Runs `then` while the answer is being built (inside the lock, before anything is stored). */
    function duringBuild(then: () => Promise<void>) {
      const tokens = h.app.get(TokenService);
      const real = tokens.signAccess.bind(tokens);
      vi.spyOn(tokens, 'signAccess').mockImplementationOnce(async (...args) => {
        await then();
        return real(...args);
      });
    }

    /** The answer for retries is stored `ms` later than it would be. */
    function slowAnswer(ms: number) {
      const s = sessions();
      const real = s.storeGrace.bind(s);
      vi.spyOn(s, 'storeGrace').mockImplementation(async (...args) => {
        await sleep(ms);
        return real(...args);
      });
    }

    const rotatedAt = async (userId: string, raw: string) =>
      (
        await withContext(h.prisma, { userId }, (tx) =>
          tx.refreshToken.findUniqueOrThrow({ where: { tokenHash: sha256(raw) } }),
        )
      ).rotatedAt;

    it('a second refresh after the rotation committed gets the same pair; the session lives', async () => {
      const first = await login();
      slowAnswer(300);
      const a = refresh(first.refreshToken!).then((r) => r);
      await vi.waitFor(
        async () => {
          if (!(await rotatedAt(first.userId, first.refreshToken!))) throw new Error('not yet');
        },
        { timeout: 5000, interval: 5 },
      );
      const b = await refresh(first.refreshToken!);
      const ra = await a;
      expect([ra.status, b.status]).toEqual([200, 200]);
      expect(b.body.refreshToken).toBe(ra.body.refreshToken);
      expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
    });

    it('two refreshes at once, the first slower than a second: both get the same pair', async () => {
      const first = await login();
      slowAnswer(1500);
      const [ra, rb] = await Promise.all([
        refresh(first.refreshToken!),
        refresh(first.refreshToken!),
      ]);
      expect([ra.status, rb.status]).toEqual([200, 200]);
      expect(rb.body.refreshToken).toBe(ra.body.refreshToken);
      expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
    });

    it('natural timing: a second refresh 0-60 ms after the first never signs out', async () => {
      const problems: string[] = [];
      for (let i = 0; i < 26; i++) {
        const delay = (i % 13) * 5;
        const first = await login();
        const a = refresh(first.refreshToken!).then((r) => r);
        if (delay > 0) await sleep(delay);
        const b = await refresh(first.refreshToken!);
        const ra = await a;
        const s = await session(first.userId, first.accessToken);
        if (ra.status !== 200 || b.status !== 200 || s.revokedAt) {
          problems.push(`${delay} ms: ${ra.status}/${b.status} ${s.revokeReason ?? ''}`);
        } else if (ra.body.refreshToken !== b.body.refreshToken) {
          problems.push(`${delay} ms: different pairs`);
        }
      }
      expect(problems).toEqual([]);
    }, 120_000);

    it('a token whose lock stays taken answers 503 REFRESH_BUSY and rotates nothing', async () => {
      const first = await login();
      sessions().refreshLockWaitMs = 200;
      await h.redis.set(`rt:lock:${sha256(first.refreshToken!)}`, 'someone-else', 'PX', 5000);
      const res = await refresh(first.refreshToken!).expect(503);
      expect(res.body.code).toBe('REFRESH_BUSY');
      expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
      await h.redis.del(`rt:lock:${sha256(first.refreshToken!)}`);
      await refresh(first.refreshToken!).expect(200);
    });

    it('leaves no lock behind: after a success, a 401 and an error inside', async () => {
      const first = await login();
      await refresh(first.refreshToken!).expect(200);
      const unknown = 'y'.repeat(43);
      await refresh(unknown).expect(401);
      const other = await login();
      vi.spyOn(h.app.get(TokenService), 'signAccess').mockRejectedValueOnce(new Error('boom'));
      await refresh(other.refreshToken!).expect(500);
      await noLocks(first.refreshToken!, unknown, other.refreshToken!);
    });

    it('a lock whose release fails still answers; the lock then expires on its own', async () => {
      const first = await login();
      // A short lock (with short limits, so the fence still leaves room to finish).
      const s = sessions();
      s.refreshLockTtlMs = 2000;
      s.redisTimeoutMs = 200;
      s.commitTimeoutMs = 300;
      vi.spyOn(h.redis, 'eval').mockRejectedValue(new Error('Connection is closed.'));
      const res = await refresh(first.refreshToken!).expect(200);
      vi.restoreAllMocks();
      await noLocks(first.refreshToken!);
      await refresh(res.body.refreshToken).expect(200);
    });

    it('a holder too slow to finish inside its lock gives up with 503 and rotates nothing', async () => {
      // The lock would expire before the commit could end: rather than risk a second refresh
      // taking it meanwhile, the slow one stops before storing or committing anything.
      const first = await login();
      const s = sessions();
      s.refreshLockTtlMs = 2000;
      s.redisTimeoutMs = 200;
      s.commitTimeoutMs = 500;
      duringBuild(() => sleep(700));
      const res = await refresh(first.refreshToken!).expect(503);
      expect(res.body.code).toBe('REFRESH_BUSY');
      expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
      expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
      await refresh(first.refreshToken!).expect(200);
    });

    it('a commit that finds the token already rotated (the lock was lost) answers 503, not 401', async () => {
      const first = await login();
      // Someone outside the lock rotates the token while this refresh builds its answer.
      duringBuild(async () => {
        await withContext(h.prisma, { userId: first.userId }, (tx) =>
          tx.refreshToken.update({
            where: { tokenHash: sha256(first.refreshToken!) },
            data: { rotatedAt: new Date() },
          }),
        );
      });
      const res = await refresh(first.refreshToken!).expect(503);
      expect(res.body.code).toBe('REFRESH_BUSY');
      expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
    });

    it('a session revoked while the answer is built (a logout) gets 401 and no new pair', async () => {
      const first = await login();
      duringBuild(async () => {
        await http(h).post('/auth/logout').type('json').set(bearer(first.accessToken)).expect(204);
      });
      const res = await refresh(first.refreshToken!).expect(401);
      expect(res.body.refreshToken).toBeUndefined();
      expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
    });

    it('clearing a stale institute never undoes an institute switch made meanwhile', async () => {
      const first = await login();
      const sid = JSON.parse(Buffer.from(first.accessToken.split('.')[1]!, 'base64url').toString())
        .sid as string;
      // The session points at an institute the user cannot select any more...
      const elsewhere = (await createTenant(h)).id;
      await withContext(h.prisma, { userId: first.userId }, (tx) =>
        tx.session.update({ where: { id: sid }, data: { activeTenantId: elsewhere } }),
      );
      // ...and while the refresh builds its answer, the user switches to their own institute.
      duringBuild(async () => {
        await withContext(h.prisma, { userId: first.userId }, (tx) =>
          tx.session.update({ where: { id: sid }, data: { activeTenantId: tenantId } }),
        );
      });
      await refresh(first.refreshToken!).expect(200);
      const s = await withContext(h.prisma, { userId: first.userId }, (tx) =>
        tx.session.findUniqueOrThrow({ where: { id: sid } }),
      );
      expect(s.activeTenantId).toBe(tenantId);
    });

    it('the stored answer outlives the database window (both 30 s, from the rotation time)', async () => {
      const first = await login();
      const s = sessions();
      const real = s.storeGrace.bind(s);
      // A slow store: the time taken must not shorten the answer's life against the window.
      vi.spyOn(s, 'storeGrace').mockImplementation(async (...args) => {
        await real(...args);
        await sleep(60);
      });
      await refresh(first.refreshToken!).expect(200);
      const pttl = await h.redis.pttl(`rt:grace:${sha256(first.refreshToken!)}`);
      const rotated = (await rotatedAt(first.userId, first.refreshToken!))!;
      expect(Date.now() + pttl).toBeGreaterThanOrEqual(rotated.getTime() + 30_000);
    });

    it('a failure while building the answer rotates nothing: the same token then works', async () => {
      const first = await login();
      vi.spyOn(h.app.get(TokenService), 'signAccess').mockRejectedValueOnce(new Error('boom'));
      await refresh(first.refreshToken!).expect(500);
      expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
      await refresh(first.refreshToken!).expect(200);
      expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
    });

    describe('Redis unavailable: 503, never a sign-out or a revocation', () => {
      /** Redis `set` fails (or never answers) for keys starting with `prefix`. */
      function breakSet(prefix: string, how: 'fail' | 'hang') {
        const real = h.redis.set.bind(h.redis);
        vi.spyOn(h.redis, 'set').mockImplementation(((key: string, ...rest: unknown[]) =>
          key.startsWith(prefix)
            ? how === 'fail'
              ? Promise.reject(new Error('Connection is closed.'))
              : new Promise(() => undefined)
            : (real as (...a: unknown[]) => Promise<unknown>)(key, ...rest)) as never);
      }

      it('the lock cannot be taken (error): 503 REFRESH_UNAVAILABLE, nothing rotated', async () => {
        const first = await login();
        breakSet('rt:lock:', 'fail');
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('REFRESH_UNAVAILABLE');
        expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
        vi.restoreAllMocks();
        await refresh(first.refreshToken!).expect(200);
      });

      it('Redis does not answer: 503 REFRESH_UNAVAILABLE after the time limit', async () => {
        const first = await login();
        sessions().redisTimeoutMs = 200;
        breakSet('rt:lock:', 'hang');
        const started = Date.now();
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('REFRESH_UNAVAILABLE');
        expect(Date.now() - started).toBeLessThan(5000);
        expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
      });

      it('a lock request that times out but is applied later is released, not left held', async () => {
        const first = await login();
        sessions().redisTimeoutMs = 200;
        // The SET reaches Redis (the lock is taken) but its reply comes too late.
        const real = h.redis.set.bind(h.redis);
        vi.spyOn(h.redis, 'set').mockImplementation(((key: string, ...rest: unknown[]) => {
          const sent = (real as (...a: unknown[]) => Promise<unknown>)(key, ...rest);
          return key.startsWith('rt:lock:') ? sleep(400).then(() => sent) : sent;
        }) as never);
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('REFRESH_UNAVAILABLE');
        vi.restoreAllMocks();
        await noLocks(first.refreshToken!);
        await refresh(first.refreshToken!).expect(200);
      });

      it('the rate-limit check cannot reach Redis: 503 SERVICE_UNAVAILABLE, nothing touched', async () => {
        const first = await login();
        const failing = {
          set: () => failing,
          incr: () => failing,
          ttl: () => failing,
          get: () => failing,
          exec: () => Promise.reject(new Error('Connection is closed.')),
        };
        vi.spyOn(h.redis, 'multi').mockReturnValue(failing as never);
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
        vi.restoreAllMocks();
        expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
        await refresh(first.refreshToken!).expect(200);
      });

      it('the rate-limit check gets no answer from Redis: 503 within the time limit', async () => {
        const first = await login();
        const silent = {
          set: () => silent,
          incr: () => silent,
          ttl: () => silent,
          get: () => silent,
          exec: () => new Promise(() => undefined),
        };
        vi.spyOn(h.redis, 'multi').mockReturnValue(silent as never);
        const started = Date.now();
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
        expect(Date.now() - started).toBeLessThan(5000);
      });

      it('reuse is still revoked when the revoked-session marker cannot be written: 503', async () => {
        const first = await login();
        const second = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
        await refresh(second.refreshToken!).expect(200); // the replacement is used
        breakSet('revoked:sid:', 'fail');
        await refresh(first.refreshToken!).expect(503);
        const s = await session(first.userId, second.accessToken);
        expect(s.revokeReason).toBe('REUSE_DETECTED'); // theft detection as before
      });

      it('the answer cannot be stored: 503, nothing rotated, the same token then works', async () => {
        const first = await login();
        breakSet('rt:grace:', 'fail');
        const res = await refresh(first.refreshToken!).expect(503);
        expect(res.body.code).toBe('REFRESH_UNAVAILABLE');
        expect(await rotatedAt(first.userId, first.refreshToken!)).toBeNull();
        vi.restoreAllMocks();
        await refresh(first.refreshToken!).expect(200);
        expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
      });

      it('a retry cannot read the stored answer: 503, no revocation; later it gets the pair', async () => {
        const first = await login();
        const a = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
        const real = h.redis.get.bind(h.redis);
        vi.spyOn(h.redis, 'get').mockImplementation(((key: string) =>
          key.startsWith('rt:grace:')
            ? Promise.reject(new Error('Connection is closed.'))
            : real(key)) as never);
        await refresh(first.refreshToken!).expect(503);
        expect((await session(first.userId, first.accessToken)).revokedAt).toBeNull();
        vi.restoreAllMocks();
        const again = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
        expect(again.refreshToken).toBe(a.refreshToken);
      });
    });

    describe('the stored answer (condition 1)', () => {
      it('lives at most 30 s, under the old token hash, and holds no token in clear', async () => {
        const first = await login();
        const a = (await refresh(first.refreshToken!).expect(200)).body as AuthResponse;
        const key = `rt:grace:${sha256(first.refreshToken!)}`;
        const ttl = await h.redis.ttl(key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(30);
        const keys = await h.redis.keys('*');
        for (const raw of [first.refreshToken!, a.refreshToken!]) {
          expect(keys.some((k) => k.includes(raw))).toBe(false);
        }
        const sealed = (await h.redis.get(key))!;
        for (const secret of [a.refreshToken!, a.accessToken]) {
          expect(sealed).not.toContain(secret);
          expect(Buffer.from(sealed, 'base64').toString('latin1')).not.toContain(secret);
        }
      });

      it("is never given for another session's token, even when copied under its key", async () => {
        const one = await login();
        const two = await login();
        const oneAnswer = (await refresh(one.refreshToken!).expect(200)).body as AuthResponse;
        await refresh(two.refreshToken!).expect(200);
        // Session one's stored answer, copied under session two's old-token key.
        const sealed = (await h.redis.get(`rt:grace:${sha256(one.refreshToken!)}`))!;
        await h.redis.set(`rt:grace:${sha256(two.refreshToken!)}`, sealed, 'EX', 30);
        const res = await refresh(two.refreshToken!).expect(401);
        expect(res.body.refreshToken).toBeUndefined();
        expect(res.body.accessToken).toBeUndefined();
        // No usable answer for a rotated token: reuse, as always.
        expect((await session(two.userId, two.accessToken)).revokeReason).toBe('REUSE_DETECTED');
        expect((await session(one.userId, oneAnswer.accessToken)).revokedAt).toBeNull();
      });

      it('an answer naming another session is no answer (sealed with the right token)', async () => {
        const one = await login();
        const two = await login();
        const oneAnswer = (await refresh(one.refreshToken!).expect(200)).body as AuthResponse;
        await refresh(two.refreshToken!).expect(200);
        const oneSid = JSON.parse(
          Buffer.from(one.accessToken.split('.')[1]!, 'base64url').toString(),
        ).sid as string;
        // Readable with two's old token, but naming session one.
        await sessions().storeGrace(two.refreshToken!, oneSid, oneAnswer);
        const res = await refresh(two.refreshToken!).expect(401);
        expect(res.body.refreshToken).toBeUndefined();
      });

      it('an answer whose replacement belongs to another session is no answer', async () => {
        const one = await login();
        const two = await login();
        const oneAnswer = (await refresh(one.refreshToken!).expect(200)).body as AuthResponse;
        const twoAnswer = (await refresh(two.refreshToken!).expect(200)).body as AuthResponse;
        const twoSid = JSON.parse(
          Buffer.from(two.accessToken.split('.')[1]!, 'base64url').toString(),
        ).sid as string;
        // Naming session two, but handing out session one's (unused) replacement token.
        await sessions().storeGrace(two.refreshToken!, twoSid, {
          ...twoAnswer,
          refreshToken: oneAnswer.refreshToken,
        });
        const res = await refresh(two.refreshToken!).expect(401);
        expect(res.body.refreshToken).toBeUndefined();
        expect((await session(one.userId, oneAnswer.accessToken)).revokedAt).toBeNull();
      });
    });
  });
});
