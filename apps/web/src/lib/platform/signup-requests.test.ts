import { SIGNUP_TERMS_VERSION, type PlatformSignupRequest } from '@jantrik/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import {
  approveSlugInput,
  olderTerms,
  signupDecisionError,
  signupPhoneLabel,
  signupReasonInput,
  signupRequestActions,
  signupRequestName,
  signupSettingsError,
  signupSettingsInput,
} from './signup-requests';

// The platform's sign-up pages (self-serve step 6c, SS-6c.1 to SS-6c.7): what a row shows and
// offers, what a decision sends and refuses first, and the API's refusals in plain words.

const request = (over: Partial<PlatformSignupRequest> = {}): PlatformSignupRequest => ({
  id: 'r-1',
  state: 'PENDING_APPROVAL',
  queuedReason: 'APPROVAL_MODE',
  createdAt: '2027-01-01T04:00:00.000Z',
  updatedAt: '2027-01-01T04:00:00.000Z',
  completedAt: null,
  decidedAt: null,
  decidedBy: null,
  rejectReason: null,
  trialReleasedAt: null,
  trialReleasedBy: null,
  trialReleaseReason: null,
  institute: null,
  instituteNameBn: 'আলোর পথ স্কুল',
  instituteNameEn: 'Alor Poth School',
  type: { key: 'NCTB_SCHOOL_BN', nameBn: 'স্কুল', nameEn: 'School' },
  slug: 'alor-poth',
  modules: ['CORE', 'FEES'],
  studentCount: 120,
  termsVersion: SIGNUP_TERMS_VERSION,
  phoneMasked: '+88017XXXXX678',
  locale: 'bn',
  attempts: 0,
  lastError: null,
  forgotten: false,
  slugFree: true,
  ...over,
});

describe('a sign-up request’s row', () => {
  it('the phone masked as 01d•••••ddd, or nothing', () => {
    expect(signupPhoneLabel('+88017XXXXX678')).toBe('017•••••678');
    expect(signupPhoneLabel(null)).toBeNull();
    // Never a whole phone, whatever comes.
    expect(signupPhoneLabel('+8801712345678')).toBeNull();
  });

  it('the name: the institute’s own once made, else the request’s in the page’s language', () => {
    expect(signupRequestName(request(), 'bn')).toBe('আলোর পথ স্কুল');
    expect(signupRequestName(request(), 'en')).toBe('Alor Poth School');
    const forgotten = request({
      state: 'COMPLETED',
      forgotten: true,
      instituteNameBn: null,
      instituteNameEn: null,
      institute: { id: 't-1', name: 'আলোর পথ', slug: 'alor-poth' },
    });
    expect(signupRequestName(forgotten, 'en')).toBe('আলোর পথ');
    expect(signupRequestName(request({ instituteNameEn: null }), 'en')).toBe('আলোর পথ স্কুল');
  });

  it('the actions: waiting → approve or reject; completed → another trial, once; else none', () => {
    expect(signupRequestActions(request())).toEqual(['approve', 'reject']);
    expect(signupRequestActions(request({ state: 'COMPLETED' }))).toEqual(['release']);
    expect(
      signupRequestActions(
        request({ state: 'COMPLETED', trialReleasedAt: '2027-01-02T00:00:00Z' }),
      ),
    ).toEqual([]);
    for (const state of [
      'RECEIVED',
      'USER_READY',
      'INSTITUTE_READY',
      'REJECTED',
      'ABANDONED',
    ] as const)
      expect(signupRequestActions(request({ state }))).toEqual([]);
  });

  it('an older Terms version is marked (still valid)', () => {
    expect(olderTerms(request())).toBe(false);
    expect(olderTerms(request({ termsVersion: '2026-06-01' }))).toBe(true);
  });
});

describe('a decision’s input', () => {
  it('the approval’s link name: empty keeps the request’s; else a valid one, lower-cased', () => {
    expect(approveSlugInput('  ')).toEqual({});
    expect(approveSlugInput(' Alor-Poth-2 ')).toEqual({ slug: 'alor-poth-2' });
    for (const bad of ['platform', 'a b', 'ab', 'x'.repeat(41)])
      expect(approveSlugInput(bad)).toEqual({ problem: 'slug' });
  });

  it('a reason of 3 to 500 characters', () => {
    expect(signupReasonInput('  Not a school  ')).toEqual({ reason: 'Not a school' });
    expect(signupReasonInput(' no ')).toEqual({ problem: 'short' });
    expect(signupReasonInput('x'.repeat(501))).toEqual({ problem: 'long' });
  });

  it('the refusals in plain words', () => {
    const e = (code: string) => new ApiError(409, code, 'x');
    expect(signupDecisionError(e('SIGNUP_NOT_WAITING'))).toBe('notWaiting');
    expect(signupDecisionError(e('SLUG_TAKEN'))).toBe('slugTaken');
    expect(signupDecisionError(e('BAD_SLUG'))).toBe('badSlug');
    expect(signupDecisionError(e('SIGNUP_TYPE_GONE'))).toBe('typeGone');
    expect(signupDecisionError(e('SIGNUP_PHONE_OWNS_INSTITUTE'))).toBe('ownsInstitute');
    expect(signupDecisionError(e('SIGNUP_NOT_RELEASABLE'))).toBe('notReleasable');
    expect(signupDecisionError(e('SOMETHING_ELSE'))).toBeNull();
    expect(signupDecisionError(new Error('x'))).toBeNull();
  });
});

describe('the sign-up card (SS-6c.1, SS-6c.2)', () => {
  it('the API’s refusals of the card in plain words (review round 1)', () => {
    const e = (code: string) => new ApiError(409, code, 'x');
    expect(signupSettingsError(e('TERMS_NOT_PUBLISHED'))).toBe('termsNotPublished');
    expect(signupSettingsError(e('BAD_SIGNUP_SETTINGS'))).toBe('settings');
    expect(signupSettingsError(e('SOMETHING_ELSE'))).toBeNull();
    expect(signupSettingsError(new Error('x'))).toBeNull();
  });

  it('a cap of 0 to 1 000, Bangla digits too', () => {
    expect(signupSettingsInput('CLOSED', '০', false)).toEqual({
      signupMode: 'CLOSED',
      signupDailyCap: 0,
    });
    expect(signupSettingsInput('CLOSED', '১০০০', false)).toEqual({
      signupMode: 'CLOSED',
      signupDailyCap: 1000,
    });
    for (const cap of ['', '1001', '-1', '2.5', 'ten'])
      expect(signupSettingsInput('CLOSED', cap, false)).toEqual({ problem: 'cap' });
  });

  it('only CLOSED while the Terms are not published', () => {
    expect(signupSettingsInput('OPEN', '30', false)).toEqual({ problem: 'termsNotPublished' });
    expect(signupSettingsInput('APPROVAL', '30', false)).toEqual({
      problem: 'termsNotPublished',
    });
    expect(signupSettingsInput('APPROVAL', '30', true)).toEqual({
      signupMode: 'APPROVAL',
      signupDailyCap: 30,
    });
  });
});
