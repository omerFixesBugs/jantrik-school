import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { PLATFORM_URL } from '../playwright.config';
import { API_URL, DEMO, passwordLogin, totpNow } from './helpers';

// The module keys (docs/plans/phase2.md → Module keys, P2-MK): Jantrik switches the library, the
// admission CRM and transport off for the Alo coaching centre on the platform. Its owner's sidebar
// loses all three; /library, /admission/leads/new and /transport show the locked-module page (the
// CRM under the platform's name for it); /admission has no link to the enquiries and a student's
// page no transport card; the asset register stays. Switched on again, all three come back. The
// owner signs in once, by password; the platform's switch is its API, called as a platform admin
// of this spec's own (platform.spec enrols the seeded one first). afterAll switches all three on
// again, so a failure never leaves them off for later specs.
//
// Self-serve step 2a (docs/plans/self-serve-saas.md → 4a as built, SS-2a) does the same for
// admission, notices and broadcasts, and documents: off, their sidebar items go (the CRM's too, as
// it needs admission), their pages show the locked-module page under the module's name, /plan
// lists them as not in the plan, and a student's page has no documents card. Online payments need
// fees, which Alo has not: the API's e2e covers them.

const MODULES = ['LIBRARY', 'ADMISSION_CRM', 'TRANSPORT'] as const;
const MODULES_2A = ['ADMISSION', 'NOTICES', 'DOCUMENTS'] as const;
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

const setModule = (
  module: (typeof MODULES)[number] | (typeof MODULES_2A)[number],
  enabled: boolean,
) =>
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
  for (const m of [...MODULES, ...MODULES_2A]) await setModule(m, true);
});

test('the library, the admission CRM and transport switched off on the platform, then on again', async ({
  page,
}) => {
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const nav = page.getByRole('navigation', { name: 'নেভিগেশন' });
  const link = (name: string) => nav.getByRole('link', { name, exact: true });

  // Off: no sidebar item for any of the three; the asset register (still on) keeps its own.
  await expect(link('সম্পদ')).toBeVisible();
  for (const name of ['লাইব্রেরি', 'ভর্তি ফলো-আপ', 'পরিবহন'])
    await expect(link(name)).toHaveCount(0);

  // A deep link to the library: the locked-module page, not an error.
  await page.goto('/library');
  const locked = page.getByTestId('locked-module');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('লাইব্রেরি');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');

  // Admission is a module of its own (on): its page is there, without the link to the enquiries.
  await page.goto('/admission');
  await expect(page.getByTestId('new-cycle')).toBeVisible();
  await expect(page.getByTestId('leads-link')).toHaveCount(0);

  // A new enquiry: the locked page, under the platform's name for the module.
  await page.goto('/admission/leads/new');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('ভর্তি জিজ্ঞাসা (CRM)');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');

  // Transport: the locked page, and a student's page without its transport card.
  await page.goto('/transport');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('পরিবহন');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');
  const list = page.waitForResponse(
    (r) => r.url().startsWith(`${API_URL}/students?`) && r.status() === 200,
  );
  await page.goto('/students');
  const student = ((await (await list).json()) as { items: { id: string }[] }).items[0]!;
  // The card loads in its own chunk and then asks for the student's ride: once the profile is in
  // and the page is idle, a card that was going to come would have asked. It never did.
  const isRide = (url: string) => url.startsWith(`${API_URL}/transport/students/${student.id}`);
  const rides: string[] = [];
  page.on('request', (r) => {
    if (isRide(r.url())) rides.push(r.url());
  });
  await page.goto(`/students/${student.id}`);
  await expect(page.getByTestId('edit-student')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('profile-transport')).toHaveCount(0);
  expect(rides).toEqual([]);

  // On again: the sidebar items, the link, the card and the modules' pages are back.
  for (const m of MODULES) await setModule(m, true);
  const ride = page.waitForResponse((r) => isRide(r.url()) && r.status() === 200);
  await page.reload();
  await ride;
  await expect(page.getByTestId('profile-transport')).toBeVisible();
  for (const name of ['লাইব্রেরি', 'ভর্তি ফলো-আপ', 'পরিবহন'])
    await expect(link(name)).toBeVisible();
  await page.goto('/admission');
  await expect(page.getByTestId('leads-link')).toBeVisible();
  await page.goto('/library');
  await expect(page.getByTestId('library-counts')).toBeVisible();
  await page.goto('/transport');
  await expect(page.getByTestId('open-vehicles')).toBeVisible();
  await expect(page.getByTestId('locked-module')).toHaveCount(0);
});

test('admission, notices and documents switched off on the platform, then on again (SS-2a)', async ({
  page,
}) => {
  for (const m of MODULES_2A) await setModule(m, false);
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  const nav = page.getByRole('navigation', { name: 'নেভিগেশন' });
  // By address: the notices item's name carries its unread count.
  const item = (href: string) => nav.locator(`a[href="${href}"]`);
  const ITEMS = ['/notices', '/broadcasts', '/admission', '/documents', '/admission/follow-ups'];
  const locked = page.getByTestId('locked-module');
  const lockedAs = async (path: string, name: string) => {
    await page.goto(path);
    await expect(locked.getByRole('heading', { level: 2 })).toHaveText(name);
    await expect(locked).toContainText('আপনার প্ল্যানে নেই');
  };

  // Off: no sidebar item for any of them, nor the CRM's follow-ups (on, but it needs admission).
  await expect(item('/assets')).toBeVisible();
  for (const href of ITEMS) await expect(item(href)).toHaveCount(0);

  // Deep links: the locked-module page under the module's name. Notices and SMS broadcasts are
  // one module, named as on the platform; the CRM's pages lock on admission.
  await lockedAs('/notices', 'নোটিশ ও এসএমএস বার্তা');
  await lockedAs('/broadcasts', 'নোটিশ ও এসএমএস বার্তা');
  await lockedAs('/documents', 'ডকুমেন্ট');
  await lockedAs('/admission', 'ভর্তি');
  await lockedAs('/admission/leads', 'ভর্তি');

  // /plan: each is listed as not in the plan, with what it does.
  await page.goto('/plan');
  for (const m of MODULES_2A) {
    await expect(page.getByTestId(`module-${m}`)).toContainText('আপনার প্ল্যানে নেই');
  }
  await expect(page.getByTestId('module-NOTICES')).toContainText('নোটিশ ও এসএমএস বার্তা');

  // A student's page: no documents card.
  const list = page.waitForResponse(
    (r) => r.url().startsWith(`${API_URL}/students?`) && r.status() === 200,
  );
  await page.goto('/students');
  const student = ((await (await list).json()) as { items: { id: string }[] }).items[0]!;
  await page.goto(`/students/${student.id}`);
  await expect(page.getByTestId('edit-student')).toBeVisible();
  await expect(page.getByTestId('profile-documents')).toHaveCount(0);

  // On again: the items, the pages and the card are back.
  for (const m of MODULES_2A) await setModule(m, true);
  await page.reload();
  await expect(page.getByTestId('profile-documents')).toBeVisible();
  for (const href of ITEMS) await expect(item(href)).toBeVisible();
  await page.goto('/documents');
  await expect(page.getByTestId('documents-register-link')).toBeVisible();
  await page.goto('/admission');
  await expect(page.getByTestId('new-cycle')).toBeVisible();
  await page.goto('/notices');
  await expect(page.getByTestId('locked-module')).toHaveCount(0);
});
