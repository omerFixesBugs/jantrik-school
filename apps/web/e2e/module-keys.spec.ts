import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PLATFORM_URL } from '../playwright.config';
import { DEMO, passwordLogin, totpNow } from './helpers';

// The module keys (docs/plans/phase2.md → Module keys, P2-MK): Jantrik switches the library and
// the admission CRM off for the Alo coaching centre on the platform. Its owner's sidebar loses
// both, /library and /admission/leads/new show the locked-module page (the CRM under the
// platform's name for it), and /admission has no link to the enquiries; the asset register stays.
// Switched on again, both come back. The owner signs in once, by password; the platform's switch
// is its API, called as a platform admin of this spec's own (platform.spec enrols the seeded one
// first). afterAll switches both on again, so a failure never leaves them off for later specs.

const MODULES = ['LIBRARY', 'ADMISSION_CRM'] as const;
const ORIGIN = new URL(PLATFORM_URL).origin;

/** The platform session (its cookie) and Alo's id, once beforeAll has them. */
let cookie: string | undefined;
let instituteId: string | undefined;

/** A call to the platform's API as a browser on the platform's origin would make it. */
async function platform<T>(pathname: string, init: { method?: string; json?: unknown } = {}) {
  const res = await fetch(`${ORIGIN}/api/platform${pathname}`, {
    method: init.method ?? 'GET',
    headers: {
      Origin: ORIGIN,
      'X-Jantrik-Client': 'platform',
      ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
  });
  expect(res.status, `${init.method ?? 'GET'} /platform${pathname}`).toBe(200);
  return { body: (await res.json()) as T, res };
}

const setModule = (module: (typeof MODULES)[number], enabled: boolean) =>
  platform(`/institutes/${instituteId!}/modules/${module}`, {
    method: 'PUT',
    json: { enabled },
  });

test.beforeAll(async () => {
  // Made as an operator would (docs/platform.md): the CLI on the e2e database. A new number each
  // time, so a retry on a new worker makes its own.
  const phone = `01799${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
  execFileSync(
    process.execPath,
    [
      'packages/db/dist/cli/main.js',
      'create',
      '--phone',
      phone,
      '--name',
      'Module Keys Check',
      '--password-stdin',
    ],
    {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      input: DEMO.password,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, DATABASE_MIGRATION_URL: process.env['DATABASE_MIGRATION_URL_E2E'] },
    },
  );

  // Password, then the authenticator it enrols on this first sign-in.
  const login = await platform<{ challengeId: string; enrol?: { secret: string } }>('/auth/login', {
    method: 'POST',
    json: { identifier: phone, password: DEMO.password },
  });
  const verify = await platform('/auth/verify', {
    method: 'POST',
    json: { challengeId: login.body.challengeId, code: totpNow(login.body.enrol!.secret) },
  });
  cookie = verify.res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('jantrik_ps='));
  expect(cookie).toBeTruthy();

  const found = await platform<{ items: { id: string; name: string }[] }>(
    `/institutes?search=${encodeURIComponent(DEMO.aloName)}`,
  );
  instituteId = found.body.items.find((i) => i.name === DEMO.aloName)!.id;
  for (const m of MODULES) await setModule(m, false);
});

test.afterAll(async () => {
  if (!cookie || !instituteId) return;
  for (const m of MODULES) await setModule(m, true);
});

test('the library and the admission CRM switched off on the platform, then on again', async ({
  page,
}) => {
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const nav = page.getByRole('navigation', { name: 'নেভিগেশন' });

  // Off: no sidebar item for either; the asset register (still on) keeps its own.
  await expect(nav.getByRole('link', { name: 'সম্পদ', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'লাইব্রেরি', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'ভর্তি ফলো-আপ', exact: true })).toHaveCount(0);

  // A deep link to the library: the locked-module page, not an error.
  await page.goto('/library');
  const locked = page.getByTestId('locked-module');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('লাইব্রেরি');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');

  // Admission itself is CORE: its page is there, without the link to the enquiries.
  await page.goto('/admission');
  await expect(page.getByTestId('new-cycle')).toBeVisible();
  await expect(page.getByTestId('leads-link')).toHaveCount(0);

  // A new enquiry: the locked page, under the platform's name for the module.
  await page.goto('/admission/leads/new');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('ভর্তি জিজ্ঞাসা (CRM)');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');

  // On again: the sidebar items, the link and the library's page are back.
  for (const m of MODULES) await setModule(m, true);
  await page.goto('/admission');
  await expect(page.getByTestId('leads-link')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'লাইব্রেরি', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'ভর্তি ফলো-আপ', exact: true })).toBeVisible();
  await page.goto('/library');
  await expect(page.getByTestId('library-counts')).toBeVisible();
  await expect(page.getByTestId('locked-module')).toHaveCount(0);
});
