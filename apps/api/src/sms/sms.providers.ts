import { Logger } from '@nestjs/common';
import {
  DEMO_INBOX_MAX,
  DEMO_INBOX_MINUTES,
  isDemoSeedPhone,
  type DemoInboxMessage,
} from '@jantrik/shared';
import type { Redis } from 'ioredis';

/** Sends one SMS. The real Bangladeshi gateway implementation comes later. */
export interface SmsProvider {
  send(to: string, text: string): Promise<void>;
}

export const SMS_PROVIDER = Symbol('SMS_PROVIDER');

/**
 * Development only: prints messages (including OTP codes) to the API log. This is the ONLY
 * place an OTP may be logged; it refuses to run in production.
 */
export class ConsoleSmsProvider implements SmsProvider {
  private readonly logger = new Logger('DevSms');

  constructor(nodeEnv: string) {
    if (nodeEnv === 'production') {
      throw new Error('ConsoleSmsProvider must not be used in production');
    }
  }

  async send(to: string, text: string): Promise<void> {
    this.logger.log(`[dev SMS to ${to}] ${text}`);
  }
}

/** Tests only: keeps messages in memory so tests can read the OTP. */
export class MemorySmsProvider implements SmsProvider {
  readonly messages: { to: string; text: string }[] = [];

  constructor(nodeEnv: string) {
    if (nodeEnv !== 'test') {
      throw new Error('MemorySmsProvider is for tests only');
    }
  }

  async send(to: string, text: string): Promise<void> {
    this.messages.push({ to, text });
  }

  sentTo(to: string): string[] {
    return this.messages.filter((m) => m.to === to).map((m) => m.text);
  }
}

/**
 * No SMS gateway yet (`SMS_PROVIDER=none`, production until the real one is built): every send
 * fails, so the job is retried and then recorded as FAILED like any gateway error. Nothing is sent,
 * kept or printed.
 */
export class NoSmsProvider implements SmsProvider {
  async send(): Promise<void> {
    throw new Error('no SMS gateway is configured (SMS_PROVIDER=none)');
  }
}

/**
 * End-to-end tests only: pushes each message to the Redis list `sms:outbox:<phone>` (1 h TTL),
 * where Playwright reads the OTP. Refuses to run in production.
 */
export class RedisOutboxSmsProvider implements SmsProvider {
  constructor(
    private readonly redis: Pick<Redis, 'rpush' | 'expire'>,
    nodeEnv: string,
  ) {
    if (nodeEnv === 'production') {
      throw new Error('RedisOutboxSmsProvider must not be used in production');
    }
  }

  async send(to: string, text: string): Promise<void> {
    const key = `sms:outbox:${to}`;
    await this.redis.rpush(key, text);
    await this.redis.expire(key, 3600);
  }
}

/** The demo inbox's Redis list, newest first. */
export const DEMO_INBOX_KEY = 'demo:inbox';

/**
 * The demo server only (`SMS_PROVIDER=demo-inbox` with `JANTRIK_DEMO`, docs/deploy-demo.md):
 * nothing is sent. A message to one of the seed's phones is kept in the Redis list `demo:inbox`
 * (the newest 200, for 15 minutes) for the demo's public inbox page, codes included: on the demo
 * every such person is a seeded one whose staff password is public anyway. A message to any other
 * number fails like `none` (retried, then recorded as failed), so a real number a visitor types
 * is never shown.
 */
export class DemoInboxSmsProvider implements SmsProvider {
  constructor(
    private readonly redis: Pick<Redis, 'multi'>,
    demo: boolean,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!demo) {
      throw new Error('DemoInboxSmsProvider is for the demo server only (JANTRIK_DEMO=true)');
    }
  }

  async send(to: string, text: string): Promise<void> {
    if (!isDemoSeedPhone(to)) {
      throw new Error("the demo inbox keeps messages to the seed's phones only: nothing is sent");
    }
    const message: DemoInboxMessage = { to, text, at: this.now().toISOString() };
    await this.redis
      .multi()
      .lpush(DEMO_INBOX_KEY, JSON.stringify(message))
      .ltrim(DEMO_INBOX_KEY, 0, DEMO_INBOX_MAX - 1)
      .expire(DEMO_INBOX_KEY, DEMO_INBOX_MINUTES * 60)
      .exec();
  }
}

/** The demo inbox's messages of the last 15 minutes, newest first; one phone's when given. */
export async function readDemoInbox(
  redis: Pick<Redis, 'lrange'>,
  now: Date,
  phone?: string,
): Promise<DemoInboxMessage[]> {
  const since = now.getTime() - DEMO_INBOX_MINUTES * 60_000;
  const out: DemoInboxMessage[] = [];
  for (const raw of await redis.lrange(DEMO_INBOX_KEY, 0, DEMO_INBOX_MAX - 1)) {
    let m: DemoInboxMessage;
    try {
      m = JSON.parse(raw) as DemoInboxMessage;
    } catch {
      continue;
    }
    if (typeof m.to !== 'string' || typeof m.text !== 'string' || typeof m.at !== 'string')
      continue;
    if (!(Date.parse(m.at) >= since)) continue;
    if (phone !== undefined && m.to !== phone) continue;
    // Only the seed's phones are ever written; checked again on the way out.
    if (!isDemoSeedPhone(m.to)) continue;
    out.push({ to: m.to, text: m.text, at: m.at });
  }
  return out;
}
