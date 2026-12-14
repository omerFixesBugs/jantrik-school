import { HttpException, NotFoundException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { DEMO_ACCOUNTS, DEMO_LOCKED, DEMO_STAFF_PASSWORD } from '@jantrik/shared';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { AppModule } from '../app.module.js';
import { PasswordController } from '../auth/password.controller.js';
import { DEMO_LOCKED_ROUTE } from '../common/decorators.js';
import type { Env } from '../config/env.js';
import { GatewayAccountController } from '../payments/payments.module.js';
import { DEMO_INBOX_KEY, DemoInboxSmsProvider, readDemoInbox } from '../sms/sms.providers.js';
import { StaffController } from '../staff/staff.module.js';
import { DemoController, DemoLockGuard } from './demo.module.js';

/** A list-only Redis stand-in: LPUSH, LTRIM, EXPIRE (through MULTI) and LRANGE. */
function fakeRedis() {
  const lists = new Map<string, string[]>();
  const ttl = new Map<string, number>();
  const list = (k: string) => lists.get(k) ?? (lists.set(k, []), lists.get(k)!);
  const redis = {
    lists,
    ttl,
    multi() {
      const ops: (() => void)[] = [];
      const chain = {
        lpush: (k: string, v: string) => (ops.push(() => list(k).unshift(v)), chain),
        ltrim: (k: string, a: number, b: number) => (
          ops.push(() => lists.set(k, list(k).slice(a, b + 1))),
          chain
        ),
        expire: (k: string, s: number) => (ops.push(() => ttl.set(k, s)), chain),
        exec: async () => (ops.forEach((op) => op()), []),
      };
      return chain;
    },
    lrange: async (k: string, a: number, b: number) => list(k).slice(a, b + 1),
  };
  return redis;
}

const config = (demo: boolean) => ({ get: () => demo }) as unknown as ConfigService<Env, true>;
const res = () => {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader: (k: string, v: string) => (headers[k] = v),
  } as unknown as Response & {
    headers: Record<string, string>;
  };
};

describe('the demo inbox (SMS_PROVIDER=demo-inbox)', () => {
  it('refuses to start without the demo flag', () => {
    expect(() => new DemoInboxSmsProvider(fakeRedis() as unknown as Redis, false)).toThrow(
      'demo server only',
    );
  });

  it("keeps messages to the seed's phones only, newest first, for 15 minutes", async () => {
    const redis = fakeRedis();
    let now = new Date('2026-12-13T03:00:00Z');
    const sms = new DemoInboxSmsProvider(redis as unknown as Redis, true, () => now);
    await sms.send('+8801811000101', 'code 111111');
    now = new Date('2026-12-13T03:10:00Z');
    await sms.send('+8801711000001', 'code 222222');
    await expect(sms.send('+8801712345678', 'code 333333')).rejects.toThrow('nothing is sent');
    expect(redis.ttl.get(DEMO_INBOX_KEY)).toBe(900);

    const all = await readDemoInbox(redis as unknown as Redis, new Date('2026-12-13T03:12:00Z'));
    expect(all.map((m) => m.text)).toEqual(['code 222222', 'code 111111']);
    const one = await readDemoInbox(
      redis as unknown as Redis,
      new Date('2026-12-13T03:12:00Z'),
      '+8801811000101',
    );
    expect(one).toEqual([
      { to: '+8801811000101', text: 'code 111111', at: '2026-12-13T03:00:00.000Z' },
    ]);
    // 16 minutes after the first message: only the second is left.
    const later = await readDemoInbox(redis as unknown as Redis, new Date('2026-12-13T03:16:01Z'));
    expect(later.map((m) => m.text)).toEqual(['code 222222']);
  });

  it("shows only the seed's phones, even if something else got into the list", async () => {
    const redis = fakeRedis();
    const now = new Date('2026-12-13T03:00:00Z');
    redis.lists.set(DEMO_INBOX_KEY, [
      JSON.stringify({ to: '+8801712345678', text: 'not a demo phone', at: now.toISOString() }),
      JSON.stringify({ to: '+8801711000001', text: 'a demo phone', at: now.toISOString() }),
    ]);
    const all = await readDemoInbox(redis as unknown as Redis, now);
    expect(all.map((m) => m.text)).toEqual(['a demo phone']);
  });

  it('keeps at most the newest 200 and skips anything unreadable', async () => {
    const redis = fakeRedis();
    const now = new Date('2026-12-13T03:00:00Z');
    const sms = new DemoInboxSmsProvider(redis as unknown as Redis, true, () => now);
    for (let i = 0; i < 205; i++) await sms.send('+8801711000001', `m${i}`);
    expect(redis.lists.get(DEMO_INBOX_KEY)).toHaveLength(200);
    redis.lists.get(DEMO_INBOX_KEY)!.unshift('not json', JSON.stringify({ to: 1 }));
    const all = await readDemoInbox(redis as unknown as Redis, now);
    expect(all).toHaveLength(198);
    expect(all[0]!.text).toBe('m204');
  });
});

describe('the demo endpoints', () => {
  it('answer 404 anywhere but the demo server, never cached', async () => {
    const controller = new DemoController(config(false), fakeRedis() as unknown as Redis);
    const r = res();
    expect(() => controller.info(r)).toThrow(NotFoundException);
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(() => controller.inbox(res())).toThrow(NotFoundException);
  });

  it("give the try page's accounts and the public password, and one phone's messages", async () => {
    const redis = fakeRedis();
    const controller = new DemoController(config(true), redis as unknown as Redis);
    expect(controller.info(res())).toEqual({
      accounts: [...DEMO_ACCOUNTS],
      password: DEMO_STAFF_PASSWORD,
    });
    await new DemoInboxSmsProvider(redis as unknown as Redis, true).send('+8801811000101', 'hi');
    expect((await controller.inbox(res(), '01811000101')).map((m) => m.text)).toEqual(['hi']);
    expect(await controller.inbox(res(), '০১৭১১০০০০০১')).toEqual([]);
    expect(await controller.inbox(res(), 'nonsense')).toEqual([]);
    expect(await controller.inbox(res(), ['a', 'b'])).toEqual([]);
    expect(await controller.inbox(res())).toHaveLength(1);
  });
});

describe('the demo locks', () => {
  const ctx = (handler: object, cls: object) =>
    ({ getHandler: () => handler, getClass: () => cls }) as unknown as ExecutionContext;

  it('refuse a locked route with 403 DEMO_LOCKED on the demo only', () => {
    const route = PasswordController.prototype.set;
    const on = new DemoLockGuard(new Reflector(), config(true));
    try {
      on.canActivate(ctx(route, PasswordController));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      expect((e as { getResponse(): { code: string } }).getResponse().code).toBe(DEMO_LOCKED);
      expect((e as { getStatus(): number }).getStatus()).toBe(403);
    }
    expect(
      new DemoLockGuard(new Reflector(), config(false)).canActivate(ctx(route, PasswordController)),
    ).toBe(true);
    expect(on.canActivate(ctx(PasswordController.prototype.status, PasswordController))).toBe(true);
  });

  it('run on every route: the guard is one of the app-wide guards', () => {
    const providers = Reflect.getMetadata('providers', AppModule) as unknown[];
    expect(providers).toContainEqual({ provide: APP_GUARD, useClass: DemoLockGuard });
  });

  it('lock passwords, roles, deactivation and the payment gateway, and nothing else there', () => {
    const locked = (cls: { prototype: object }) =>
      Object.getOwnPropertyNames(cls.prototype)
        .filter((name) => name !== 'constructor')
        .filter((name) =>
          Reflect.getMetadata(DEMO_LOCKED_ROUTE, (cls.prototype as Record<string, object>)[name]!),
        )
        .sort();
    expect(locked(PasswordController)).toEqual(['sendCode', 'set']);
    expect(locked(StaffController)).toEqual(['deactivate', 'setRoles']);
    expect(locked(GatewayAccountController)).toEqual(['disable', 'enable', 'save', 'test']);
  });
});
