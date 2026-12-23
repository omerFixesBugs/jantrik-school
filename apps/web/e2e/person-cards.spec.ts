import type { DevicePeopleList, PersonCards, PersonCardsList, StaffMember } from '@jantrik/shared';
import { expect, test } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';

// RFID cards (phase 2 item 9b-1): the owner adds a card on a student's page with a simulated USB
// reader (it types the number fast, then Enter), ends it with a reason, finds it on the cards
// page by a tap into the search, checks a reader on the Test reader box, previews and applies a
// CSV, and opens a staff member's cards from the staff list. One sign-in for the whole file.
// Every card this file adds is ended at the end (after a failure too), so later specs see the
// demo's cards as seeded.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1366, height: 900 } });

/** Two numbers nobody holds, new on every run (10 digits, as a reader types them). */
const STAMP = Date.now().toString().slice(-8);
const TAPPED = `71${STAMP}`;
const FROM_CSV = `72${STAMP}`;

test.afterAll(async () => {
  const owner = await apiLogin(DEMO.shaplaOwner);
  for (const number of [TAPPED, FROM_CSV]) {
    const { cards } = await api<PersonCardsList>(owner, `/attendance/cards?q=${number}`);
    for (const card of cards.filter((c) => c.cardNo === number && !c.endedAt)) {
      await api(owner, `/attendance/cards/${card.id}/end`, {
        method: 'POST',
        json: { reason: 'MISTAKE', updatedAt: card.updatedAt },
      });
    }
  }
});

test('cards: add by a reader tap, end, find, test a reader, a CSV, a staff member', async ({
  page,
}) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  // A student with a device ID and no card (the demo gives cards to the first ten by code).
  const { cards: held } = await api<PersonCardsList>(owner, '/attendance/cards?status=ALL');
  const holders = new Set(held.map((c) => c.holder.id));
  const { people } = await api<DevicePeopleList>(owner, '/attendance/device-people');
  const student = people.findLast(
    (p) => p.kind === 'STUDENT' && p.deviceUserId !== null && !holders.has(p.id),
  );
  if (!student || student.kind !== 'STUDENT') throw new Error('No demo student without a card');

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  await test.step('a reader tap on the student page adds the card', async () => {
    await page.goto(`/students/${student.id}`);
    const panel = page.getByTestId('profile-cards');
    await expect(panel.getByTestId('cards-none')).toBeVisible();
    await panel.getByTestId('card-input').click();
    // The reader pads to 12 digits and presses Enter: the zeros go, the card is added.
    await page.keyboard.type(`00${TAPPED}`, { delay: 10 });
    await expect(panel.getByTestId('card-preview')).toContainText(TAPPED);
    await page.keyboard.press('Enter');
    await expect(panel.locator(`[data-testid="card-active"][data-card="${TAPPED}"]`)).toBeVisible();
    await expect(panel.getByTestId('card-input')).toHaveValue('');
    await expect(panel.getByTestId('cards-device-id')).toContainText(student.deviceUserId!);
  });

  await test.step('ending it asks why, then lists it under the ended cards', async () => {
    const panel = page.getByTestId('profile-cards');
    await panel.getByTestId('card-end').click();
    const dialog = page.getByTestId('card-end-dialog');
    await expect(dialog.getByTestId('card-end-confirm')).toBeDisabled();
    await dialog.getByRole('radio').first().check();
    await dialog.getByTestId('card-end-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(panel.getByTestId('cards-none')).toBeVisible();
    const ended = panel.getByTestId('cards-ended');
    await ended.locator('summary').click();
    await expect(ended.locator(`[data-card="${TAPPED}"]`)).toBeVisible();
    const after = await api<PersonCards>(owner, `/attendance/cards/person?studentId=${student.id}`);
    expect(after.ended.map((c) => [c.cardNo, c.endReason])).toEqual([[TAPPED, 'LOST']]);
  });

  await test.step('the cards page finds the number from a tap into the search', async () => {
    await page.goto('/attendance/cards?status=ALL');
    await expect(page.getByTestId('cards-page')).toBeVisible();
    await page.getByTestId('cards-search').click();
    await page.keyboard.type(TAPPED, { delay: 10 });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`q=${TAPPED}`));
    const rows = page.getByTestId('cards-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-card', TAPPED);
    await expect(rows.first().getByTestId('cards-row-end')).toHaveCount(0);
  });

  await test.step('the Test reader box compares a tap with the printed number', async () => {
    await page.getByTestId('reader-tap').click();
    await page.keyboard.type(`000${TAPPED}`, { delay: 10 });
    await page.keyboard.press('Enter');
    // Enter moves on to the printed number.
    await expect(page.getByTestId('reader-printed')).toBeFocused();
    await expect(page.getByTestId('reader-result')).toHaveAttribute('data-result', 'READ');
    await page.keyboard.type('12345', { delay: 10 });
    await expect(page.getByTestId('reader-result')).toHaveAttribute('data-result', 'DIFFERENT');
    await page.getByTestId('reader-printed').fill(TAPPED);
    await expect(page.getByTestId('reader-result')).toHaveAttribute('data-result', 'MATCH');
  });

  await test.step('a CSV is previewed row by row, then its good rows added', async () => {
    await page.getByTestId('cards-csv').click();
    await page.getByTestId('cards-csv-upload').click();
    const dialog = page.getByTestId('cards-import');
    await dialog.getByTestId('cards-file').setInputFiles({
      name: 'cards.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `student_code,card_no\r\n${student.studentCode},${FROM_CSV}\r\nNOPE-0000,123456\r\n`,
      ),
    });
    await dialog.getByTestId('cards-check').click();
    await expect(dialog.getByTestId('cards-preview')).toBeVisible();
    await expect(dialog.locator('[data-testid="cards-preview-row"][data-status="OK"]')).toHaveCount(
      1,
    );
    await expect(
      dialog.locator('[data-testid="cards-preview-row"][data-status="ERROR"]'),
    ).toHaveCount(1);
    await dialog.getByTestId('cards-apply').click();
    await expect(dialog).toBeHidden();
    const after = await api<PersonCards>(owner, `/attendance/cards/person?studentId=${student.id}`);
    expect(after.active.map((c) => c.cardNo)).toEqual([FROM_CSV]);
  });

  await test.step("a staff member's cards open from the staff list", async () => {
    const staff = await api<StaffMember[]>(owner, '/staff');
    const nasrin = staff.find((m) => m.phone.endsWith('1711000002'))!;
    const cards = await api<PersonCards>(
      owner,
      `/attendance/cards/person?staffUserId=${nasrin.userId}`,
    );
    expect(cards.active.length).toBeGreaterThan(0);
    await page.goto('/staff');
    await page
      .locator(`[data-testid="staff-card"][data-user-id="${nasrin.userId}"]`)
      .getByTestId('staff-cards-open')
      .click();
    const dialog = page.getByTestId('staff-cards');
    await expect(
      dialog.locator(`[data-testid="card-active"][data-card="${cards.active[0]!.cardNo}"]`),
    ).toBeVisible();
  });
});
