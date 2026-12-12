import {
  addDays,
  localDateOf,
  type DeviceList,
  type DeviceLogImportView,
  type DevicePeopleList,
} from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems, findSmallTargets } from './layout-check';

// Importing a device log file: the owner adds a device without ADMS, uploads its attlog.dat
// (a punch of a demo student, the same line twice, an ID nobody has, and one too old), sees the
// groups before anything is stored, stores the new punch, and the same file again stores nothing.
// The phone layout of the screen last. One sign-in for the whole file.
//
// The lines carry the real date (yesterday in Dhaka), as a device's own log would: the import
// window counts back from the clock, not from E2E_TODAY. A day other than the suite's today
// changes no register or staff day (as in devices.spec.ts), so later specs see the demo as seeded.
// The device is switched off at the end (after a failure too).

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1366, height: 900 } });

const SUFFIX = Date.now().toString(36).toUpperCase().slice(-4);
const DEVICE_NAME = `অফিসের মেশিন ${SUFFIX}`;
const FILE_NAME = `attlog-${SUFFIX}.dat`;
/** A demo student with a demo device ID (devices.spec.ts leaves his alone). */
const RAKIB = 'রাকিব হাসান';
/** A device ID nobody has. */
const UNKNOWN_ID = '987655';

/** Text that fits everywhere; on a phone also 44 px targets (the desk sidebar is denser). */
async function expectClean(page: Page, where: string, phone: boolean) {
  await page.waitForLoadState('networkidle');
  const problems = await findLayoutProblems(page);
  expect(problems, `${where}: ${JSON.stringify(problems, null, 1)}`).toEqual([]);
  if (!phone) return;
  const small = await findSmallTargets(page);
  expect(small, `${where}: targets under 44 px: ${JSON.stringify(small, null, 1)}`).toEqual([]);
}

test.afterAll(async () => {
  const owner = await apiLogin(DEMO.shaplaOwner);
  const { devices } = await api<DeviceList>(owner, '/attendance/devices');
  const left = devices.find((d) => d.name === DEVICE_NAME && d.isActive);
  if (left) {
    await api(owner, `/attendance/devices/${left.id}`, {
      method: 'PATCH',
      json: { isActive: false },
    });
  }
});

test('a device without ADMS: its log file checked, stored once, listed; the screen on a phone', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  const { people } = await api<DevicePeopleList>(owner, '/attendance/device-people');
  const rakib = people.find((p) => p.nameBn === RAKIB)!;
  expect(rakib.deviceUserId).toBeTruthy();
  const yesterday = addDays(localDateOf(new Date(), 'Asia/Dhaka'), -1);
  const old = addDays(yesterday, -60);
  const line = (id: string, at: string) => `${id.padStart(9)}\t${at}\t1\t0\t0\t0`;
  const file = {
    name: FILE_NAME,
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(
      [
        line(rakib.deviceUserId!, `${yesterday} 07:52:10`),
        line(rakib.deviceUserId!, `${yesterday} 07:52:10`),
        line(UNKNOWN_ID, `${yesterday} 07:53:00`),
        line(rakib.deviceUserId!, `${old} 07:50:00`),
        '',
      ].join('\r\n'),
    ),
  };

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/attendance/devices');
  await expect(page.getByTestId('devices-page')).toBeVisible();

  // Added as "No ADMS": no serial number asked, no setup guide after.
  await page.getByTestId('device-add').click();
  const form = page.getByTestId('device-form');
  await form.locator('#device-connection').selectOption('FILE');
  await expect(form.getByTestId('device-serial')).toHaveCount(0);
  await form.getByTestId('device-name').fill(DEVICE_NAME);
  await form.getByRole('button', { name: 'যোগ করুন', exact: true }).click();
  await expect(page.getByText(`${DEVICE_NAME} যোগ হয়েছে`)).toBeVisible();
  await expect(page.getByTestId('setup-guide')).toHaveCount(0);

  // Its row says it is file-only and leads to the import, with the device chosen.
  const row = page.getByTestId('devices-table').getByRole('row', { name: DEVICE_NAME });
  await expect(row).toContainText('শুধু ফাইল আমদানি');
  await row.getByRole('link', { name: 'লগ ফাইল আমদানি' }).click();
  await expect(page).toHaveURL(/\/attendance\/devices\/import\?device=/);
  const screen = page.getByTestId('device-import-page');
  await expect(screen.locator('#import-device')).toHaveValue(
    (await api<DeviceList>(owner, '/attendance/devices')).devices.find(
      (d) => d.name === DEVICE_NAME,
    )!.id,
  );

  // Checked first: nothing stored, every line in its group.
  await screen.getByTestId('import-file').setInputFiles(file);
  await screen.getByTestId('import-check').click();
  const preview = screen.getByTestId('import-preview');
  await expect(preview).toContainText('নতুন ১টি');
  await expect(preview).toContainText('আগেই জমা ০টি');
  await expect(preview).toContainText('বাদ ৩টি');
  await expect(preview.getByTestId('import-group-NEW')).toContainText(RAKIB);
  await expect(preview.getByTestId('import-group-DUPLICATE_FILE')).toBeVisible();
  await expect(preview.getByTestId('import-group-UNKNOWN_ID')).toContainText(UNKNOWN_ID);
  await expect(preview.getByTestId('import-group-OUTSIDE_WINDOW')).toBeVisible();
  const before = await api<DeviceLogImportView[]>(owner, '/attendance/device-imports');
  expect(before.some((r) => r.fileName === FILE_NAME)).toBe(false);

  // Stored, once: the batch is listed with who and the counts.
  await preview.getByTestId('import-confirm').click();
  await expect(page.getByText(`${FILE_NAME} থেকে ১টি পাঞ্চ জমা হলো।`)).toBeVisible();
  await expect(screen.getByTestId('import-preview')).toHaveCount(0);
  const history = screen.getByTestId('import-history-table');
  const batch = history.getByRole('row', { name: FILE_NAME });
  await expect(batch).toContainText(DEVICE_NAME);
  await expect(batch).toContainText('আব্দুল করিম');

  // The same file again: the punch is there already, nothing new to store.
  await screen.getByTestId('import-file').setInputFiles(file);
  await screen.getByTestId('import-check').click();
  await expect(preview).toContainText('নতুন ০টি');
  await expect(preview).toContainText('আগেই জমা ১টি');
  await expect(preview.getByTestId('import-confirm')).toBeDisabled();
  await expectClean(page, 'device log import', false);

  // On a phone (touch: 44 px controls), signed in as above: the preview and the imported files
  // fit 390 px, with 44 px targets.
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
    storageState: await page.context().storageState(),
  });
  const small = await phone.newPage();
  await small.goto('/attendance/devices/import');
  const narrow = small.getByTestId('device-import-page');
  await expect(narrow.getByTestId('import-history-cards')).toContainText(FILE_NAME);
  await narrow.locator('#import-device').selectOption({ label: DEVICE_NAME });
  await narrow.getByTestId('import-file').setInputFiles(file);
  await narrow.getByTestId('import-check').tap();
  await expect(narrow.getByTestId('import-preview')).toContainText('আগেই জমা ১টি');
  await expectClean(small, 'device log import 390', true);
  await phone.close();
});
