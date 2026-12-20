import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PLATFORM_URL } from '../playwright.config';
import { DEMO, passwordLogin, totpNow } from './helpers';

// Phase 2 item 7b, support tickets (docs/plans/phase2.md → P2-7b): the owner opens a ticket,
// Jantrik replies from the platform, the owner sees "Jantrik support"'s reply (a dashboard notice
// until it is read, never the admin's name). Shapla's owner by password; a platform admin of this
// spec's own (platform.spec enrols the seeded one first), made with the operator's CLI.

const ADMIN_PHONE = '01700000079';
const ADMIN_NAME = 'Support Spec Admin';
const SUBJECT = 'ফি রিপোর্ট খালি দেখাচ্ছে';
const QUESTION = 'আজ সকাল থেকে মাসিক ফি রিপোর্টে কিছুই আসছে না।';
const ANSWER = 'We fixed the report. Please check again.';
/** A real PNG (1×1): the server reads its bytes, re-encodes it and keeps it private. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const shot = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });

test('an owner asks, Jantrik answers, the owner reads "Jantrik support"', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);

  // The owner opens a ticket.
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page.getByTestId('institute-name')).toHaveText(DEMO.shaplaName);
  await page.goto('/support');
  await page.getByTestId('support-new').click();
  await expect(page).toHaveURL(/\/support\/new$/);
  await page.locator('#support-subject').fill(SUBJECT);
  await page.locator('#support-category').selectOption('PROBLEM');
  await page.locator('#support-body').fill(QUESTION);
  // Screenshots (the owner's decision of 20 Dec 2026): 3 a ticket at most, said in words here
  // before anything is sent; one goes with the ticket.
  const screenshots = page.getByTestId('support-screenshots-input');
  await screenshots.setInputFiles(['a', 'b', 'c', 'd'].map((n) => shot(`${n}.png`)));
  await expect(page.getByTestId('support-screenshots-problem')).toContainText(
    'স্ক্রিনশট দেওয়া যায়',
  );
  await expect(page.getByTestId('support-screenshots-chosen')).toHaveCount(0);
  await screenshots.setInputFiles([shot('report.png')]);
  await expect(page.getByTestId('support-screenshots-chosen')).toContainText('report.png');
  await page.getByTestId('support-send').click();
  await expect(page).toHaveURL(/\/support\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('support-subject')).toHaveText(SUBJECT);
  await expect(page.getByTestId('support-status')).toHaveAttribute('data-status', 'OPEN');
  await expect(page.getByTestId('support-message')).toHaveCount(1);
  // Its thumbnail opens the image (read with the token; no public address).
  await page.getByTestId('support-screenshot-thumb').click();
  await expect(page.getByTestId('support-screenshot-dialog').locator('img')).toBeVisible();
  await page.keyboard.press('Escape');
  const ticketUrl = page.url();

  // Jantrik: a platform admin of its own, signed in with the authenticator app.
  const root = path.resolve(import.meta.dirname, '../../..');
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
      cwd: root,
      input: DEMO.password,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, DATABASE_MIGRATION_URL: process.env['DATABASE_MIGRATION_URL_E2E'] },
    },
  );
  const jantrik = await browser.newContext({ baseURL: PLATFORM_URL });
  await jantrik.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: PLATFORM_URL }]);
  const admin = await jantrik.newPage();
  // A clock of the test's own: an idle platform page makes no API request at all on a timer
  // (each one renews the 30-minute idle time, docs/platform.md → Session).
  await admin.clock.install();
  const apiCalls: string[] = [];
  admin.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/')) apiCalls.push(`${r.method()} ${url.pathname}`);
  });
  await admin.goto('/platform/login');
  await admin.getByLabel('Mobile number or email').fill(ADMIN_PHONE);
  await admin.getByLabel('Password', { exact: true }).fill(DEMO.password);
  await admin.getByRole('button', { name: 'Next' }).click();
  const secret = (await admin.getByTestId('platform-secret').innerText()).replace(/\s/g, '');
  await admin.getByLabel('6-digit code').pressSequentially(totpNow(secret));
  await expect(admin.getByTestId('platform-backup-codes')).toBeVisible();
  await admin.getByTestId('platform-backup-saved').check();
  await admin.getByTestId('platform-continue').click();
  await expect(admin).toHaveURL(/\/platform$/);

  // The inbox: the OPEN count on the nav, the ticket with its institute; the reply.
  await expect(admin.getByTestId('platform-support-count')).toBeVisible();
  await admin.waitForLoadState('networkidle');
  // Just under the idle timeout: not one API request (nothing keeps the session alive).
  apiCalls.length = 0;
  await admin.clock.fastForward('29:30');
  await admin.waitForTimeout(2_000);
  expect(apiCalls).toEqual([]);
  // A visit to another page reads it again.
  const reread = admin.waitForRequest(/\/platform\/support\/count/);
  await admin.getByRole('link', { name: /^Support/ }).click();
  await reread;
  await expect(admin).toHaveURL(/\/platform\/support$/);
  const row = admin.getByTestId('platform-support-row').filter({ hasText: SUBJECT });
  await expect(row).toContainText(DEMO.shaplaName);
  await row.getByRole('link').click();
  await expect(admin.getByTestId('platform-messages')).toContainText(QUESTION);
  // The screenshot opens on request only (each view is in the platform's audit log).
  await admin.getByTestId('platform-screenshot-open').click();
  await expect(admin.getByTestId('platform-screenshot-dialog').locator('img')).toBeVisible();
  await admin.keyboard.press('Escape');
  await admin.locator('#platform-reply-body').fill(ANSWER);
  await admin.getByTestId('platform-reply-send').click();
  await expect(admin.getByTestId('ticket-status')).toHaveAttribute('data-status', 'WAITING');
  await expect(admin.getByTestId('platform-message').last()).toContainText(ADMIN_NAME);
  await jantrik.close();

  // The owner: a notice on the dashboard, the "new reply" mark, then the thread.
  await page.goto('/dashboard');
  const notice = page.getByTestId('support-reply-notice');
  await expect(notice).toContainText('যন্ত্রিক সহায়তা আপনার টিকিটের উত্তর দিয়েছে');
  await notice.getByRole('link').click();
  await expect(page).toHaveURL(/\/support$/);
  const mine = page.getByTestId('support-row').filter({ hasText: SUBJECT });
  await expect(mine.getByTestId('support-new-reply')).toBeVisible();
  await mine.click();
  await expect(page).toHaveURL(ticketUrl);
  const reply = page.getByTestId('support-message').last();
  await expect(reply).toHaveAttribute('data-author', 'PLATFORM');
  await expect(reply).toContainText('যন্ত্রিক সহায়তা');
  await expect(reply).toContainText(ANSWER);
  await expect(page.getByTestId('support-messages')).not.toContainText(ADMIN_NAME);
  await expect(page.getByTestId('support-status')).toHaveAttribute('data-status', 'WAITING');

  // Read: the notice is gone.
  await page.goto('/dashboard');
  await expect(page.getByTestId('institute-name')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('support-reply-notice')).toHaveCount(0);

  // A reply, then a close at once: the close names the ticket as the reply left it, not as the
  // page first read it (no false STALE). The page's own re-read is held back here to show it.
  await page.goto(ticketUrl);
  await expect(page.getByTestId('support-message')).toHaveCount(2);
  const ticketId = new URL(ticketUrl).pathname.split('/').at(-1)!;
  await page.route(
    (url) => url.pathname === `/api/support/tickets/${ticketId}`,
    async (route) => {
      if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 4_000));
      await route.continue();
    },
  );
  await page.locator('#support-reply-body').fill('ধন্যবাদ, এখন ঠিক আছে।');
  await page.getByTestId('support-reply-send').click();
  await expect(page.getByText('উত্তর পাঠানো হয়েছে', { exact: true })).toBeVisible();
  await page.getByTestId('support-close').click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'টিকিট বন্ধ করুন' }).click();
  await expect(page.getByText('টিকিট বন্ধ হয়েছে', { exact: true })).toBeVisible();
  await expect(page.getByTestId('support-status')).toHaveAttribute('data-status', 'CLOSED');
});
