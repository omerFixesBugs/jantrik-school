import {
  billingMonthly,
  zeroModulePrices,
  type AuthResponse,
  type SignupOptions,
} from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError, NetworkError } from '@/lib/api/errors';
import {
  emptyStart,
  initialValues,
  localProblems,
  nameEnChanged,
  slugChanged,
  startEstimate,
  startReducer,
  startingModulesFor,
  studentsOf,
  submitAnswer,
  submitBody,
  signupProblem,
  tickModule,
  typePicked,
  type StartState,
  type StartValues,
} from './signup';

// The /start pages (self-serve step 6b, docs/plans/self-serve-saas.md → "Part 2 as built: the
// /start pages (6b)"): the steps, the answers and failures of 6a's routes, the type's starting
// set, the link name and the estimate. The types here are made up: real keys are data, never code.

const options = (over: Partial<SignupOptions['prices']> = {}): SignupOptions => ({
  open: true,
  types: [
    { key: 'TYPE_A', nameBn: 'ক', nameEn: 'A', startingModules: ['ATTENDANCE', 'FEES'] },
    {
      key: 'TYPE_B',
      nameBn: 'খ',
      nameEn: 'B',
      startingModules: ['ATTENDANCE', 'HIFZ', 'BOARDING'],
    },
  ],
  prices: {
    models: 'BOTH',
    minimumPaisa: 0,
    modulePrices: zeroModulePrices(),
    packages: [],
    onSale: false,
    ...over,
  },
  termsVersion: '2027-01-01',
});

const filled = (over: Partial<StartValues> = {}): StartValues => ({
  ...emptyStart(),
  ownerName: 'Rahima Khatun',
  nameBn: 'আলোর পথ স্কুল',
  nameEn: 'Alor Poth School',
  kind: 'TYPE_A',
  slug: 'alor-poth-school',
  modules: ['ATTENDANCE', 'FEES'],
  terms: true,
  ...over,
});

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

describe('the type’s starting set (SS-17, SS-6b.3)', () => {
  it('each type’s own set; none for a type not offered', () => {
    expect(startingModulesFor(options(), 'TYPE_A')).toEqual(['ATTENDANCE', 'FEES']);
    expect(startingModulesFor(options(), 'TYPE_B')).toEqual(['ATTENDANCE', 'HIFZ', 'BOARDING']);
    expect(startingModulesFor(options(), 'NONE')).toEqual([]);
  });

  it('a type picked ticks its set until a module is ticked by hand', () => {
    const a = typePicked(emptyStart(), options(), 'TYPE_A');
    expect(a).toMatchObject({ kind: 'TYPE_A', modules: ['ATTENDANCE', 'FEES'] });
    const b = typePicked(a, options(), 'TYPE_B');
    expect(b.modules).toEqual(['ATTENDANCE', 'HIFZ', 'BOARDING']);
    // Ticked by hand: kept, in the modules' order, whatever the type after.
    const mine = tickModule(tickModule(b, 'EXAMS', true), 'HIFZ', false);
    expect(mine.modules).toEqual(['ATTENDANCE', 'EXAMS', 'BOARDING']);
    expect(typePicked(mine, options(), 'TYPE_A').modules).toEqual([
      'ATTENDANCE',
      'EXAMS',
      'BOARDING',
    ]);
  });

  it('?type= picks an offered type only', () => {
    expect(initialValues(options(), 'TYPE_B')).toMatchObject({
      kind: 'TYPE_B',
      modules: ['ATTENDANCE', 'HIFZ', 'BOARDING'],
    });
    expect(initialValues(options(), 'NOPE')).toMatchObject({ kind: '', modules: [] });
    expect(initialValues(options(), null)).toEqual(emptyStart());
  });
});

describe('the link name (SS-6b.5)', () => {
  it('follows the English name until edited by hand; cleared, it follows again', () => {
    const a = nameEnChanged(emptyStart(), 'Alor Poth School');
    expect(a.slug).toBe('alor-poth-school');
    const b = slugChanged(a, 'Alor-Poth');
    expect(b.slug).toBe('alor-poth');
    expect(nameEnChanged(b, 'Another Name').slug).toBe('alor-poth');
    const c = slugChanged(b, '');
    expect(nameEnChanged(c, 'Notun Alo').slug).toBe('notun-alo');
  });
});

describe('the form before it is sent', () => {
  it('a full form has no problem', () => {
    expect(localProblems(filled(), options())).toEqual({});
  });

  it('every required field, the link-name rules, the count and the Terms', () => {
    expect(
      localProblems(
        filled({
          ownerName: ' ',
          nameBn: 'ক',
          nameEn: '',
          kind: '',
          slug: 'admin',
          students: '0',
          terms: false,
        }),
        options(),
      ),
    ).toEqual({
      ownerName: 'required',
      nameBn: 'invalid',
      nameEn: 'required',
      kind: 'required',
      slug: 'invalid',
      students: 'invalid',
      terms: 'required',
    });
    expect(localProblems(filled({ kind: 'GONE' }), options())).toEqual({ kind: 'required' });
  });

  it('students: optional, Bangla digits taken, 1 to 100 000', () => {
    expect(studentsOf('')).toBeNull();
    expect(studentsOf(' ২৫০ ')).toBe(250);
    expect(studentsOf('100000')).toBe(100_000);
    expect(studentsOf('100001')).toBeNaN();
    expect(studentsOf('12.5')).toBeNaN();
    expect(localProblems(filled({ students: '' }), options())).toEqual({});
  });

  it('the body 6a takes: the form, the checks and the page’s language', () => {
    expect(
      submitBody(filled({ students: '২৫০', modules: ['FEES', 'ATTENDANCE'] }), {
        ticket: 'tick',
        robot: 'robot',
        website: '',
        locale: 'en',
        termsVersion: '2027-01-01',
      }),
    ).toEqual({
      ownerName: 'Rahima Khatun',
      instituteNameBn: 'আলোর পথ স্কুল',
      instituteNameEn: 'Alor Poth School',
      instituteTypeKey: 'TYPE_A',
      slug: 'alor-poth-school',
      modules: ['ATTENDANCE', 'FEES'],
      studentCount: 250,
      termsVersion: '2027-01-01',
      turnstileToken: 'robot',
      formTicket: 'tick',
      website: '',
      client: 'web',
      locale: 'en',
    });
  });
});

describe('the estimate (SS-6b.4)', () => {
  const priced = options({
    modulePrices: { ...zeroModulePrices(), CORE: 1000, FEES: 500, EXAMS: 300 },
    minimumPaisa: 50_000,
    onSale: true,
  });

  it('the month /billing would work out for the picked modules, at the list’s prices', () => {
    const values = filled({ students: '120', modules: ['FEES', 'ONLINE_PAYMENTS'] });
    const shared = billingMonthly({
      activeStudents: 120,
      modulePrices: priced.prices.modulePrices,
      minimumPaisa: 50_000,
      pkg: null,
      modules: ['FEES', 'ONLINE_PAYMENTS'],
    });
    expect(startEstimate(priced, values)).toBe(shared.totalPaisa);
    expect(startEstimate(priced, values)).toBe(120 * 1500);
    // Below the minimum: the minimum.
    expect(startEstimate(priced, filled({ students: '10', modules: [] }))).toBe(50_000);
  });

  it('none while nothing is priced, with no count, for packages only, or at ৳0', () => {
    expect(startEstimate(options(), filled({ students: '120' }))).toBeNull();
    expect(startEstimate(priced, filled({ students: '' }))).toBeNull();
    expect(
      startEstimate(options({ ...priced.prices, models: 'PACKAGES' }), filled({ students: '120' })),
    ).toBeNull();
    const freeModules = options({
      modulePrices: { ...zeroModulePrices(), LIBRARY: 200 },
      onSale: true,
    });
    expect(startEstimate(freeModules, filled({ students: '120', modules: ['FEES'] }))).toBeNull();
  });
});
