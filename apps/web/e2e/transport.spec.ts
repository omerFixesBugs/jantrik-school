import { expect, test } from '@playwright/test';
import { toBanglaDigits } from '@jantrik/shared';
import { DEMO, logout, otpLoginWithBanglaDigits, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Phase 2 item 5 (transport, docs/transport.md): the office adds a vehicle (its driver's phone
// typed with Bangla digits) and a route with two stops, adds Rafi Ahmed (9 ক roll 2, off
// transport in the demo seed) to the first stop by searching his name, sees him on the roster and
// on his own page, and opens the driver's print. Rafi's guardian then sees the route, the stop, the
// pickup time and the driver to call on the child's card. Two sign-ins: the Shapla owner (password)
// and Rafi's guardian (one code).

test('transport: a vehicle → a route with two stops → a student assigned → roster and print → the guardian’s card', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const suffix = String(Date.now() % 10_000).padStart(4, '0');
  const number = `ঢাকা মেট্রো-গ ৪৪-${toBanglaDigits(suffix)}`;
  const routeName = `উত্তরা রুট ${toBanglaDigits(suffix)}`;

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // A broken address (not an id) says "not found" on each route page, not the error page.
  for (const path of ['', '/assign', '/print']) {
    await page.goto(`/transport/routes/not-a-route${path}`);
    await expect(page.getByTestId('transport-not-found')).toBeVisible();
  }

  // The routes the demo seed made.
  await page.goto('/transport');
  await expect(page.getByTestId('route-list')).toContainText('মিরপুর রুট');
  expect(await findLayoutProblems(page)).toEqual([]);

  // A vehicle, its driver's mobile typed with a Bangla keyboard.
  await page.getByTestId('open-vehicles').click();
  await expect(page.getByTestId('vehicle-list')).toBeVisible();
  await page.getByTestId('new-vehicle').click();
  const vehicleDialog = page.getByTestId('vehicle-dialog');
  await vehicleDialog.locator('#vehicle-number').fill(number);
  await vehicleDialog.locator('#vehicle-seats').fill('৩০');
  await vehicleDialog.locator('#vehicle-driver').fill('সোহেল রানা');
  await vehicleDialog.locator('#vehicle-driver-phone').fill('০১৭৫১-০০০৩০১');
  await vehicleDialog.getByRole('button', { name: 'সংরক্ষণ' }).click();
  await expect(vehicleDialog).toBeHidden();
  const card = page.getByTestId('vehicle-card').filter({ hasText: number });
  await expect(card).toContainText('সোহেল রানা');
  await expect(card.locator('a[href="tel:+8801751000301"]')).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);

  // A route on it; saving opens the route's page.
  await page.goto('/transport');
  await page.getByTestId('new-route').click();
  const routeDialog = page.getByTestId('route-dialog');
  await routeDialog.locator('#route-name').fill(routeName);
  const option = await routeDialog
    .locator('#route-vehicle option', { hasText: number })
    .getAttribute('value');
  await routeDialog.locator('#route-vehicle').selectOption(option!);
  await routeDialog.getByRole('button', { name: 'সংরক্ষণ' }).click();
  await expect(page.getByTestId('route-name')).toHaveText(routeName);

  // Two stops, in order, with their pickup times.
  for (const [name, pickup] of [
    ['উত্তরা ৭ নম্বর সেক্টর', '06:50'],
    ['জসীমউদ্দীন রোড', '07:05'],
  ] as const) {
    await page.getByTestId('add-stop').click();
    const stopDialog = page.getByTestId('stop-dialog');
    await stopDialog.locator('#stop-name').fill(name);
    await stopDialog.locator('#stop-pickup').fill(pickup);
    await stopDialog.getByRole('button', { name: 'সংরক্ষণ' }).click();
    await expect(stopDialog).toBeHidden();
  }
  await expect(page.getByTestId('stop-row')).toHaveCount(2);
  await expect(page.getByTestId('stop-row').first()).toContainText('উত্তরা ৭ নম্বর সেক্টর');

  // Rafi to the first stop, found by his name.
  await page.getByTestId('assign').click();
  await page.locator('#assign-q').fill('রাফি');
  await page.locator('#assign-q').press('Enter');
  const rafi = page.getByTestId('candidate-list').locator('li').filter({ hasText: 'রাফি আহমেদ' });
  await expect(rafi).toBeVisible();
  await rafi.getByTestId('pick-student').check();
  expect(await findLayoutProblems(page)).toEqual([]);
  await page.getByTestId('assign-submit').click();

  // Back on the route: he rides from the first stop.
  await expect(page.getByTestId('route-name')).toHaveText(routeName);
  const roster = page.getByTestId('roster');
  await expect(roster.getByTestId('rider-row')).toHaveCount(1);
  await expect(roster).toContainText('রাফি আহমেদ');
  await expect(roster).toContainText('উত্তরা ৭ নম্বর সেক্টর');
  expect(await findLayoutProblems(page)).toEqual([]);

  // His page shows the route.
  await roster.getByRole('link', { name: 'রাফি আহমেদ', exact: true }).click();
  await expect(page.getByTestId('student-transport')).toContainText(routeName);
  await page.goBack();

  // The driver's print: the route, its vehicle and the student under his stop.
  await page.getByTestId('open-print').click();
  const sheet = page.getByTestId('transport-print');
  await expect(sheet).toContainText(routeName);
  await expect(sheet).toContainText(number);
  await expect(sheet).toContainText('রাফি আহমেদ');
  await expect(sheet).toContainText('অভিভাবকের মোবাইল');
  await expect(page.getByTestId('print-now')).toBeEnabled();
  expect(await findLayoutProblems(page)).toEqual([]);

  // Rafi's guardian: the child's card shows the route, the stop, the time and the driver to call.
  await logout(page);
  await otpLoginWithBanglaDigits(page, DEMO.rafiGuardian);
  await expect(page).toHaveURL(/\/dashboard$/);
  const line = page.getByTestId('child-transport-line');
  await expect(line).toContainText(routeName);
  await expect(line).toContainText('উত্তরা ৭ নম্বর সেক্টর');
  await expect(line).toContainText('সোহেল রানা');
  await expect(line.locator('a[href="tel:+8801751000301"]')).toBeVisible();
  expect(await findLayoutProblems(page)).toEqual([]);
});
