import { createHmac, hkdfSync } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { PhoneTokens } from '../admission/public/phone-token.js';
import { FormTickets } from '../admission/public/form-ticket.js';
import { TokenService } from '../auth/token.service.js';
import { Clock } from '../common/clock.js';
import type { Env } from '../config/env.js';
import { SIGNUP_TOKEN_AUD, SIGNUP_TOKEN_TYP, SignupTokens } from './signup-tokens.js';

// Self-serve step 6a (SS-6a.2, SS-6a.3, SS-6a.6): the sign-up token, the form's ticket and the
// phone's hash. A sign-up token is never an access, admission or refresh token, and no other
// token is ever a sign-up token.

const SECRET = 'unit-test-access-secret-0123456789abcdefghij';
const PEPPER = 'unit-test-otp-pepper-0123456789abcdefghijkl';
const PHONE = '+8801712345678';

class At extends Clock {
  constructor(private t: number) {
    super();
  }
  override now() {
    return new Date(this.t);
  }
  advance(ms: number) {
    this.t += ms;
  }
}

const config = {
  get: (key: keyof Env) =>
    ({ JWT_ACCESS_SECRET: SECRET, OTP_PEPPER: PEPPER, JWT_ACCESS_TTL_SEC: 900 })[key as string],
} as unknown as ConfigService<Env, true>;

const b64 = (v: object | string) =>
  Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
/** A token signed with the sign-up key, with these claims (what only the server could make). */
const forge = (claims: object) => {
  const key = Buffer.from(
    hkdfSync('sha256', SECRET, Buffer.alloc(0), 'jantrik/signup-phone/v1', 32),
  );
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}`;
  return `${head}.${createHmac('sha256', key).update(head).digest('base64url')}`;
};

describe('SignupTokens', () => {
  const clock = new At(Date.parse('2027-01-01T06:00:00Z'));
  const tokens = new SignupTokens(config, clock);
  const exp = () => Math.floor(clock.now().getTime() / 1000) + 600;

  it('a token proves its phone for 30 minutes, each with its own id', () => {
    const t = tokens.sign(PHONE);
    const seen = tokens.verify(t);
    expect(seen).toEqual({ phone: PHONE, jti: expect.stringMatching(/^[\w-]{22}$/) });
    expect(tokens.verify(tokens.sign(PHONE))!.jti).not.toBe(seen!.jti);
    const later = new SignupTokens(config, new At(clock.now().getTime() + 30 * 60_000));
    expect(later.verify(t)).toBeNull();
    expect(tokens.verify(`${t}x`)).toBeNull();
    expect(tokens.verify(undefined)).toBeNull();
  });

  it('only `typ: signup-phone` for the sign-up: our key with any other typ or audience is refused', () => {
    const good = { typ: SIGNUP_TOKEN_TYP, aud: SIGNUP_TOKEN_AUD, sub: PHONE, jti: 'j', exp: exp() };
    expect(tokens.verify(forge(good))).toEqual({ phone: PHONE, jti: 'j' });
    for (const typ of ['admission-phone', 'admission-status', 'access', 'refresh', undefined]) {
      expect(tokens.verify(forge({ ...good, typ })), String(typ)).toBeNull();
    }
    expect(tokens.verify(forge({ ...good, aud: 'jantrik' }))).toBeNull();
    expect(tokens.verify(forge({ ...good, jti: undefined }))).toBeNull();
  });

  it('no other token is a sign-up token: an access token, an admission phone token, a refresh token', async () => {
    const access = await new TokenService(new JwtService({ secret: SECRET })).signAccess({
      userId: 'u',
      sessionId: 's',
    });
    expect(tokens.verify(access)).toBeNull();
    const phones = new PhoneTokens(config, clock);
    expect(
      tokens.verify(phones.sign('0190e000-0000-7000-8000-000000000001', PHONE, 'form')),
    ).toBeNull();
    // A refresh token is an opaque random string, not a signed token.
    expect(tokens.verify('a'.repeat(43))).toBeNull();
  });

  it('a sign-up token is no other token: not an access token, not an admission phone token', async () => {
    const signup = tokens.sign(PHONE);
    const access = new TokenService(new JwtService({ secret: SECRET }));
    await expect(access.verifyAccess(signup)).resolves.toBeNull();
    const phones = new PhoneTokens(config, clock);
    expect(phones.valid(signup, 'form')).toBe(false);
    expect(phones.valid(signup, 'status')).toBe(false);
  });

  it("the form's ticket: this phone's, 15 s to 2 h old, never admission's", () => {
    const t = new At(Date.parse('2027-01-01T06:00:00Z'));
    const own = new SignupTokens(config, t);
    const ticket = own.ticket(PHONE);
    expect(own.checkTicket(PHONE, ticket)).toBe(false); // too soon
    t.advance(15_000);
    expect(own.checkTicket(PHONE, ticket)).toBe(true);
    expect(own.checkTicket('+8801812345678', ticket)).toBe(false);
    expect(new FormTickets(config, t).check(`signup:${PHONE}`, ticket)).toBe(false);
    expect(own.checkTicket(PHONE, new FormTickets(config, t).issue(PHONE))).toBe(false);
    t.advance(2 * 3600_000);
    expect(own.checkTicket(PHONE, ticket)).toBe(false); // too old
  });

  it("the phone's hash: 64 hex digits, the same for one phone, keyed (not a plain hash)", () => {
    const h = tokens.phoneHash(PHONE);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(tokens.phoneHash(PHONE)).toBe(h);
    expect(tokens.phoneHash('+8801812345678')).not.toBe(h);
    expect(h).not.toBe(createHmac('sha256', PEPPER).update(PHONE).digest('hex'));
  });
});
