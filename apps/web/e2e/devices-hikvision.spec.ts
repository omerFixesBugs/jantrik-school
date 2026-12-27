import { HikTerminalSimulator } from '@jantrik/device-sim';
import { type DeviceList } from '@jantrik/shared';
import { expect, test, type Locator } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';

// Phase 2 item 10a: the owner adds a Hikvision terminal and sees its URL key, user name and
// password this once; the terminal (@jantrik/device-sim) calls in with them and the guide notices.
// Opened again later, the guide shows no secret, only "new key", which makes new ones: the old
// stop at once. The terminal is switched off at the end (by afterAll, after a failure too), so the
// specs after this one see only the demo's devices on.

test.use({ viewport: { width: 1366, height: 900 } });

/** The e2e API's receiver (INGEST_PORT in playwright.config.ts), over IPv4: one fixed address. */
const RECEIVER = 'http://127.0.0.1:4280';
/** Its own per run (a retry too). */
const NAME = `Hikvision ফটক ${Date.now().toString(36).slice(-4)}`;

/** The URL, user name and password the guide shows, read off the page. */
async function secrets(guide: Locator) {
  const text = async (id: string) => (await guide.getByTestId(id).innerText()).trim();
  const url = await text('hik-url');
  const user = await text('hik-user');
  const password = await text('hik-password');
  expect(url).toMatch(/^\/hik\/[A-Za-z0-9_-]{22}$/);
  expect(user).toMatch(/^jt[a-z0-9]{8}$/);
  expect(password).toMatch(/^[A-Za-z0-9]{16}$/);
  return { url, user, password };
}

const terminalFor = (s: { url: string; user: string; password: string }) =>
  new HikTerminalSimulator({
    baseUrl: RECEIVER,
    key: s.url.slice('/hik/'.length),
    user: s.user,
    password: s.password,
  });

test.afterAll(async () => {
  const owner = await apiLogin(DEMO.shaplaOwner);
  const { devices } = await api<DeviceList>(owner, '/attendance/devices');
  for (const d of devices.filter((x) => x.name === NAME && x.isActive)) {
    await api(owner, `/attendance/devices/${d.id}`, { method: 'PATCH', json: { isActive: false } });
  }
});

test('a Hikvision terminal: its key, user name and password shown once, then a new key', async ({
  page,
}) => {
  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/attendance/devices');
  await expect(page.getByTestId('devices-table')).toBeVisible();

  // No serial number: Jantrik makes the terminal's secrets.
  await page.getByTestId('device-add').click();
  const form = page.getByTestId('device-form');
  await form.locator('#device-connection').selectOption('HIKVISION');
  await expect(form.getByTestId('device-serial')).toHaveCount(0);
  await form.getByTestId('device-name').fill(NAME);
  const created = page.waitForResponse(
    (r) => r.url().endsWith('/attendance/devices') && r.request().method() === 'POST',
  );
  await form.getByRole('button', { name: 'যোগ করুন', exact: true }).click();
  expect((await created).headers()['cache-control']).toContain('no-store');

  // The guide opens on it with the secrets, a "copy these now" warning and the two ports.
  const guide = page.getByTestId('hik-guide');
  await expect(guide).toContainText(`Hikvision সেটআপ: ${NAME}`);
  await expect(guide.getByTestId('hik-once')).toBeVisible();
  await expect(guide.getByTestId('hik-https')).toHaveText('443');
  await expect(guide.getByTestId('hik-http')).toHaveText('4280');
  const first = await secrets(guide);
  const status = guide.getByTestId('guide-status');
  await expect(status).toHaveAttribute('data-state', 'waiting');

  // The terminal calls with them (a heartbeat, after the digest's 401); the guide notices by
  // itself.
  const terminal = terminalFor(first);
  expect((await terminal.heartbeat()).status).toBe(200);
  await expect(status).toHaveAttribute('data-state', 'connected', { timeout: 15_000 });

  // Closed and opened again: the secrets are gone for good.
  await page.keyboard.press('Escape');
  await expect(guide).toBeHidden();
  const row = page.getByTestId('devices-table').getByRole('row', { name: NAME });
  await row.getByTestId('device-actions').click();
  await page.getByRole('menuitem', { name: 'সেটআপ নির্দেশিকা' }).click();
  await expect(guide.getByTestId('hik-hidden')).toBeVisible();
  await expect(guide.getByTestId('hik-once')).toHaveCount(0);
  await expect(guide.getByTestId('hik-url')).toHaveCount(0);
  await expect(guide).not.toContainText(first.password);

  // A new key, after a confirm: new secrets, shown once; the old stop at once, the new work.
  await guide.getByTestId('hik-new-key').click();
  await page.getByTestId('confirm-dialog').getByRole('button', { name: 'নতুন কী বানান' }).click();
  await expect(guide.getByTestId('hik-once')).toBeVisible();
  const second = await secrets(guide);
  expect(second.url).not.toBe(first.url);
  expect(second.password).not.toBe(first.password);
  expect((await terminal.heartbeat()).status).toBe(401);
  expect((await terminalFor(second).heartbeat()).status).toBe(200);
});
