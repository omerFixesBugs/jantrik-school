import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { normalizeBdPhone, toAsciiDigits, toBanglaDigits } from '@jantrik/shared';
import { Redis } from 'ioredis';
import { APP_URL, E2E_REDIS_URL } from '../playwright.config';

/** Seeded demo users (packages/db/src/seed/demo.ts). */
export const DEMO = {
  password: 'Jantrik@2026',
  shaplaOwner: '01711000001',
  shaplaTeacher: '01711000002',
  aloOwner: '01511000001',
  sharedTeacher: '01911000999',
  shaplaName: 'শাপলা উচ্চ বিদ্যালয়',
  aloName: 'আলো কোচিং সেন্টার',
  // Guardian (OTP only) of two Shapla students.
  shaplaGuardian: '01811000101',
  // Tasnim's mother (OTP only): a second guardian, so specs don't share one OTP cooldown.
  shaplaGuardian2: '01811000102',
  // Guardians that only the exams spec logs in, so the specs above keep their OTP budget (each
  // phone: one code a minute, 5 per 15 minutes): Arif (6 ক, roll 2), Sumaiya (6 ক, roll 3) and
  // Rafi (9 ক, roll 2). transport.spec signs in as Rafi's guardian once too (phase 2 item 5).
  arifGuardian: '01811000702',
  sumaiyaGuardian: '01811000703',
  rafiGuardian: '01611000301',
  // Only payments-review.spec logs in as Rakib's father (6 ক, roll 4, SHS-2026-0104), and only it
  // pays his dues: the review flow takes dues at the counter and applies money, so it leaves
  // Tahmid's dues and his father's OTP budget to payments.spec (P7a2).
  rakibGuardian: '01811000704',
  // Only password.spec signs in as these two: it changes the teacher's password (and signs out
  // her other sessions), and checks the guardian has no password page. Arpita's father.
  aloTeacher: '01511000002',
  arpitaGuardian: '01911000201',
  // The demo Qawmi madrasa's owner (madrasa pack 1a): only madrasa.spec signs in as them.
  madrasaOwner: '01331000001',
  // The madrasa's ustad (the Hifz halaqa's teacher) and the guardian of Anas (the halaqa's roll
  // 1, OTP only), madrasa pack 1b: only hifz.spec signs in as Anas's father; it and
  // hifz-register.spec (build program item 5) sign in as the ustad, by password.
  madrasaUstad: '01331000002',
  anasGuardian: '01831000111',
  // The guardian of Muaz (the halaqa's roll 3, OTP only): only hifz-register.spec signs in as them.
  muazGuardian: '01831000113',
  // The madrasa's Urdu kitab teacher of মীযান ক (a subject teacher) and the guardian of Abdullah
  // (মীযান ক, roll 1, OTP only), build program item 2: only lesson-eval.spec signs in as them.
  lessonEvalTeacher: '01331000004',
  lessonEvalGuardian: '01831000101',
  // The demo Aliya madrasa's owner (Aliya madrasa support): only aliya.spec signs in as them.
  aliyaOwner: '01341000001',
  // The Aliya madrasa's class teacher of দশম শ্রেণি ক and the guardian of Fatema (its roll 1, OTP
  // only), build program item 10b: only diary.spec signs in as them.
  aliyaTeacher: '01341000002',
  aliyaGuardian: '01841000101',
  // Platform admin (Jantrik staff, /platform): password + authenticator app; enrols on first login.
  platformAdmin: '01700000001',
};

/** RFC 6238 TOTP code (SHA-1, 6 digits, 30 s) for a base32 secret, `offset` steps from now. */
export function totpNow(secret: string, offset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of secret.replace(/\s/g, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const mac = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const o = mac[mac.length - 1]! & 15;
  const n = ((mac[o]! & 127) << 24) | (mac[o + 1]! << 16) | (mac[o + 2]! << 8) | mac[o + 3]!;
  return String(n % 1_000_000).padStart(6, '0');
}

/**
 * The API as the browser reaches it: the web's own origin, under /api (plan C, C1). The specs'
 * own calls (setup, checks) take the same way, through Next's rewrite or Caddy. No override: any
 * other address would miss the routes the pages call (page.route patterns, the proxy run).
 */
export const API_URL = `${APP_URL}/api`;

/** Latest OTP the API "sent" to a phone (SMS_PROVIDER=outbox → Redis list). */
export async function readOtp(phone: string, previous?: string): Promise<string> {
  const e164 = normalizeBdPhone(phone)!;
  const redis = new Redis(E2E_REDIS_URL);
  try {
    let code: string | undefined;
    await expect
      .poll(
        async () => {
          const last = await redis.lindex(`sms:outbox:${e164}`, -1);
          code = last ? /\b(\d{6})\b/.exec(last)?.[1] : undefined;
          return code && code !== previous ? code : undefined;
        },
        { timeout: 10_000 },
      )
      .toBeTruthy();
    return code!;
  } finally {
    await redis.quit();
  }
}

export async function passwordLogin(page: Page, identifier: string, password = DEMO.password) {
  await page.goto('/login');
  await page.getByRole('tab', { name: 'পাসওয়ার্ড' }).click();
  await page.getByLabel('মোবাইল নম্বর বা ইমেইল').fill(identifier);
  // (the tab panel is also labelled "পাসওয়ার্ড", so target the input by role)
  await page.getByRole('textbox', { name: 'পাসওয়ার্ড', exact: true }).fill(password);
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
}

/**
 * The phone input of the OTP tab. Scoped to that tab panel and matched exactly: right after a
 * tab switch the password panel ("মোবাইল নম্বর বা ইমেইল") can still be mounted for a moment, which
 * a slow CI runner hits (strict-mode violation).
 */
export const otpPhoneInput = (page: Page) =>
  page.getByRole('tabpanel', { name: 'ওটিপি কোড' }).getByLabel('মোবাইল নম্বর', { exact: true });

/** OTP login typed entirely with a Bangla keyboard (Bangla digits). */
export async function otpLoginWithBanglaDigits(page: Page, phone: string) {
  await page.goto('/login');
  await otpPhoneInput(page).fill(toBanglaDigits(phone));
  await page.getByRole('button', { name: 'কোড পাঠান' }).click();
  // Specs share the demo guardian, so its resend cooldown may still be running: wait it out once,
  // as a person would, rather than touching the rate-limit state.
  const sent = page.getByTestId('resend-countdown');
  const limited = page.getByRole('alert').filter({ hasText: 'অনেকবার চেষ্টা করা হয়েছে' });
  await expect(sent.or(limited)).toBeVisible();
  if (await limited.isVisible()) {
    const seconds = Number(toAsciiDigits(await limited.innerText()).match(/\d+/)?.[0] ?? 60);
    test.info().setTimeout(test.info().timeout + (seconds + 1) * 1000);
    await page.waitForTimeout((seconds + 1) * 1000);
    await page.goto('/login');
    await otpPhoneInput(page).fill(toBanglaDigits(phone));
    await page.getByRole('button', { name: 'কোড পাঠান' }).click();
  }
  await expect(sent).toBeVisible();
  const code = await readOtp(phone);
  await page.getByLabel('যাচাই কোড').pressSequentially(toBanglaDigits(code));
  await page.getByRole('button', { name: 'লগইন', exact: true }).click();
}

export async function logout(page: Page) {
  await page.getByTestId('user-menu').click();
  await page.getByTestId('logout').click();
}

/** Access token straight from the API (for API-level checks). */
export async function apiLogin(identifier: string, password = DEMO.password): Promise<string> {
  const res = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password, client: 'mobile' }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}

/** The latest 6-digit code in a phone's SMS outbox, if any (to tell a new OTP from an old one). */
async function lastOtp(phone: string): Promise<string | undefined> {
  const redis = new Redis(E2E_REDIS_URL);
  try {
    const last = await redis.lindex(`sms:outbox:${normalizeBdPhone(phone)!}`, -1);
    return last ? /\b(\d{6})\b/.exec(last)?.[1] : undefined;
  } finally {
    await redis.quit();
  }
}

/**
 * Access token via OTP (test SMS outbox), for API-level setup. Doesn't use up the account's
 * password attempts (5 per 15 minutes), which the UI login tests need.
 */
export async function apiOtpLogin(phone: string): Promise<string> {
  const previous = await lastOtp(phone);
  const request = () =>
    fetch(`${API_URL}/auth/otp/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
  let req = await request();
  if (req.status === 429) {
    // One OTP per phone per minute: after a failed test Playwright re-runs beforeAll in a new
    // worker, which can land inside that minute. Wait it out once.
    const wait = Number(req.headers.get('Retry-After') ?? 60);
    await new Promise((r) => setTimeout(r, (Math.min(wait, 65) + 1) * 1000));
    req = await request();
  }
  expect(req.status).toBe(202);
  const code = await readOtp(phone, previous);
  const res = await fetch(`${API_URL}/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code, client: 'mobile' }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}

/** Authenticated JSON call straight to the API. */
export async function api<T>(
  token: string,
  path: string,
  init: { method?: string; json?: unknown } = {},
): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  });
  expect(res.ok, `${init.method ?? 'GET'} ${path} → ${res.status}`).toBe(true);
  return (await res.json()) as T;
}

/** A 1 × 1 PNG: the API re-encodes it like any upload (sprint 1 P2). */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Gives a student a photo through the API (multipart), as an admin would. */
export async function apiUploadPhoto(token: string, studentId: string): Promise<void> {
  const form = new FormData();
  form.append('file', new Blob([TINY_PNG], { type: 'image/png' }), 'photo.png');
  const res = await fetch(`${API_URL}/students/${studentId}/photo`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  expect(res.ok, `PUT /students/${studentId}/photo → ${res.status}`).toBe(true);
}
