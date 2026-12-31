import { describe, expect, it } from 'vitest';
import {
  signupFormSchema,
  signupOtpSchema,
  signupSubmitSchema,
  signupVerifySchema,
} from './signup-schema.js';
import {
  platformCreateInstituteSchema,
  platformOwnerSchema,
  zeroModulePrices,
} from './platform.js';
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

  // Review round 1, A2: a name is shown to the platform, to the school's people and in SMS. It
  // never carries a control character, a direction override or an invisible character; ZWJ and
  // ZWNJ stay, since Bangla needs them. Runs of spaces become one, and a name needs a letter.
  it('refuses control, direction and invisible characters in every name, and a name without a letter', () => {
    for (const [field, name] of [
      ['ownerName', 'Rahima\u0000Khatun'],
      ['ownerName', 'Rahima\n\u0007Khatun'],
      ['ownerName', 'Rahima\u0085Khatun'],
      ['instituteNameEn', 'Alor\tPoth School'],
      ['instituteNameEn', 'Alor \u202EPoth School'],
      ['instituteNameEn', 'Alor \u2066Poth\u2069 School'],
      ['instituteNameBn', '\u200B\u200B\u200B'],
      ['instituteNameBn', 'আলোর\uFEFFপথ'],
      ['instituteNameEn', '12345'],
      ['ownerName', '...'],
    ] as const) {
      expect(
        signupFormSchema.safeParse({ ...valid, [field]: name }).success,
        `${field} ${JSON.stringify(name)}`,
      ).toBe(false);
    }
  });

  it('keeps ZWJ and ZWNJ, and collapses runs of spaces in the names', () => {
    const parsed = signupFormSchema.parse({
      ...valid,
      ownerName: '  Rahima   Khatun  ',
      instituteNameBn: 'র\u200D্যাব\u200Cস্কুল',
      instituteNameEn: 'Alor \u00A0 Poth School',
    });
    expect(parsed.ownerName).toBe('Rahima Khatun');
    expect(parsed.instituteNameBn).toBe('র\u200D্যাব\u200Cস্কুল');
    expect(parsed.instituteNameEn).toBe('Alor Poth School');
  });

  it('refuses the default-ignorable characters but the joiners, and a run of over 4 marks (review round 2)', () => {
    for (const [field, name] of [
      ['ownerName', 'Rahima\u034FKhatun'],
      ['ownerName', 'Rahima \uFE0F'],
      ['instituteNameEn', 'Alor Poth \u{E0100}'],
      ['instituteNameBn', 'আলোর\u17B4 পথ'],
      ['instituteNameBn', 'আলোর\u17B5 পথ'],
      ['instituteNameBn', 'আলোর\u180B পথ'],
      ['instituteNameEn', 'Alor \u{110BD}Poth'],
      ['instituteNameEn', 'Alor \u{1D173}Poth'],
      ['instituteNameEn', 'Alor \u{E0001}Poth'],
      ['ownerName', `R${'\u0301'.repeat(5)}ahima`],
      ['instituteNameBn', `স${'\u09BC'.repeat(119)}`],
    ] as const) {
      expect(
        signupFormSchema.safeParse({ ...valid, [field]: name }).success,
        `${field} ${JSON.stringify(name)}`,
      ).toBe(false);
    }
    // Real Bangla: conjuncts, a vowel sign with candrabindu, a nukta, the joiners; 4 marks.
    for (const [field, name] of [
      ['ownerName', 'লক্ষ্মী রানী'],
      ['instituteNameBn', 'চাঁদপুর স্কুল'],
      ['instituteNameBn', 'ড\u09BC\u09BE\u0981 বিদ্যাপীঠ'],
      ['instituteNameBn', 'র\u200D্যাব কৃষ্ণ\u200Cপুর'],
      ['ownerName', 'শ্রী স্বপ্না'],
      ['ownerName', `R${'\u0301'.repeat(4)}ahima`],
    ] as const) {
      expect(
        signupFormSchema.safeParse({ ...valid, [field]: name }).success,
        `${field} ${JSON.stringify(name)}`,
      ).toBe(true);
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

describe("the platform's institute and owner names (review round 1, A2)", () => {
  const institute = {
    name: 'নতুন বিদ্যালয়',
    slug: 'new-school',
    instituteTypeKey: 'NCTB_SCHOOL_BN',
    owner: { phone: '01712345678', name: 'Owner' },
    plan: {
      planName: 'Standard',
      pricing: 'PER_STUDENT',
      modulePrices: zeroModulePrices(),
      minimumPaisa: 0,
    },
  };

  it('the same rule as the sign-up: no hidden characters, a letter, one space at a time', () => {
    expect(platformCreateInstituteSchema.parse(institute).name).toBe('নতুন বিদ্যালয়');
    expect(platformCreateInstituteSchema.parse({ ...institute, name: ' New   School ' }).name).toBe(
      'New School',
    );
    for (const over of [
      { name: 'New\u0000School' },
      { name: 'New \u202ESchool' },
      { name: '\u200B\u200B' },
      { name: '2027' },
      { owner: { phone: '01712345678', name: 'Own\u0007er' } },
      { owner: { phone: '01712345678', name: 'Owner', nameBn: 'মালিক\u2066' } },
      { name: 'New \uFE0FSchool' },
      { owner: { phone: '01712345678', name: `O${'\u0301'.repeat(5)}wner` } },
    ]) {
      expect(
        platformCreateInstituteSchema.safeParse({ ...institute, ...over }).success,
        JSON.stringify(over),
      ).toBe(false);
    }
    expect(platformOwnerSchema.parse({ phone: '01712345678', name: ' A  B ' }).name).toBe('A B');
  });
});
