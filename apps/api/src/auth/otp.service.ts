import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { signupCodeSmsText, type UiLocale } from '@jantrik/shared';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { REDIS } from '../redis/redis.constants.js';
import { SmsService } from '../sms/sms.service.js';
import { findUserForLogin, type LoginUser } from './login-lookup.js';

export const OTP_TTL_SEC = 5 * 60;
export const OTP_MAX_ATTEMPTS = 5;

/**
 * What a code is for. A login code signs in; a password code (sprint 1 P1) lets a signed-in staff
 * member set their password; a sign-up code (self-serve step 6a, SS-6a.1) proves a phone for the
 * sign-up form. Each has its own key and its own MAC input, so none can be used for another.
 */
export type OtpPurpose = 'login' | 'password' | 'signup';

/** The login code keeps its original key; every other purpose has its name in its key. */
const codeKey = (phone: string, purpose: OtpPurpose) =>
  purpose === 'login' ? `otp:${phone}` : `otp:${purpose}:${phone}`;
const attemptsKey = (phone: string, purpose: OtpPurpose) => `${codeKey(phone, purpose)}:attempts`;
/** One code per purpose per cooldown; the 15-minute and daily SMS caps are the phone's, shared. */
const cooldownKey = (phone: string, purpose: OtpPurpose) =>
  purpose === 'login' ? `otp-phone-cooldown:${phone}` : `otp-${purpose}-cooldown:${phone}`;

const SMS_TEXT: Record<'login' | 'password', Record<'bn' | 'en', (code: string) => string>> = {
  login: {
    bn: (code) => `আপনার জান্ত্রিক কোড: ${code}। ৫ মিনিটের মধ্যে ব্যবহার করুন। কাউকে জানাবেন না।`,
    en: (code) => `Your Jantrik code is ${code}. It expires in 5 minutes. Do not share it.`,
  },
  password: {
    bn: (code) =>
      `আপনার জান্ত্রিক পাসওয়ার্ড সেট করার কোড: ${code}। ৫ মিনিটের মধ্যে ব্যবহার করুন। কাউকে জানাবেন না।`,
    en: (code) =>
      `Your Jantrik code to set your password is ${code}. It expires in 5 minutes. Do not share it.`,
  },
};

/**
 * Phone OTP. Codes live only in Redis as HMAC-SHA256(OTP_PEPPER, phone:code) — a plain hash of
 * a 6-digit code could be reversed offline in seconds.
 */
@Injectable()
export class OtpService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    private readonly sms: SmsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Send a code if the phone belongs to a user. The rate limits are applied BEFORE the lookup
   * and the caller always gets the same response, so this cannot be used to discover accounts.
   * Login and password codes share the phone's SMS caps (each has its own cooldown).
   */
  async request(phone: string, ip: string, purpose: 'login' | 'password' = 'login'): Promise<void> {
    const cfg = (key: keyof Env) => this.config.get(key, { infer: true }) as number;
    await this.limiter.consume(
      { key: `otp-ip:${ip}`, limit: cfg('OTP_REQUEST_PER_IP_PER_HOUR'), windowSec: 3600 },
      {
        key: cooldownKey(phone, purpose),
        limit: 1,
        windowSec: cfg('OTP_PER_PHONE_COOLDOWN_SEC'),
      },
      { key: `otp-phone-15m:${phone}`, limit: cfg('OTP_PER_PHONE_PER_15MIN'), windowSec: 900 },
      // SMS costs money: hard daily cap per phone.
      { key: `otp-phone-day:${phone}`, limit: cfg('OTP_PER_PHONE_PER_DAY'), windowSec: 86_400 },
    );

    const user = await findUserForLogin(this.prisma.client, { phone });
    if (!user) return; // same response, no SMS

    const code = await this.store(phone, purpose);
    await this.sms.send(phone, SMS_TEXT[purpose][user.locale](code));
  }

  /**
   * A sign-up code (self-serve step 6a, SS-6a.1) to any Bangladeshi mobile: the person may have no
   * account yet. The sign-up route has run its per-address limit, the mode and Turnstile first.
   * The phone's budgets, this purpose's cooldown (one a minute) and the 15-minute and daily caps
   * it shares with the login and password codes, are spent only by a code that is sent: all of
   * them or none (429 with Retry-After), as admission's.
   */
  async requestSignup(phone: string, locale: UiLocale): Promise<void> {
    const cfg = (key: keyof Env) => this.config.get(key, { infer: true }) as number;
    await this.limiter.consumeIfAllowed(
      {
        key: cooldownKey(phone, 'signup'),
        limit: 1,
        windowSec: cfg('OTP_PER_PHONE_COOLDOWN_SEC'),
      },
      { key: `otp-phone-15m:${phone}`, limit: cfg('OTP_PER_PHONE_PER_15MIN'), windowSec: 900 },
      { key: `otp-phone-day:${phone}`, limit: cfg('OTP_PER_PHONE_PER_DAY'), windowSec: 86_400 },
    );
    const code = await this.store(phone, 'signup');
    // Its log row keeps the phone masked (review round 1 of 6a): anyone may ask for one.
    await this.sms.send(phone, signupCodeSmsText(code, locale), 'OTP', { maskLog: true });
  }

  /** The user for a correct code, or undefined. Every failure looks the same to the caller. */
  async verify(
    phone: string,
    code: string,
    ip: string,
    purpose: 'login' | 'password' = 'login',
  ): Promise<LoginUser | undefined> {
    await this.limiter.consume({
      key: `login-ip:${ip}`,
      limit: this.config.get('LOGIN_PER_IP_PER_15MIN', { infer: true }),
      windowSec: 900,
    });
    if (!(await this.check(phone, code, purpose))) return undefined;
    return findUserForLogin(this.prisma.client, { phone });
  }

  /**
   * True once for a correct sign-up code (SS-6a.1); it signs nobody in: the sign-up route turns
   * it into a sign-up token. The route counts the address's attempts before.
   */
  verifySignup(phone: string, code: string): Promise<boolean> {
    return this.check(phone, code, 'signup');
  }

  /** A new code for the phone and purpose: its MAC stored for 5 minutes, its attempts reset. */
  private async store(phone: string, purpose: OtpPurpose): Promise<string> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.redis
      .multi()
      .set(codeKey(phone, purpose), this.hmac(phone, code, purpose), 'EX', OTP_TTL_SEC)
      .del(attemptsKey(phone, purpose))
      .exec();
    return code;
  }

  /** The code's check: 5 attempts, a constant-time compare, single use. */
  private async check(phone: string, code: string, purpose: OtpPurpose): Promise<boolean> {
    const stored = await this.redis.get(codeKey(phone, purpose));
    if (!stored) return false;

    // Count the attempt first (atomic), so parallel guesses cannot exceed the limit.
    const attempts = await this.redis.incr(attemptsKey(phone, purpose));
    if (attempts === 1) await this.redis.expire(attemptsKey(phone, purpose), OTP_TTL_SEC);
    if (attempts > OTP_MAX_ATTEMPTS) {
      await this.burn(phone, purpose);
      return false;
    }

    const expected = Buffer.from(stored, 'hex');
    const actual = Buffer.from(this.hmac(phone, code, purpose), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      if (attempts >= OTP_MAX_ATTEMPTS) await this.burn(phone, purpose);
      return false;
    }

    // Single use, also when two requests race with the same code: only the one that deletes it
    // gets through.
    if ((await this.redis.del(codeKey(phone, purpose))) !== 1) return false;
    await this.redis.del(attemptsKey(phone, purpose));
    return true;
  }

  private burn(phone: string, purpose: OtpPurpose): Promise<unknown> {
    return this.redis.del(codeKey(phone, purpose), attemptsKey(phone, purpose));
  }

  /**
   * The purpose is part of the MAC (the login code keeps its original input): a sign-up code's is
   * `signup:<phone>:<code>`, so a code stored for one purpose never verifies as another's.
   */
  private hmac(phone: string, code: string, purpose: OtpPurpose): string {
    const input = purpose === 'login' ? `${phone}:${code}` : `${purpose}:${phone}:${code}`;
    return createHmac('sha256', this.config.get('OTP_PEPPER', { infer: true }))
      .update(input)
      .digest('hex');
  }
}
