/** Sign-up's request schemas (self-serve step 6a, SS-6a.5); its values and texts: signup.ts. */
import { z } from 'zod';
import { authClientSchema } from './auth.js';
import { displayNameSchema } from './names.js';
import { bdPhoneSchema } from './phone-schema.js';
import { instituteSlugSchema } from './platform.js';
import { LOCKABLE_MODULES } from './self-serve.js';
import { SIGNUP_TERMS_VERSION } from './signup.js';

/** POST /public/signup/otp: the phone, Turnstile's token and the page's language. */
export const signupOtpSchema = z.object({
  phone: bdPhoneSchema,
  turnstileToken: z.string().max(4096).default(''),
  locale: z.enum(['bn', 'en']).default('bn'),
});
export type SignupOtpInput = z.input<typeof signupOtpSchema>;

/** POST /public/signup/otp/verify: the phone and its 6-digit code. */
export const signupVerifySchema = z.object({
  phone: bdPhoneSchema,
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});
export type SignupVerifyInput = z.input<typeof signupVerifySchema>;

/**
 * The sign-up form (Part 2 item 3): the person's name; the institute's names in Bangla and in
 * English (both required, SS-6a.5); its type (a key of institute_types; the database says whether
 * it is an active one); the link name (as an admin's create: reserved names refused here, taken
 * and held ones by the database); the modules picked (lockable keys only, each once: CORE is not
 * picked, it is always added); roughly how many students (optional); and the Terms accepted, by
 * their version. Nothing else. Every name is a displayNameSchema (review round 1, A2): no control,
 * direction or invisible character (ZWJ and ZWNJ allowed), a letter, its runs of spaces made one.
 */
export const signupFormSchema = z.strictObject({
  ownerName: displayNameSchema(1, 100),
  instituteNameBn: displayNameSchema(2, 120),
  instituteNameEn: displayNameSchema(2, 120),
  instituteTypeKey: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Z][A-Z0-9_]*$/, 'Unknown institute type'),
  slug: instituteSlugSchema,
  modules: z
    .array(z.enum(LOCKABLE_MODULES))
    .max(LOCKABLE_MODULES.length)
    .refine((m) => new Set(m).size === m.length, 'Duplicate module')
    .default([]),
  studentCount: z.number().int().min(1).max(100_000).nullable().default(null),
  termsVersion: z.literal(SIGNUP_TERMS_VERSION, 'Accept the current Terms'),
});
export type SignupFormInput = z.input<typeof signupFormSchema>;
export type SignupForm = z.output<typeof signupFormSchema>;

/**
 * POST /public/signup/submit's body: the form, and what the API checks before it (Turnstile's
 * token, the form's ticket, the honeypot `website`, which must stay empty), the client (web: the
 * refresh cookie; mobile: the token in the body) and the page's language.
 */
export const signupSubmitSchema = signupFormSchema.extend({
  turnstileToken: z.string().max(4096),
  formTicket: z.string().max(200),
  website: z.string().max(200).optional(),
  client: authClientSchema.default('web'),
  /** The page's language, kept with the request (an approval's SMS, step 6c). */
  locale: z.enum(['bn', 'en']).default('bn'),
});
export type SignupSubmitInput = z.input<typeof signupSubmitSchema>;
