import { Inject, Injectable } from '@nestjs/common';
import { signupStartingModules } from '@jantrik/db';
import {
  authClientSchema,
  LOCKABLE_MODULES,
  SIGNUP_TERMS_VERSION,
  SIGNUP_TOKEN_TTL_SEC,
  signupFormSchema,
  signupOtpSchema,
  signupVerifySchema,
  type AuthClient,
  type AuthResponse,
  type BillingOffer,
  type SignupMode,
  type SignupOptions,
  type SignupSubmitResponse,
  type SignupVerifyResponse,
  zeroModulePrices,
} from '@jantrik/shared';
import type { Redis } from 'ioredis';
import { TurnstileVerifier } from '../admission/public/turnstile.js';
import { AuthService } from '../auth/auth.service.js';
import { ownsAnInstitute } from '../auth/login-lookup.js';
import { OTP_TTL_SEC, OtpService } from '../auth/otp.service.js';
import type { SessionMeta } from '../auth/session.service.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { ShortMemo } from '../common/short-memo.js';
import { PlatformSystemService } from '../platform/platform-system.js';
import { SignupTermsGate } from '../platform/signup-terms-gate.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimiter } from '../redis/rate-limiter.service.js';
import { REDIS } from '../redis/redis.constants.js';
import {
  ABANDONING_FAILURES,
  failureCode,
  SignupSteps,
  type SignupFinished,
} from './signup-steps.js';
import { SignupTokens } from './signup-tokens.js';

/** Per address, before anything that costs (the database, Cloudflare, an SMS): SS-6a.3. */
const OPTIONS_PER_IP_PER_MIN = 60;
const OTP_PER_IP_PER_HOUR = 10;
const VERIFY_PER_IP_PER_15MIN = 30;
const SUBMIT_PER_IP_PER_HOUR = 10;
/**
 * The options, the same for everyone, are read from the database at most once in this many
 * milliseconds (review round 1, A5): a mode or a price changed shows within it.
 */
export const SIGNUP_OPTIONS_MEMO_MS = 5_000;

const closed = () =>
  apiError(403, 'SIGNUP_CLOSED', 'Sign-up is closed for now; ask Jantrik to set you up');
const signInInstead = () =>
  apiError(409, 'SIGNUP_SIGN_IN_INSTEAD', 'This phone already has an institute; sign in instead');
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What the submit answers: the controller sets the status and the cookie. */
export type SignupSubmitted =
  | { status: 201; client: AuthClient; auth: AuthResponse }
  | { status: 201; signIn: false; slug: string }
  | { status: 202; body: Extract<SignupSubmitResponse, { outcome: 'PENDING_APPROVAL' }> };

/**
 * Self-serve sign-up, the server side (self-serve step 6a; docs/plans/self-serve-saas.md → "Part
 * 2 as built: sign-up, the server side (6a)"). Three public routes, JSON only and refused from
 * other sites (app.setup.ts):
 *  - the code (SS-6a.1, SS-6a.3): any Bangladeshi mobile, after the address's limit, the mode and
 *    Turnstile; the phone's budgets spent only by a code that is sent;
 *  - the code's check: the mode (closed: no token; review round 1), then a sign-up token
 *    (SS-6a.2) and the form's ticket, or "sign in instead" for a phone that owns an institute;
 *  - the submit: the token, the mode, the honeypot and the ticket, Turnstile, the form, the owner
 *    check; then the request (platform_system_signup_open), its steps (SignupSteps), one try at a
 *    time per token, and the owner's sign-in (the token used once), or its place in the approval
 *    queue. The owner check passes over the institute of the phone's own unfinished sign-up
 *    (review round 1, A4), so a retry goes on with it. Only a person the sign-up made is signed
 *    in; one who had an account is sent to sign in as they always do (A3).
 * The database decides the mode, the caps, one trial per phone and the link names; nothing here
 * reads or writes signup_requests but through the platform's system functions.
 */
@Injectable()
export class SignupService {
  private readonly optionsMemo: ShortMemo<SignupOptions>;

  constructor(
    private readonly otp: OtpService,
    private readonly tokens: SignupTokens,
    private readonly turnstile: TurnstileVerifier,
    private readonly limiter: RateLimiter,
    private readonly system: PlatformSystemService,
    private readonly steps: SignupSteps,
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    clock: Clock,
    private readonly terms: SignupTermsGate,
  ) {
    this.optionsMemo = new ShortMemo(clock, SIGNUP_OPTIONS_MEMO_MS);
  }

  /**
   * The mode the public sign-up follows (SS-6c.12): CLOSED until the approved Terms are published
   * (SignupTermsGate), whatever the settings row says; then the row's. Every public step reads it
   * (the options, the code, its check and the submit). An admin's decisions on requests already
   * made (approve, reject, another trial) never read it.
   */
  private async mode(): Promise<SignupMode> {
    if (!this.terms.published()) return 'CLOSED';
    return this.system.signupMode();
  }

  /**
   * GET /public/signup/options (self-serve step 6b, SS-6b.1): whether sign-up takes requests (OPEN
   * or APPROVAL alike: the page never says which), the active institute types with their starting
   * sets (SS-17: the types' reference data, SS-6b.2), the list's prices and the packages on sale
   * (/billing's offer, without its version), and the Terms' version. Names no institute, phone or
   * cap. 60 a minute per address, before the database; then the answer of the last few seconds
   * (SIGNUP_OPTIONS_MEMO_MS), read again once they are up. No settings row (never in a working
   * install): closed, nothing priced (review round 1, A4).
   */
  async options(ip: string): Promise<SignupOptions> {
    await this.limiter.consume({
      key: `signup-options-ip:${ip}`,
      limit: OPTIONS_PER_IP_PER_MIN,
      windowSec: 60,
    });
    return this.optionsMemo.get(() => this.readOptions());
  }

  private async readOptions(): Promise<SignupOptions> {
    const [mode, offer, types] = await Promise.all([
      this.mode(),
      // The function answers NULL with no settings row (its type does not say so).
      this.system.billingOffer() as Promise<BillingOffer | null>,
      // Global reference data (no RLS): the app login reads it with no institute's context.
      this.prisma.client.instituteType.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
        select: { key: true, nameBn: true, nameEn: true },
      }),
    ]);
    return {
      open: mode !== 'CLOSED' && offer !== null,
      types: types.map((t) => {
        const starting = new Set<string>(signupStartingModules(t.key));
        return { ...t, startingModules: LOCKABLE_MODULES.filter((m) => starting.has(m)) };
      }),
      prices: offer
        ? {
            models: offer.models,
            minimumPaisa: offer.minimumPaisa,
            modulePrices: offer.modulePrices,
            // Each package as the form shows it: not the time of its last change.
            packages: offer.packages.map(({ id, nameBn, nameEn, modules, bands }) => ({
              id,
              nameBn,
              nameEn,
              modules,
              bands,
            })),
            onSale: offer.onSale,
          }
        : {
            models: 'MODULES',
            minimumPaisa: 0,
            modulePrices: zeroModulePrices(),
            packages: [],
            onSale: false,
          },
      termsVersion: SIGNUP_TERMS_VERSION,
    };
  }

  /** POST /public/signup/otp: 202 whether the phone is known or not. */
  async requestOtp(body: unknown, ip: string): Promise<{ expiresIn: number }> {
    await this.limiter.consume({
      key: `signup-otp-ip:${ip}`,
      limit: OTP_PER_IP_PER_HOUR,
      windowSec: 3600,
    });
    const parsed = signupOtpSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw apiError(400, 'PHONE_INVALID', 'Invalid Bangladeshi mobile number');
    }
    if ((await this.mode()) === 'CLOSED') throw closed();
    await this.passTurnstile(parsed.data.turnstileToken, ip, 'signup-otp');
    await this.otp.requestSignup(parsed.data.phone, parsed.data.locale);
    return { expiresIn: OTP_TTL_SEC };
  }

  /** POST /public/signup/otp/verify: the sign-up token and the form's ticket. */
  async verifyOtp(body: unknown, ip: string): Promise<SignupVerifyResponse> {
    await this.limiter.consume({
      key: `signup-verify-ip:${ip}`,
      limit: VERIFY_PER_IP_PER_15MIN,
      windowSec: 900,
    });
    const parsed = signupVerifySchema.safeParse(body ?? {});
    // Closed: no token, as no code (review round 1); the code is not spent.
    if ((await this.mode()) === 'CLOSED') throw closed();
    if (!parsed.success || !(await this.otp.verifySignup(parsed.data.phone, parsed.data.code))) {
      throw apiError(422, 'SIGNUP_CODE_INVALID', 'The code is not right');
    }
    const { phone } = parsed.data;
    if (await this.ownsAnotherInstitute(phone)) throw signInInstead();
    return {
      signupToken: this.tokens.sign(phone),
      expiresIn: SIGNUP_TOKEN_TTL_SEC,
      formTicket: this.tokens.ticket(phone),
    };
  }

  /** POST /public/signup/submit. */
  async submit(
    token: string | undefined,
    body: unknown,
    ip: string,
    meta: SessionMeta,
  ): Promise<SignupSubmitted> {
    await this.limiter.consume({
      key: `signup-submit-ip:${ip}`,
      limit: SUBMIT_PER_IP_PER_HOUR,
      windowSec: 3600,
    });
    const proven = this.tokens.verify(token);
    if (!proven) throw apiError(401, 'SIGNUP_TOKEN_INVALID', 'Verify the phone again');
    const { phone } = proven;
    if ((await this.mode()) === 'CLOSED') throw closed();
    const raw = isRecord(body) ? body : {};
    const { website, formTicket, turnstileToken, client, locale, ...fields } = raw;
    // A filled honeypot, or a form sent too soon or too late: one vague answer (admission's).
    if (
      (website !== undefined && (typeof website !== 'string' || website.trim() !== '')) ||
      !this.tokens.checkTicket(phone, typeof formTicket === 'string' ? formTicket : undefined)
    ) {
      throw apiError(422, 'SIGNUP_REJECTED', 'The sign-up could not be accepted; try again');
    }
    await this.passTurnstile(turnstileToken, ip, 'signup-submit');
    const form = signupFormSchema.safeParse(fields);
    const as = authClientSchema.safeParse(client ?? 'web');
    if (!form.success || !as.success) {
      throw apiError(422, 'SIGNUP_INVALID', 'Check the form', {
        errors: [
          ...(form.success
            ? []
            : form.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))),
          ...(as.success ? [] : [{ path: 'client', message: 'web or mobile' }]),
        ],
      });
    }
    // One self-serve trial per phone (SS-6a.13): a phone that owns an institute signs in; its own
    // unfinished sign-up's institute aside (A4).
    if (await this.ownsAnotherInstitute(phone)) throw signInInstead();
    const f = form.data;
    const opened = await this.system.openSignup({
      phone,
      phoneHash: this.tokens.phoneHash(phone),
      ip,
      locale: locale === 'en' ? 'en' : 'bn',
      ownerName: f.ownerName,
      instituteNameBn: f.instituteNameBn,
      instituteNameEn: f.instituteNameEn,
      instituteTypeKey: f.instituteTypeKey,
      slug: f.slug,
      modules: f.modules,
      studentCount: f.studentCount,
      termsVersion: f.termsVersion,
    });
    switch (opened.outcome) {
      case 'CLOSED':
        throw closed();
      case 'SIGN_IN_INSTEAD':
        throw signInInstead();
      case 'PENDING':
        return { status: 202, body: { outcome: 'PENDING_APPROVAL' } };
      case 'UNKNOWN_INSTITUTE_TYPE':
        throw apiError(422, 'UNKNOWN_INSTITUTE_TYPE', 'Unknown institute type', {
          field: 'instituteTypeKey',
        });
      case 'SLUG_TAKEN':
        throw apiError(409, 'SLUG_TAKEN', 'Another institute already uses this name in links', {
          field: 'slug',
        });
      case 'CREATE':
      case 'RESUME':
        break;
    }
    // The token goes through the steps once at a time, and signs a person in once (SS-6a.9):
    // claimed before the steps, so submits at once with one token run them once (A-M8); freed
    // when they fail, so a retry with it goes on (the claim lasts as long as the token).
    const used = `signup-token-used:${proven.jti}`;
    if ((await this.redis.set(used, '1', 'EX', SIGNUP_TOKEN_TTL_SEC, 'NX')) !== 'OK') {
      throw apiError(401, 'SIGNUP_TOKEN_INVALID', 'Verify the phone again');
    }
    let done: SignupFinished;
    try {
      done = await this.steps.finish(opened.request);
    } catch (error) {
      await this.redis.del(used).catch(() => undefined);
      // The link name taken, or the type gone, meanwhile: the request is abandoned; the person
      // may send the form again with another.
      if (ABANDONING_FAILURES.has(failureCode(error))) throw error;
      // Saved and counted: a retry with the same token goes on from where it stopped, and the
      // nightly job finishes it otherwise.
      throw apiError(503, 'SIGNUP_UNFINISHED', 'Your sign-up is saved; try again in a minute');
    }
    // A person who had an account signs in as they always do (A3): no session here.
    if (!done.userCreated) return { status: 201, signIn: false, slug: opened.request.slug };
    const auth = await this.auth.loginAfterSignup(phone, done.tenantId, as.data, meta);
    return { status: 201, client: as.data, auth };
  }

  /**
   * "Sign in instead": an institute the phone owns, its own unfinished sign-up's aside (A4), and
   * those of its requests a platform admin released for another trial (SS-6c.7).
   */
  private async ownsAnotherInstitute(phone: string): Promise<boolean> {
    const hash = this.tokens.phoneHash(phone);
    const own = await this.system.signupResumable(hash);
    const released = await this.system.signupReleased(hash);
    return ownsAnInstitute(this.prisma.client, phone, own ? [own, ...released] : released);
  }

  private async passTurnstile(token: unknown, ip: string, action: string): Promise<void> {
    const verdict = await this.turnstile.verify(typeof token === 'string' ? token : '', ip, action);
    if (verdict === 'FAIL') throw apiError(403, 'TURNSTILE_FAILED', 'The check did not pass');
    if (verdict === 'UNAVAILABLE') {
      throw apiError(503, 'TURNSTILE_UNAVAILABLE', 'The check is unavailable; try again soon');
    }
  }
}
