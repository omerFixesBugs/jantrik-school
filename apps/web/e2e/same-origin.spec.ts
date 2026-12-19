import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type BrowserContext } from '@playwright/test';
import { APP_URL, FAKE_SSLCOMMERZ_URL, PLATFORM_URL } from '../playwright.config';
import { API_URL, DEMO, api, apiLogin, apiUploadPhoto, passwordLogin, totpNow } from './helpers';

// Plan C (docs/plans/plan-c-same-origin.md → Tests): the browser reaches the API on the page's
// own origin, under /api. While an owner signs in and opens the dashboard, the students list, a
// profile with its photo and the export page, and a platform admin opens the platform, every
// request the browser makes stays on that origin: no OPTIONS (no preflight), and no other origin
// except Cloudflare's Turnstile and the fake SSLCommerz (neither is on these pages; they may be).

/** Other origins a page of ours may load: Turnstile (the admission form), the fake gateway. */
const ELSEWHERE = ['https://challenges.cloudflare.com', FAKE_SSLCOMMERZ_URL];

/** A platform admin of this spec's own (platform.spec enrols the seeded one first). */
const ADMIN_PHONE = '01700000077';

/** Every request a context makes, and those that break the rule. */
function record(context: BrowserContext, origin: string) {
  const seen: { method: string; url: string }[] = [];
  context.on('request', (r) => seen.push({ method: r.method(), url: r.url() }));
  return {
    api: () => seen.filter((r) => r.url.startsWith(`${origin}/api/`)),
    problems: () =>
      seen.filter((r) => {
        if (r.method === 'OPTIONS') return true;
        // A page's own images and data (avatars are blob: addresses).
        if (/^(data|blob):/.test(r.url)) return false;
        const at = new URL(r.url).origin;
        return at !== origin && !ELSEWHERE.includes(at);
      }),
  };
}

test.describe('the browser stays on its own origin (plan C)', () => {
  test.describe.configure({ timeout: 120_000 });

  test('an owner: sign-in, the dashboard, the students list, a profile with its photo, the export page', async ({
    browser,
  }) => {
    // A photo for a student, so the profile loads one through /api.
    const token = await apiLogin(DEMO.shaplaOwner);
    const first = (await api<{ items: { id: string }[] }>(token, '/students?q=Tasnim')).items[0]!;
    await apiUploadPhoto(token, first.id);

    const context = await browser.newContext({ baseURL: APP_URL });
    const requests = record(context, APP_URL);
    const page = await context.newPage();
    await passwordLogin(page, DEMO.shaplaOwner);
    await expect(page.getByTestId('institute-name')).toHaveText(DEMO.shaplaName);
    await page.waitForLoadState('networkidle');

    const list = page.waitForResponse(
      (r) => r.url().startsWith(`${API_URL}/students?`) && r.status() === 200,
    );
    await page.goto('/students?q=Tasnim');
    await list;
    await page.waitForLoadState('networkidle');

    // The list rows carry no photo (the side peek and the profile do): the profile loads it.
    const photo = page.waitForResponse(
      (r) => r.url() === `${API_URL}/students/${first.id}/photo` && r.status() === 200,
    );
    await page.goto(`/students/${first.id}`);
    await photo;
    await page.waitForLoadState('networkidle');

    await page.goto('/setup/export');
    await expect(page.getByTestId('export-start')).toBeVisible();
    await page.waitForLoadState('networkidle');

    // The calls went where the rule says: the refresh and the context under /api on this origin.
    const calls = requests.api().map((r) => new URL(r.url).pathname);
    expect(calls).toContain('/api/auth/login');
    expect(calls).toContain('/api/me/context');
    expect(requests.problems()).toEqual([]);
    await context.close();
  });

  test('a platform admin: sign-in with the authenticator, then every platform page', async ({
    browser,
  }) => {
    // Made as an operator would (docs/platform.md): the CLI on the e2e database.
    const root = path.resolve(import.meta.dirname, '../../..');
    execFileSync(
      process.execPath,
      [
        'packages/db/dist/cli/main.js',
        'create',
        '--phone',
        ADMIN_PHONE,
        '--name',
        'Same Origin Check',
        '--password-stdin',
      ],
      {
        cwd: root,
        input: DEMO.password,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          DATABASE_MIGRATION_URL: process.env['DATABASE_MIGRATION_URL_E2E'],
        },
      },
    );

    const context = await browser.newContext({ baseURL: PLATFORM_URL });
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: PLATFORM_URL }]);
    const requests = record(context, PLATFORM_URL);
    const page = await context.newPage();
    await page.goto('/platform/login');
    await page.getByLabel('Mobile number or email').fill(ADMIN_PHONE);
    await page.getByLabel('Password', { exact: true }).fill(DEMO.password);
    await page.getByRole('button', { name: 'Next' }).click();
    const secret = (await page.getByTestId('platform-secret').innerText()).replace(/\s/g, '');
    await page.getByLabel('6-digit code').pressSequentially(totpNow(secret));
    await expect(page.getByTestId('platform-backup-codes')).toBeVisible();
    await page.getByTestId('platform-backup-saved').check();
    await page.getByTestId('platform-continue').click();
    await expect(page).toHaveURL(/\/platform$/);
    await expect(page.getByTestId('platform-me')).toBeVisible();

    for (const where of [
      'institutes',
      'billing',
      'support',
      'trial-requests',
      'usage',
      'settings',
      'audit',
    ]) {
      await page.goto(`/platform/${where}`);
      await expect(page).toHaveURL(new RegExp(`/platform/${where}$`));
      await page.waitForLoadState('networkidle');
    }

    const calls = requests.api().map((r) => new URL(r.url).pathname);
    expect(calls).toContain('/api/platform/auth/login');
    expect(calls).toContain('/api/platform/auth/me');
    expect(requests.problems()).toEqual([]);
    await context.close();
  });
});
