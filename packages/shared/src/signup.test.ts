import { describe, expect, it } from 'vitest';
import {
  signupFormSchema,
  signupOtpSchema,
  signupSubmitSchema,
  signupVerifySchema,
} from './signup-schema.js';
import { SIGNUP_TERMS_VERSION, signupCodeSmsText } from './signup.js';

// Self-serve step 6a (SS-6a.1, SS-6a.5): the sign-up form and the code's SMS.

const valid = {
  ownerName: '  Rahima Khatun ',
  instituteNameBn: 'আলোর পথ স্কুল',
  instituteNameEn: 'Alor Poth School',
  instituteTypeKey: 'NCTB_SCHOOL_BN',
  slug: 'Alor-Poth',
  modules: ['FEES', 'ATTENDANCE'],
  studentCount: 250,
  termsVersion: SIGNUP_TERMS_VERSION,
};

describe('the sign-up form (SS-6a.5)', () => {
  it('accepts the form, trims the names and lower-cases the link name', () => {
    expect(signupFormSchema.parse(valid)).toEqual({
      ...valid,
      ownerName: 'Rahima Khatun',
      slug: 'alor-poth',
    });
    // The modules and the count are optional.
    const { modules: _m, studentCount: _s, ...least } = valid;
    expect(signupFormSchema.parse(least)).toMatchObject({ modules: [], studentCount: null });
  });

  it('never takes CORE, an unknown or a repeated module: CORE is added, never picked', () => {
    for (const modules of [['CORE'], ['TELEPORT'], ['FEES', 'FEES'], 'FEES']) {
      expect(signupFormSchema.safeParse({ ...valid, modules }).success, String(modules)).toBe(
        false,
      );
    }
  });

  it('refuses a reserved or malformed link name, a missing name, an old Terms version, an extra field', () => {
    for (const over of [
      { slug: 'admin' },
      { slug: 'platform' },
      { slug: 'a_b' },
      { slug: 'ab' },
      { instituteNameEn: '' },
      { instituteNameBn: 'x' },
      { ownerName: ' ' },
      { instituteTypeKey: 'nctb school' },
      { studentCount: 0 },
      { studentCount: 1.5 },
      { termsVersion: '2020-01-01' },
      { status: 'ACTIVE' },
      { trialEndsOn: '2099-12-31' },
    ]) {
      expect(signupFormSchema.safeParse({ ...valid, ...over }).success, JSON.stringify(over)).toBe(
        false,
      );
    }
  });

  it('the submit adds the checks and the client, nothing else', () => {
    const body = { ...valid, turnstileToken: 't', formTicket: '1.x', website: '' };
    expect(signupSubmitSchema.parse(body)).toMatchObject({ client: 'web', website: '' });
    expect(signupSubmitSchema.safeParse({ ...body, modulePrices: {} }).success).toBe(false);
  });

  it('the code request and its check take any Bangladeshi mobile, in any common format', () => {
    expect(signupOtpSchema.parse({ phone: '01712345678' })).toEqual({
      phone: '+8801712345678',
      turnstileToken: '',
      locale: 'bn',
    });
    expect(signupOtpSchema.safeParse({ phone: '12345' }).success).toBe(false);
    expect(signupVerifySchema.parse({ phone: '+8801712345678', code: '012345' }).code).toBe(
      '012345',
    );
    expect(signupVerifySchema.safeParse({ phone: '+8801712345678', code: '12345' }).success).toBe(
      false,
    );
  });
});

describe('the sign-up code SMS (SS-6a.1)', () => {
  it('says it is a sign-up code, in each language, never in the login code words', () => {
    expect(signupCodeSmsText('123456', 'en')).toBe(
      'Your Jantrik sign-up code is 123456. It expires in 5 minutes. Do not share it.',
    );
    expect(signupCodeSmsText('123456', 'bn')).toContain('সাইন আপ কোড: 123456');
    expect(signupCodeSmsText('123456', 'en')).not.toBe(
      'Your Jantrik code is 123456. It expires in 5 minutes. Do not share it.',
    );
  });
});
