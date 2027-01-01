import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { normalizeBdPhone, toBanglaDigits } from '@jantrik/shared';
import { Redis } from 'ioredis';
import { E2E_REDIS_URL, PLATFORM_URL } from '../playwright.config';
import { DEMO, otpLoginWithBanglaDigits, readOtp, totpNow } from './helpers';

// Self-serve step 6c: the platform's side of sign-up (docs/plans/self-serve-saas.md → "Part 2 as
// built: the platform side (6c)"). A platform admin of this spec's own (made with the operator's
// CLI: platform.spec enrols the seeded one later) sets sign-up to "Needs approval" on the settings
// page. A person signs up at /start and waits; the admin approves on "Sign-up requests", the
// institute is made at once, its owner gets the approval SMS (the outbox) and signs in with a
// login code. A second request is rejected with a reason (its SMS carries none). From the new
// institute's page the admin grants its phone another trial; the institute list's "Signed up
// today" finds it; the audit names each step. Sign-up is open again at the end (the global setup's
// state, which start.spec needs), through the page and, if the test stops early, afterAll.
//
// The Terms gate (SS-6c.2): the API runs with JANTRIK_TEST_TERMS_PUBLISHED=true here
// (playwright.config.ts), so the card offers every mode. These requests wait (APPROVAL_MODE), so
// they count toward no cap: start.spec's real sign-ups from this address are unaffected.

const ADMIN_PHONE = '01700000083';
const ADMIN_NAME = 'Sign-up Spec Admin';
const ORIGIN = new URL(PLATFORM_URL).origin;
/** The form ticket refuses a submit under 15 s after the code (6a, SS-6a.3). */
const TICKET_WAIT_MS = 15_000;

/** The admin's session cookie, for afterAll's safety net. */
let platformCookie: string | undefined;

/** The last SMS the outbox holds for a phone. */
async function lastSms(phone: string): Promise<string> {
  const redis = new Redis(E2E_REDIS_URL);
  try {
    return (await redis.lindex(`sms:outbox:${normalizeBdPhone(phone)!}`, -1)) ?? '';
  } finally {
    await redis.quit();
  }
}

/** A sign-up at /start in Bangla, to its answer (waiting for approval here). */
async function signUp(
  page: Page,
  person: { phone: string; name: string; bn: string; en: string; slug: string },
) {
  await page.goto('/start');
  await page.getByLabel('মোবাইল নম্বর', { exact: true }).fill(toBanglaDigits(person.phone));
  await page.getByTestId('turnstile-standin').check();
  await page.getByRole('button', { name: 'কোড পাঠান' }).click();
  const code = await readOtp(person.phone);
  await page.getByLabel('সাইন আপ কোড').pressSequentially(toBanglaDigits(code));
  await page.getByRole('button', { name: 'এগিয়ে যান' }).click();
  const form = page.getByTestId('start-form');
  await expect(form).toBeVisible();
  await page.getByLabel('আপনার নাম').fill(person.name);
  await page.getByLabel('প্রতিষ্ঠানের নাম (বাংলায়)').fill(person.bn);
  await page.getByLabel('প্রতিষ্ঠানের নাম (ইংরেজিতে)').fill(person.en);
  await form.getByRole('radio', { name: 'কোচিং সেন্টার' }).check();
  await page.getByLabel('লিংকের নাম').fill(person.slug);
  await page.getByLabel('আনুমানিক কতজন শিক্ষার্থী?').fill('৪০');
  await page.getByTestId('start-terms').check();
  await page.waitForTimeout(TICKET_WAIT_MS);
  await form.getByTestId('turnstile-standin').check();
  await page.getByTestId('start-submit').click();
  await expect(page.getByTestId('start-end-pending')).toContainText('আপনার আবেদন পেয়েছি');
}

test.afterAll(async () => {
  // Open again, whatever happened above (the page did it already when the test passed).
  if (!platformCookie) return;
  const headers = {
    Origin: ORIGIN,
    'X-Jantrik-Client': 'platform',
    'Content-Type': 'application/json',
    Cookie: platformCookie,
  };
  const now = await fetch(`${ORIGIN}/api/platform/settings`, { headers });
  if (!now.ok) return;
  const settings = (await now.json()) as { signupMode: string; signupDailyCap: number };
  if (settings.signupMode === 'OPEN') return;
  await fetch(`${ORIGIN}/api/platform/settings/signup`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ signupMode: 'OPEN', signupDailyCap: settings.signupDailyCap }),
  });
});

test('needs approval: a request waits, the admin approves one and rejects one, then grants another trial', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const approved = {
    phone: `0179900081${testInfo.retry}`,
    name: 'সালমা বেগম',
    bn: 'নতুন দিন কোচিং',
    en: 'Notun Din Coaching',
    slug: `notun-din-${testInfo.retry}`,
  };
  const rejected = {
    phone: `0179900082${testInfo.retry}`,
    name: 'জামাল হোসেন',
    bn: 'রংধনু কোচিং',
    en: 'Rongdhonu Coaching',
    slug: `rongdhonu-${testInfo.retry}`,
  };

  // Jantrik: a platform admin of its own, signed in with the authenticator app, in English.
  execFileSync(
    process.execPath,
    [
      'packages/db/dist/cli/main.js',
      'create',
      '--phone',
      ADMIN_PHONE,
      '--name',
      ADMIN_NAME,
      '--password-stdin',
    ],
    {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      input: DEMO.password,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, DATABASE_MIGRATION_URL: process.env['DATABASE_MIGRATION_URL_E2E'] },
    },
  );
  const jantrik = await browser.newContext({ baseURL: PLATFORM_URL });
  await jantrik.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: PLATFORM_URL }]);
  const admin = await jantrik.newPage();
  try {
    await admin.goto('/platform/login');
    await admin.getByLabel('Mobile number or email').fill(ADMIN_PHONE);
    await admin.getByLabel('Password', { exact: true }).fill(DEMO.password);
    await admin.getByRole('button', { name: 'Next' }).click();
    const secret = (await admin.getByTestId('platform-secret').innerText()).replace(/\s/g, '');
    await admin.getByLabel('6-digit code').pressSequentially(totpNow(secret));
    await admin.getByTestId('platform-backup-saved').check();
    await admin.getByTestId('platform-continue').click();
    await expect(admin).toHaveURL(/\/platform$/);
    platformCookie = (await jantrik.cookies())
      .filter((c) => c.name === 'jantrik_ps')
      .map((c) => `${c.name}=${c.value}`)[0];

    await test.step('the settings card: needs approval', async () => {
      await admin.goto('/platform/settings');
      const card = admin.getByTestId('settings-signup');
      await expect(card.getByRole('radio', { name: 'Open' })).toBeChecked();
      // The Terms are "published" in this run: no note, every mode offered.
      await expect(admin.getByTestId('signup-terms-unpublished')).toHaveCount(0);
      await card.getByRole('radio', { name: 'Needs approval' }).check();
      await expect(card).toContainText('every sign-up waits for an admin to approve it');
      await admin.getByTestId('save-signup').click();
      await expect(admin.getByText('Saved. Sign-up follows these from now on.')).toBeVisible();
    });

    await test.step('two people sign up and wait', async () => {
      await signUp(page, approved);
      await signUp(page, rejected);
    });

    await test.step('approve one: the institute is made, its owner told by SMS', async () => {
      await admin.getByRole('link', { name: 'Sign-up requests' }).click();
      await expect(admin).toHaveURL(/\/platform\/signup-requests$/);
      const row = admin.locator(`[data-testid="signup-row"][data-slug="${approved.slug}"]`);
      await expect(row).toHaveAttribute('data-state', 'PENDING_APPROVAL');
      await expect(row).toContainText(approved.en);
      await expect(row).toContainText('Sign-up needs approval');
      await expect(row).toContainText('40 students');
      // The phone, masked by the database: never the whole number.
      await expect(row.getByTestId('signup-phone')).toHaveText(
        `${approved.phone.slice(0, 3)}•••••${approved.phone.slice(-3)}`,
      );
      await expect(admin.getByTestId('signups')).not.toContainText(approved.phone);
      await row.getByTestId('signup-approve').click();
      const dialog = admin.getByTestId('signup-dialog');
      await expect(dialog).toContainText(approved.slug);
      await dialog.getByTestId('signup-decide').click();
      await expect(
        admin.getByText('Approved. The institute is being set up; this list shows its state.'),
      ).toBeVisible();
      await expect(row).toHaveCount(0);
      const sms = await lastSms(approved.phone);
      expect(sms).toContain('জান্ত্রিক: আপনার প্রতিষ্ঠান তৈরি হয়েছে।');
      expect(sms).toContain('/login');
      expect(sms).not.toContain('৳');
    });

    await test.step('reject the other: a reason for Jantrik, an SMS without it', async () => {
      const row = admin.locator(`[data-testid="signup-row"][data-slug="${rejected.slug}"]`);
      await row.getByTestId('signup-reject').click();
      const dialog = admin.getByTestId('signup-dialog');
      // Too short: said on the field, nothing sent.
      await dialog.getByTestId('signup-reason').fill('no');
      await dialog.getByTestId('signup-decide').click();
      await expect(dialog).toContainText('Write a reason of at least 3 characters.');
      await dialog.getByTestId('signup-reason').fill('A test request, not an institute');
      await dialog.getByTestId('signup-decide').click();
      await expect(admin.getByText('Rejected.', { exact: true })).toBeVisible();
      await expect(row).toHaveCount(0);
      const sms = await lastSms(rejected.phone);
      expect(sms).toContain('আপনার সাইন আপের আবেদন অনুমোদিত হয়নি');
      expect(sms).not.toContain('A test request');
      await admin.getByRole('radio', { name: 'Rejected' }).check();
      const gone = admin.locator(`[data-testid="signup-row"][data-slug="${rejected.slug}"]`);
      await expect(gone).toHaveAttribute('data-state', 'REJECTED');
      await expect(gone).toContainText('Reason: A test request, not an institute');
      await expect(gone.getByTestId('signup-phone')).toHaveCount(0);
    });

    await test.step('the owner signs in with a login code', async () => {
      await otpLoginWithBanglaDigits(page, approved.phone);
      await expect(page.getByTestId('institute-name')).toHaveText(approved.bn);
    });

    await test.step('another trial, from the institute’s page', async () => {
      await admin.getByRole('radio', { name: 'Completed' }).check();
      const row = admin.locator(`[data-testid="signup-row"][data-slug="${approved.slug}"]`);
      await expect(row).toHaveAttribute('data-state', 'COMPLETED');
      // A made institute goes by its own name (the platform's, as on the institute list).
      await row.getByRole('link', { name: approved.bn }).click();
      await expect(admin).toHaveURL(/\/platform\/institutes\/[0-9a-f-]{36}$/);
      await admin.getByTestId('institute-signup-release').click();
      const dialog = admin.getByTestId('signup-dialog');
      await dialog.getByTestId('signup-reason').fill('The first institute was a trial run');
      await dialog.getByTestId('signup-decide').click();
      await expect(admin.getByText('Another trial granted.')).toBeVisible();
      await expect(admin.getByTestId('institute-signup-released')).toContainText(
        `by ${ADMIN_NAME}. Reason: The first institute was a trial run`,
      );
      await expect(admin.getByTestId('institute-signup-release')).toHaveCount(0);
    });

    await test.step('the institute list: signed up today', async () => {
      await admin.goto('/platform/institutes');
      await admin.locator('#institute-self-serve').selectOption('TODAY');
      await expect(admin.getByTestId('institutes-count')).toBeVisible();
      // The desktop table (the phone's cards are in the page too, hidden at this width).
      await expect(
        admin
          .getByTestId('institute-table')
          .getByTestId('institute-link')
          .filter({ hasText: approved.bn }),
      ).toBeVisible();
      await admin.locator('#institute-self-serve').selectOption('NO_PLAN');
      await expect(
        admin.getByTestId('institute-link').filter({ hasText: approved.bn }),
      ).toHaveCount(0);
    });

    await test.step('the audit names each step', async () => {
      await admin.goto('/platform/audit');
      for (const action of [
        'Sign-up settings changed',
        'Sign-up approved',
        'Sign-up rejected',
        'Another trial granted',
      ]) {
        await expect(admin.getByText(action, { exact: true }).first()).toBeVisible();
      }
    });

    await test.step('open again', async () => {
      await admin.goto('/platform/settings');
      const card = admin.getByTestId('settings-signup');
      await card.getByRole('radio', { name: 'Open' }).check();
      await admin.getByTestId('save-signup').click();
      await expect(admin.getByText('Saved. Sign-up follows these from now on.')).toBeVisible();
      await admin.reload();
      await expect(
        admin.getByTestId('settings-signup').getByRole('radio', { name: 'Open' }),
      ).toBeChecked();
    });
  } finally {
    await jantrik.close();
  }
});
