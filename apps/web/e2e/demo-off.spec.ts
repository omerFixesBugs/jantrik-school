import { expect, test } from '@playwright/test';

// Every build but the demo server's (NEXT_PUBLIC_JANTRIK_DEMO=1) leaves the demo out: no "Try
// Jantrik" page, no demo inbox, no one-tap banner on the sign-in page, no "Demo" strip.
test('the demo pages, banner and strip exist only on the demo build', async ({ page }) => {
  for (const path of ['/demo', '/demo/inbox']) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
  }
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('a[href="/demo"], a[href="/demo/inbox"]')).toHaveCount(0);
});
