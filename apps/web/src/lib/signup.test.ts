import type { AuthResponse } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { startReducer, submitAnswer, signupProblem, type StartState } from './signup';

// The /start pages (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built: the
// /start pages (6b)"): the steps, and the answers and failures of 6a's routes. The form's own
// rules are signup-form.test.ts's.

const apiError = (status: number, code: string, body: object = {}, retryAfter?: number) =>
  new ApiError(status, code, 'message', retryAfter, { code, ...body });

describe('the steps', () => {
  const start: StartState = { step: { step: 'phone' }, notice: null };

  it('phone → code → form, the token kept in the state with its end', () => {
    const coded = startReducer(start, { type: 'codeSent', phone: '+8801712345678' });
    expect(coded.step).toEqual({ step: 'code', phone: '+8801712345678' });
    const form = startReducer(coded, {
      type: 'verified',
      signupToken: 'tok',
      formTicket: 'tick',
      expiresIn: 1800,
      now: 1_000,
    });
    expect(form.step).toEqual({
      step: 'form',
      phone: '+8801712345678',
      token: 'tok',
      ticket: 'tick',
      expiresAt: 1_801_000,
    });
    expect(form.notice).toBeNull();
  });

  it('another number goes back to the phone step', () => {
    const coded = startReducer(start, { type: 'codeSent', phone: '+8801712345678' });
    expect(startReducer(coded, { type: 'changePhone' }).step).toEqual({ step: 'phone' });
  });

  it('an expired token: back to the phone step, saying so', () => {
    const form: StartState = {
      step: { step: 'form', phone: '+8801712345678', token: 't', ticket: 'k', expiresAt: 5 },
      notice: null,
    };
    expect(startReducer(form, { type: 'expired' })).toEqual({
      step: { step: 'phone' },
      notice: 'expired',
    });
  });

  it('a resume: an unfinished sign-up keeps the step and its token, saying it is saved', () => {
    const step = {
      step: 'form' as const,
      phone: '+8801712345678',
      token: 't',
      ticket: 'k',
      expiresAt: 9,
    };
    const saved = startReducer({ step, notice: null }, { type: 'unfinished' });
    expect(saved).toEqual({ step, notice: 'unfinished' });
    // The next code or a new token clears the notice.
    expect(
      startReducer(saved, {
        type: 'verified',
        signupToken: 'u',
        formTicket: 'l',
        expiresIn: 1800,
        now: 0,
      }).notice,
    ).toBeNull();
  });

  it('an end replaces the step', () => {
    expect(startReducer(start, { type: 'end', end: 'closed' }).step).toEqual({
      step: 'end',
      end: 'closed',
    });
  });
});

describe('the answers of the submit', () => {
  it('CREATED: signed in, to the setup wizard', () => {
    const session = { accessToken: 'a' } as unknown as AuthResponse;
    expect(submitAnswer({ outcome: 'CREATED', next: '/setup/welcome', ...session })).toEqual({
      kind: 'created',
      next: '/setup/welcome',
    });
  });

  it('CREATED_SIGN_IN and waiting for approval end the flow', () => {
    expect(
      submitAnswer({ outcome: 'CREATED_SIGN_IN', next: '/login', tenant: { slug: 'x' } }),
    ).toEqual({ kind: 'end', end: 'createdSignIn' });
    expect(submitAnswer({ outcome: 'PENDING_APPROVAL' })).toEqual({ kind: 'end', end: 'pending' });
  });
});

describe('the failures of every step', () => {
  it('closed, and sign in instead, end the flow', () => {
    expect(signupProblem(apiError(403, 'SIGNUP_CLOSED'))).toEqual({ kind: 'end', end: 'closed' });
    expect(signupProblem(apiError(409, 'SIGNUP_SIGN_IN_INSTEAD'))).toEqual({
      kind: 'end',
      end: 'signInInstead',
    });
  });

  it('a link name taken, a type gone and the form’s own refusals land on their fields', () => {
    expect(signupProblem(apiError(409, 'SLUG_TAKEN', { field: 'slug' }))).toEqual({
      kind: 'fields',
      fields: { slug: 'taken' },
    });
    expect(signupProblem(apiError(422, 'UNKNOWN_INSTITUTE_TYPE'))).toEqual({
      kind: 'fields',
      fields: { kind: 'unknown' },
    });
    expect(
      signupProblem(
        apiError(422, 'SIGNUP_INVALID', {
          errors: [
            { path: 'ownerName', message: 'x' },
            { path: 'instituteNameBn', message: 'x' },
            { path: 'instituteNameEn', message: 'x' },
            { path: 'instituteTypeKey', message: 'x' },
            { path: 'slug', message: 'x' },
            { path: 'modules.0', message: 'x' },
            { path: 'studentCount', message: 'x' },
            { path: 'termsVersion', message: 'x' },
          ],
        }),
      ),
    ).toEqual({
      kind: 'fields',
      fields: {
        ownerName: 'invalid',
        nameBn: 'invalid',
        nameEn: 'invalid',
        kind: 'invalid',
        slug: 'invalid',
        modules: 'invalid',
        students: 'invalid',
        terms: 'changed',
      },
    });
    // A refusal on no field of the form is the generic one.
    expect(
      signupProblem(
        apiError(422, 'SIGNUP_INVALID', { errors: [{ path: 'client', message: 'x' }] }),
      ),
    ).toEqual({ kind: 'generic' });
  });

  it('an expired token, a saved sign-up, the robot check, the honeypot and the code', () => {
    expect(signupProblem(apiError(401, 'SIGNUP_TOKEN_INVALID'))).toEqual({ kind: 'expired' });
    expect(signupProblem(apiError(503, 'SIGNUP_UNFINISHED'))).toEqual({ kind: 'unfinished' });
    expect(signupProblem(apiError(403, 'TURNSTILE_FAILED'))).toEqual({ kind: 'robotFailed' });
    expect(signupProblem(apiError(503, 'TURNSTILE_UNAVAILABLE'))).toEqual({ kind: 'robotDown' });
    expect(signupProblem(apiError(422, 'SIGNUP_REJECTED'))).toEqual({ kind: 'rejected' });
    expect(signupProblem(apiError(422, 'SIGNUP_CODE_INVALID'))).toEqual({ kind: 'wrongCode' });
    expect(signupProblem(apiError(400, 'PHONE_INVALID'))).toEqual({ kind: 'phoneInvalid' });
  });

  it('the limits wait as long as the API says (60 s when it does not)', () => {
    expect(signupProblem(apiError(429, 'RATE_LIMITED', {}, 42))).toEqual({
      kind: 'rateLimited',
      retryAfter: 42,
    });
    expect(signupProblem(apiError(429, 'RATE_LIMITED'))).toEqual({
      kind: 'rateLimited',
      retryAfter: 60,
    });
  });

  it('no connection, or anything else, is the generic one', () => {
    expect(signupProblem(new NetworkError())).toEqual({ kind: 'network' });
    expect(signupProblem(apiError(500, 'INTERNAL'))).toEqual({ kind: 'generic' });
    expect(signupProblem(new Error('x'))).toEqual({ kind: 'generic' });
  });
});
