import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SIGNUP_TOKEN_TTL_SEC } from '@jantrik/shared';
import { FORM_MAX_AGE_MS, FORM_MIN_FILL_MS } from '../admission/public/form-ticket.js';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.js';

/** The only `typ` a sign-up token has (SS-6a.2). */
export const SIGNUP_TOKEN_TYP = 'signup-phone';
/** Its audience: the sign-up, nothing else. */
export const SIGNUP_TOKEN_AUD = 'jantrik-signup';

interface SignupClaims {
  typ: typeof SIGNUP_TOKEN_TYP;
  aud: typeof SIGNUP_TOKEN_AUD;
  /** The proven phone (E.164). */
  sub: string;
  /** The token's own id: it signs a person in at most once (SS-6a.9). */
  jti: string;
  exp: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const key = (secret: string, info: string) =>
  Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), info, 32));

/**
 * The sign-up's keys (self-serve step 6a), each its own HKDF key so none verifies as another:
 *  - the sign-up token (SS-6a.2): the proven phone for 30 minutes, an HS256 token keyed by
 *    HKDF-SHA256(JWT_ACCESS_SECRET, "jantrik/signup-phone/v1"), `typ: signup-phone`, audience
 *    `jantrik-signup`, as the admission phone token (phone-token.ts). It is never an access token
 *    (another key, no `iss`, another `typ`), an admission token or a refresh token, and no other
 *    token is ever one;
 *  - the form ticket (SS-6a.3): admission's 15 s to 2 h window (form-ticket.ts) for the proven
 *    phone, keyed by "jantrik/signup-form-ticket/v1";
 *  - the phone's hash (SS-6a.6): HMAC-SHA256 with HKDF(OTP_PEPPER, "jantrik/signup-phone-hash/v1"),
 *    hex, what signup_requests keeps.
 */
@Injectable()
export class SignupTokens {
  private readonly tokenKey: Buffer;
  private readonly ticketKey: Buffer;
  private readonly hashKey: Buffer;

  constructor(
    config: ConfigService<Env, true>,
    private readonly clock: Clock,
  ) {
    const jwt = config.get('JWT_ACCESS_SECRET', { infer: true });
    this.tokenKey = key(jwt, 'jantrik/signup-phone/v1');
    this.ticketKey = key(jwt, 'jantrik/signup-form-ticket/v1');
    this.hashKey = key(config.get('OTP_PEPPER', { infer: true }), 'jantrik/signup-phone-hash/v1');
  }

  sign(phone: string): string {
    const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const claims: SignupClaims = {
      typ: SIGNUP_TOKEN_TYP,
      aud: SIGNUP_TOKEN_AUD,
      sub: phone,
      jti: randomBytes(16).toString('base64url'),
      exp: Math.floor(this.clock.now().getTime() / 1000) + SIGNUP_TOKEN_TTL_SEC,
    };
    const payload = b64(JSON.stringify(claims));
    return `${header}.${payload}.${this.mac(`${header}.${payload}`)}`;
  }

  /** The proven phone and the token's id, or null (bad, expired, another kind, not ours). */
  verify(token: string | undefined): { phone: string; jti: string } | null {
    if (!token || token.length > 1024) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts as [string, string, string];
    const expected = Buffer.from(this.mac(`${header}.${payload}`));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    let claims: Partial<SignupClaims>;
    try {
      const h = JSON.parse(Buffer.from(header, 'base64url').toString()) as { alg?: string };
      if (h.alg !== 'HS256') return null;
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Partial<SignupClaims>;
    } catch {
      return null;
    }
    if (
      claims.typ !== SIGNUP_TOKEN_TYP ||
      claims.aud !== SIGNUP_TOKEN_AUD ||
      typeof claims.sub !== 'string' ||
      typeof claims.jti !== 'string' ||
      typeof claims.exp !== 'number' ||
      claims.exp * 1000 <= this.clock.now().getTime()
    ) {
      return null;
    }
    return { phone: claims.sub, jti: claims.jti };
  }

  /** The form's ticket for a proven phone: `<issuedAt>.<mac>`. */
  ticket(phone: string): string {
    const t = String(this.clock.now().getTime());
    return `${t}.${this.ticketMac(phone, t)}`;
  }

  /** True when the ticket is ours, for this phone, and between 15 s and 2 h old. */
  checkTicket(phone: string, ticket: string | undefined): boolean {
    if (!ticket || ticket.length > 200) return false;
    const [t, sig] = ticket.split('.');
    if (!t || !sig || !/^\d{10,16}$/.test(t)) return false;
    const expected = Buffer.from(this.ticketMac(phone, t));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return false;
    const age = this.clock.now().getTime() - Number(t);
    return age >= FORM_MIN_FILL_MS && age <= FORM_MAX_AGE_MS;
  }

  /** What signup_requests keeps of the phone: 64 hex digits. */
  phoneHash(phone: string): string {
    return createHmac('sha256', this.hashKey).update(phone).digest('hex');
  }

  private mac(input: string): string {
    return createHmac('sha256', this.tokenKey).update(input).digest('base64url');
  }

  private ticketMac(phone: string, t: string): string {
    return createHmac('sha256', this.ticketKey).update(`${phone}:${t}`).digest('base64url');
  }
}
