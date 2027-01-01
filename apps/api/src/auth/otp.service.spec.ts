import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RateLimiter } from '../redis/rate-limiter.service.js';
import type { SmsService } from '../sms/sms.service.js';
import { OtpService } from './otp.service.js';

// Self-serve step 6a (SS-6a.1): the sign-up code is its own purpose. Its key, cooldown and MAC
// input (`signup:<phone>:<code>`) are its own, so a sign-up code never signs in and a login or
// password code never starts a sign-up; it goes to any phone; the phone's budgets are spent only
// by a code that is sent, and its 15-minute and daily caps are the login code's too.

const PEPPER = 'unit-test-otp-pepper-0123456789abcdefghijkl';
const PHONE = '+8801712345678';
const mac = (input: string) => createHmac('sha256', PEPPER).update(input).digest('hex');

/** The few Redis calls OtpService makes, on a Map. */
function fakeRedis() {
  const store = new Map<string, string>();
  const redis = {
    store,
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    incr: vi.fn(async (k: string) => {
      const n = Number(store.get(k) ?? '0') + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: vi.fn(async () => 1),
    del: vi.fn(async (...keys: string[]) => keys.filter((k) => store.delete(k)).length),
    multi: vi.fn(() => {
      const ops: (() => void)[] = [];
      const chain = {
        set: (k: string, v: string) => {
          ops.push(() => store.set(k, v));
          return chain;
        },
        del: (k: string) => {
          ops.push(() => store.delete(k));
          return chain;
        },
        exec: async () => {
          ops.forEach((op) => op());
          return [];
        },
      };
      return chain;
    }),
  };
  return redis;
}

function otpService(user: { id: string; name: string; locale: 'bn' | 'en' } | undefined) {
  const redis = fakeRedis();
  const sms = {
    send: vi.fn<(phone: string, text: string) => Promise<void>>(async () => undefined),
  };
  const limiter = {
    consume: vi.fn(async () => undefined),
    consumeIfAllowed: vi.fn(async () => undefined),
  };
  const prisma = { client: { $queryRaw: vi.fn(async () => (user ? [user] : [])) } };
  const config = {
    get: (key: keyof Env) =>
      ({
        OTP_PEPPER: PEPPER,
        OTP_REQUEST_PER_IP_PER_HOUR: 200,
        OTP_PER_PHONE_COOLDOWN_SEC: 60,
        OTP_PER_PHONE_PER_15MIN: 5,
        OTP_PER_PHONE_PER_DAY: 10,
        LOGIN_PER_IP_PER_15MIN: 300,
      })[key as string],
  };
  const service = new OtpService(
    redis as unknown as Redis,
    prisma as unknown as PrismaService,
    limiter as unknown as RateLimiter,
    sms as unknown as SmsService,
    config as unknown as ConfigService<Env, true>,
  );
  return { service, redis, sms, limiter, prisma };
}

const codeIn = (text: string) => /(\d{6})/.exec(text)![1]!;

describe('OtpService: the sign-up code (SS-6a.1)', () => {
  it('stores HMAC(pepper, "signup:<phone>:<code>") under its own key and sends its own text, to a phone with no account', async () => {
    const { service, redis, sms, prisma } = otpService(undefined);
    await service.requestSignup(PHONE, 'en');
    expect(prisma.client.$queryRaw).not.toHaveBeenCalled();
    const [[to, text]] = sms.send.mock.calls as unknown as [[string, string]];
    expect(to).toBe(PHONE);
    expect(text).toMatch(/^Your Jantrik sign-up code is \d{6}\./);
    const code = codeIn(text);
    expect([...redis.store.keys()]).toEqual([`otp:signup:${PHONE}`]);
    expect(redis.store.get(`otp:signup:${PHONE}`)).toBe(mac(`signup:${PHONE}:${code}`));
    await expect(service.verifySignup(PHONE, code)).resolves.toBe(true);
    // Single use.
    await expect(service.verifySignup(PHONE, code)).resolves.toBe(false);
  });

  it('a sign-up code never signs in, and a login or password code never proves a sign-up', async () => {
    const user = { id: 'u-1', name: 'Rahima', locale: 'bn' as const };
    const { service, sms } = otpService(user);
    await service.requestSignup(PHONE, 'bn');
    const signupCode = codeIn(sms.send.mock.calls.at(-1)![1]);
    await expect(service.verify(PHONE, signupCode, '10.0.0.1')).resolves.toBeUndefined();
    await expect(
      service.verify(PHONE, signupCode, '10.0.0.1', 'password'),
    ).resolves.toBeUndefined();
    await expect(service.verifySignup(PHONE, signupCode)).resolves.toBe(true);

    await service.request(PHONE, '10.0.0.1');
    const loginCode = codeIn(sms.send.mock.calls.at(-1)![1]);
    await expect(service.verifySignup(PHONE, loginCode)).resolves.toBe(false);
    await expect(service.verify(PHONE, loginCode, '10.0.0.1')).resolves.toEqual(user);

    await service.request(PHONE, '10.0.0.1', 'password');
    const passwordCode = codeIn(sms.send.mock.calls.at(-1)![1]);
    await expect(service.verifySignup(PHONE, passwordCode)).resolves.toBe(false);
  });

  it('the MAC binds the purpose: a login-form MAC of the right code under the sign-up key fails', async () => {
    const { service, redis } = otpService(undefined);
    // What a purpose-blind MAC would have stored for this code.
    redis.store.set(`otp:signup:${PHONE}`, mac(`${PHONE}:123456`));
    await expect(service.verifySignup(PHONE, '123456')).resolves.toBe(false);
    redis.store.set(`otp:signup:${PHONE}`, mac(`signup:${PHONE}:123456`));
    await expect(service.verifySignup(PHONE, '123456')).resolves.toBe(true);
  });

  it("spends the phone's budgets all or none, its own cooldown and the caps shared with the login code", async () => {
    const { service, limiter, sms } = otpService(undefined);
    await service.requestSignup(PHONE, 'bn');
    expect(limiter.consume).not.toHaveBeenCalled();
    expect(limiter.consumeIfAllowed).toHaveBeenCalledWith(
      { key: `otp-signup-cooldown:${PHONE}`, limit: 1, windowSec: 60 },
      { key: `otp-phone-15m:${PHONE}`, limit: 5, windowSec: 900 },
      { key: `otp-phone-day:${PHONE}`, limit: 10, windowSec: 86_400 },
    );
    // A spent budget sends nothing.
    limiter.consumeIfAllowed.mockRejectedValueOnce(new Error('429'));
    await expect(service.requestSignup(PHONE, 'bn')).rejects.toThrow('429');
    expect(sms.send).toHaveBeenCalledTimes(1);
  });

  it('five wrong guesses burn the code', async () => {
    const { service, redis } = otpService(undefined);
    redis.store.set(`otp:signup:${PHONE}`, mac(`signup:${PHONE}:123456`));
    for (let i = 0; i < 5; i += 1) {
      await expect(service.verifySignup(PHONE, '000000')).resolves.toBe(false);
    }
    await expect(service.verifySignup(PHONE, '123456')).resolves.toBe(false);
    expect(redis.store.has(`otp:signup:${PHONE}`)).toBe(false);
  });
});
