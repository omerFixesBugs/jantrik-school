import type { KioskView, PersonCardsList } from '@jantrik/shared';
import { expect, test, type Page } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// The card kiosk's pages (phase 2 item 9b-2): the owner opens the demo's kiosk from the picker,
// presses Start and taps cards on a simulated USB reader (it types the number fast, then Enter):
// slow typing is ignored, a tap records an entry, the same card again is a repeat, an unassigned
// card is unknown, a tap while offline is saved and sent once the network is back. Then tap to
// assign gives a card and undoes it. One sign-in for the whole file; the demo kiosk records
// entries only while it runs (BOTH would depend on the hour), and every card it gives is ended at
// the end (after a failure too).

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1366, height: 768 } });

/** The demo's cards (packages/db/src/seed/demo-devices.ts): the first two students by code. */
const FIRST = '3510000101';
const SECOND = '3510000102';
/** Numbers nobody holds, new on every run. */
const STAMP = Date.now().toString().slice(-8);
const UNKNOWN = `79${STAMP}`;
const ASSIGNED = `78${STAMP}`;

/** A USB reader: the whole number well within the reader check's half second, then Enter. */
async function tap(page: Page, cardNo: string) {
  await page.keyboard.type(cardNo, { delay: 2 });
  await page.keyboard.press('Enter');
}

/** The demo's kiosk (it records both directions, by the clock). */
async function demoKiosk(owner: string): Promise<KioskView> {
  const kiosks = await api<KioskView[]>(owner, '/attendance/kiosks');
  const kiosk = kiosks.find((k) => k.name === 'অফিসের কার্ড কিয়স্ক');
  if (!kiosk) throw new Error('The demo kiosk is missing');
  return kiosk;
}

const setDirection = (owner: string, id: string, direction: 'IN' | 'BOTH') =>
  api(owner, `/attendance/devices/${id}`, { method: 'PATCH', json: { direction } });

test.afterAll(async () => {
  const owner = await apiLogin(DEMO.shaplaOwner);
  // Two cleanups, each run even if the other fails.
  try {
    await setDirection(owner, (await demoKiosk(owner)).id, 'BOTH');
  } finally {
    const { cards } = await api<PersonCardsList>(owner, `/attendance/cards?q=${ASSIGNED}`);
    for (const card of cards.filter((c) => c.cardNo === ASSIGNED && !c.endedAt)) {
      await api(owner, `/attendance/cards/${card.id}/end`, {
        method: 'POST',
        json: { reason: 'MISTAKE', updatedAt: card.updatedAt },
      });
    }
  }
});

test('the card kiosk: open, taps, a repeat, unknown, offline and back, then tap to assign', async ({
  page,
  context,
}) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  const kiosk = await demoKiosk(owner);
  await setDirection(owner, kiosk.id, 'IN');
  const holderOf = async (cardNo: string) => {
    const { cards } = await api<PersonCardsList>(owner, `/attendance/cards?q=${cardNo}`);
    const holder = cards.find((c) => c.cardNo === cardNo && !c.endedAt)!.holder;
    return holder.nameBn ?? holder.name;
  };
  const first = await holderOf(FIRST);

  await passwordLogin(page, DEMO.shaplaOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  await test.step('the sidebar leads to the picker; the kiosk opens without the shell', async () => {
    await page.getByRole('link', { name: 'কার্ড কিয়স্ক', exact: true }).first().click();
    await expect(page).toHaveURL(/\/attendance\/kiosk$/);
    const card = page.getByTestId('kiosk-card').filter({ hasText: kiosk.name });
    await expect(card.getByTestId('kiosk-assign')).toBeVisible();
    await card.getByTestId('kiosk-open').click();
    await expect(page).toHaveURL(new RegExp(`/attendance/kiosk/${kiosk.id}$`));
    await expect(page.getByTestId('kiosk-start')).toContainText(kiosk.name);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await page.getByTestId('kiosk-start-button').click();
    await expect(page.getByTestId('kiosk-panel')).toHaveAttribute('data-kind', 'WAITING');
  });

  const panel = page.getByTestId('kiosk-panel');

  await test.step('typing by hand is ignored: only a reader is that fast', async () => {
    await page.keyboard.type(FIRST, { delay: 120 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    await expect(panel).toHaveAttribute('data-kind', 'WAITING');
  });

  await test.step('a tap records an entry with the name; again, a repeat', async () => {
    await tap(page, FIRST);
    // A retry of this test within the repeat minutes finds the first run's entry: a repeat. The
    // name still proves the lookup.
    await expect(panel).toHaveAttribute('data-kind', /^(IN|REPEAT)$/);
    await expect(panel.getByTestId('kiosk-name')).toHaveText(first);
    await expect(panel.getByTestId('kiosk-facts')).toBeVisible();
    await tap(page, FIRST);
    await expect(panel).toHaveAttribute('data-kind', 'REPEAT');
    await expect(panel.getByTestId('kiosk-name')).toHaveText(first);
    await expect(page.getByTestId('kiosk-recent').locator('li')).toHaveCount(2);
  });

  await test.step('the kiosk fits 1366×768, 1280×800 and 800×1280', async () => {
    await tap(page, FIRST);
    await expect(panel).toHaveAttribute('data-kind', 'REPEAT');
    // Start went full screen; the browser resizes only a normal window.
    await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen() : null));
    for (const size of [
      { width: 1366, height: 768 },
      { width: 1280, height: 800 },
      { width: 800, height: 1280 },
    ]) {
      await page.setViewportSize(size);
      expect(await findLayoutProblems(page), `${size.width}×${size.height}`).toEqual([]);
    }
    await page.setViewportSize({ width: 1366, height: 768 });
  });

  await test.step('an unassigned card is unknown, with its last four digits', async () => {
    await tap(page, UNKNOWN);
    await expect(panel).toHaveAttribute('data-kind', 'UNKNOWN_CARD');
    await expect(panel.getByTestId('kiosk-outcome')).toContainText(UNKNOWN.slice(-4));
  });

  await test.step('offline: saved, will send; back online, it is sent', async () => {
    await context.setOffline(true);
    await tap(page, SECOND);
    await expect(panel).toHaveAttribute('data-kind', 'QUEUED');
    await expect(panel.getByTestId('kiosk-outcome')).toContainText(SECOND.slice(-4));
    await expect(page.getByTestId('kiosk-queued')).toBeVisible();
    await expect(page.getByTestId('language-toggle')).toBeDisabled();
    await context.setOffline(false);
    await expect(page.getByTestId('kiosk-queued')).toBeHidden();
    // Stored: the same card now is a repeat of it.
    await tap(page, SECOND);
    await expect(panel).toHaveAttribute('data-kind', 'REPEAT');
    await expect(panel.getByTestId('kiosk-name')).toHaveText(await holderOf(SECOND));
  });

  await test.step('holding the corner for three seconds asks, then leaves', async () => {
    const corner = page.getByTestId('kiosk-leave-corner');
    // A quick touch does nothing.
    await corner.click();
    await expect(page.getByTestId('kiosk-leave-dialog')).toBeHidden();
    const box = (await corner.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(3_200);
    await page.mouse.up();
    await page.getByTestId('kiosk-leave-confirm').click();
    await expect(page).toHaveURL(/\/attendance\/kiosk$/);
  });

  await test.step('tap to assign: a card for the first without one, then undo', async () => {
    await page
      .getByTestId('kiosk-card')
      .filter({ hasText: kiosk.name })
      .getByTestId('kiosk-assign')
      .click();
    await expect(page).toHaveURL(new RegExp(`/attendance/kiosk/${kiosk.id}/assign$`));
    const who = page.locator('#assign-who');
    await expect(who).toBeEnabled();
    await expect(who.locator('option')).not.toHaveCount(2);
    // The first section whose list has someone without a card.
    const options = await who
      .locator('option')
      .evaluateAll((os) =>
        os.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== '' && v !== 'staff'),
      );
    let name: string | null = null;
    for (const value of options) {
      await who.selectOption(value);
      await expect(
        page.getByTestId('assign-prompt').or(page.getByTestId('assign-empty')),
      ).toBeVisible();
      const current = page.locator('[data-testid="assign-row"][aria-current="true"]');
      if ((await current.count()) === 1) {
        name = (await current.locator('td').nth(1).locator('span').first().textContent())!;
        break;
      }
    }
    if (!name) throw new Error('No demo student without a card');
    await expect(page.getByTestId('assign-prompt')).toContainText(name);
    await page.getByTestId('assign-card').click();
    await tap(page, ASSIGNED);
    const said = page.getByTestId('assign-said');
    await expect(said).toContainText(ASSIGNED);
    await expect(said).toContainText(name);
    const row = page.getByTestId('assign-row').filter({ hasText: name });
    await expect(row).toContainText(ASSIGNED);
    // On to the next person without a card.
    await expect(page.getByTestId('assign-prompt')).not.toContainText(name);

    await page.getByTestId('assign-undo').click();
    await expect(said).toContainText(ASSIGNED);
    await expect(page.getByTestId('assign-prompt')).toContainText(name);
    await expect(row).not.toContainText(ASSIGNED);
    const { cards } = await api<PersonCardsList>(
      owner,
      `/attendance/cards?q=${ASSIGNED}&status=ALL`,
    );
    expect(cards.map((c) => [c.cardNo, c.endReason])).toEqual([[ASSIGNED, 'MISTAKE']]);

    // A card someone holds names them and stays theirs.
    await page.getByTestId('assign-card').click();
    await tap(page, FIRST);
    await expect(said).toContainText(first);
    await expect(page.getByTestId('assign-prompt')).toContainText(name);
  });
});
