import { describe, expect, it } from 'vitest';
import {
  SIGNUP_REQUEST_FILTERS,
  platformApproveSignupSchema,
  platformSignupReasonSchema,
  platformSignupRequestQuerySchema,
  platformSignupSettingsSchema,
} from './signup-admin.js';
import { PLATFORM_SYSTEM_CAUSES, SELF_SERVE_FILTERS } from './platform.js';
import {
  SIGNUP_HELP_CONTACT,
  SIGNUP_TERMS_PUBLISHED,
  signupApprovedSmsText,
  signupRejectedSmsText,
} from './signup.js';
import { smsLength } from './sms.js';

// Self-serve step 6c (SS-6c.1 to SS-6c.8): the platform's sign-up pages.

describe('the sign-up settings (SS-6c.1, SS-6c.2)', () => {
  it('the Terms start unpublished: only CLOSED may be saved until the owner publishes them', () => {
    expect(SIGNUP_TERMS_PUBLISHED).toBe(false);
  });

  it('the mode and a cap of 0 to 1 000, together, nothing else', () => {
    expect(
      platformSignupSettingsSchema.parse({ signupMode: 'APPROVAL', signupDailyCap: 0 }),
    ).toEqual({ signupMode: 'APPROVAL', signupDailyCap: 0 });
    for (const bad of [
      { signupMode: 'SOMETIMES', signupDailyCap: 10 },
      { signupMode: 'OPEN', signupDailyCap: 1001 },
      { signupMode: 'OPEN', signupDailyCap: -1 },
      { signupMode: 'OPEN', signupDailyCap: 1.5 },
      { signupMode: 'OPEN' },
      { signupMode: 'OPEN', signupDailyCap: 10, trialDays: 30 },
    ]) {
      expect(platformSignupSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the requests page (SS-6c.3, SS-6c.4, SS-6c.6, SS-6c.7)', () => {
  it('waiting by default, 25 a page; the five filters in the page order', () => {
    expect(SIGNUP_REQUEST_FILTERS).toEqual([
      'WAITING',
      'REJECTED',
      'ABANDONED',
      'UNFINISHED',
      'COMPLETED',
    ]);
    expect(platformSignupRequestQuerySchema.parse({})).toEqual({
      state: 'WAITING',
      page: 1,
      pageSize: 25,
    });
    expect(platformSignupRequestQuerySchema.safeParse({ state: 'ALL' }).success).toBe(false);
    expect(platformSignupRequestQuerySchema.safeParse({ institute: 'x' }).success).toBe(false);
  });

  it('an approval takes only another link name, a valid one; never modules, a trial or a status', () => {
    expect(platformApproveSignupSchema.parse({})).toEqual({});
    expect(platformApproveSignupSchema.parse({ slug: 'Alor-Poth' })).toEqual({ slug: 'alor-poth' });
    for (const bad of [
      { slug: 'platform' },
      { slug: 'a b' },
      { modules: ['FEES'] },
      { trialDays: 60 },
      { status: 'ACTIVE' },
    ]) {
      expect(platformApproveSignupSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('a reject or another trial needs a reason of 3 to 500 characters', () => {
    expect(platformSignupReasonSchema.parse({ reason: '  Not a school  ' })).toEqual({
      reason: 'Not a school',
    });
    for (const reason of ['', '  no ', 'x'.repeat(501)]) {
      expect(platformSignupReasonSchema.safeParse({ reason }).success).toBe(false);
    }
  });

  it('the institute list: signed up today and self-serve with no plan (SS-6c.8); the audit names the sign-up (SS-6c.10)', () => {
    expect(SELF_SERVE_FILTERS).toContain('TODAY');
    expect(SELF_SERVE_FILTERS).toContain('NO_PLAN');
    expect(PLATFORM_SYSTEM_CAUSES).toContain('SELF_SERVE_SIGNUP');
  });
});

describe("the decisions' SMS (SS-6c.5, SS-6c.6)", () => {
  const link = 'https://app.jantrik.com/login';

  it('the approval: in the request language, the sign-in link, a login code; no price, never "already"', () => {
    const bn = signupApprovedSmsText({ locale: 'bn', link });
    const en = signupApprovedSmsText({ locale: 'en', link });
    expect(en).toBe(
      'Jantrik: Your institute is ready. Sign in at https://app.jantrik.com/login with a login code.',
    );
    expect(bn).toBe(
      'জান্ত্রিক: আপনার প্রতিষ্ঠান তৈরি হয়েছে। লগইন কোড দিয়ে লগইন করুন: https://app.jantrik.com/login',
    );
    expect(signupApprovedSmsText({ locale: 'en', link: null })).toBe(
      'Jantrik: Your institute is ready. Sign in with a login code.',
    );
    expect(signupApprovedSmsText({ locale: 'bn', link: null })).toBe(
      'জান্ত্রিক: আপনার প্রতিষ্ঠান তৈরি হয়েছে। লগইন কোড দিয়ে লগইন করুন।',
    );
    for (const text of [bn, en]) {
      expect(text).not.toMatch(/already|আগে|৳|tk|taka|টাকা|price|দাম/i);
      expect(smsLength(text).segments).toBeLessThanOrEqual(2);
    }
  });

  it('the rejection: never the reason, no price; one or two segments', () => {
    expect(signupRejectedSmsText('en', '')).toBe(
      'Jantrik: Your sign-up request was not approved. For help, contact Jantrik.',
    );
    expect(signupRejectedSmsText('bn', '')).toBe(
      'জান্ত্রিক: আপনার সাইন আপের আবেদন অনুমোদিত হয়নি। সাহায্যের জন্য জান্ত্রিকের সাথে যোগাযোগ করুন।',
    );
    for (const locale of ['bn', 'en'] as const) {
      expect(smsLength(signupRejectedSmsText(locale)).segments).toBeLessThanOrEqual(2);
    }
  });

  it('the rejection names Jantrik’s contact once the owner sets it, still in two segments at most (SS-6c.13)', () => {
    // Empty until the owner sets it, in the PR that publishes the Terms; then a mobile number.
    expect(SIGNUP_HELP_CONTACT === '' || /^01[3-9][0-9]{8}$/.test(SIGNUP_HELP_CONTACT)).toBe(true);
    expect(signupRejectedSmsText('en')).toBe(signupRejectedSmsText('en', SIGNUP_HELP_CONTACT));
    const contact = '01712345678';
    expect(signupRejectedSmsText('en', contact)).toBe(
      'Jantrik: Your sign-up request was not approved. For help, contact Jantrik: 01712345678.',
    );
    expect(signupRejectedSmsText('bn', contact)).toBe(
      'জান্ত্রিক: আপনার সাইন আপের আবেদন অনুমোদিত হয়নি। সাহায্যের জন্য জান্ত্রিকের সাথে যোগাযোগ করুন: 01712345678',
    );
    expect(smsLength(signupRejectedSmsText('en', contact)).segments).toBe(1);
    expect(smsLength(signupRejectedSmsText('bn', contact)).segments).toBe(2);
  });
});
