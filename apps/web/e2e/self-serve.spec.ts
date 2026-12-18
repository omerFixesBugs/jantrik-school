import { expect, test } from '@playwright/test';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';

// Phase 2 item 1, self-serve UX (docs/plans/phase2.md → P2-1): the owner's setup checklist ("x of
// n", the next step, hidden and shown again), a module the institute does not have (its page says
// what it does; the owner asks Jantrik for a trial, which switches nothing on) and the plan page.
// The Alo coaching centre's owner: ATTENDANCE, FEES and EXAMS, so Hifz is not in its plan. One
// sign-in for the whole file.

// Set once the test has shown the checklist again. Otherwise afterAll shows it through the API
// (a second sign-in only then), so a failure in between never leaves Alo's checklist hidden for
// the specs that run later.
let shownAgain = false;
test.afterAll(async () => {
  if (shownAgain) return;
  await api(await apiLogin(DEMO.aloOwner), '/setup/checklist', {
    method: 'PUT',
    json: { hidden: false },
  });
});

test('the owner: checklist, a locked module, a trial request and the plan page', async ({
  page,
}) => {
  await passwordLogin(page, DEMO.aloOwner);
  await expect(page).toHaveURL(/\/dashboard$/);

  // "x of n done" and a link to the next step; no trial banner (Alo is not in a trial).
  const steps = page.getByTestId('getting-started');
  await expect(steps.getByTestId('checklist-progress')).toHaveText(
    /^[০-৯]+টির মধ্যে [০-৯]+টি সম্পন্ন$/,
  );
  await expect(steps.getByTestId('checklist-next')).toHaveAttribute(
    'href',
    /^\/(setup|staff|students|attendance|fees|exams)/,
  );
  await expect(page.getByTestId('trial-banner')).toHaveCount(0);

  // Hidden for the institute: gone from the dashboard, after a reload too.
  await steps.getByTestId('hide-checklist').click();
  await expect(page.getByTestId('getting-started')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('institute-name')).toBeVisible();
  await expect(page.getByTestId('getting-started')).toHaveCount(0);

  // A deep link to a module the institute does not have: what it is, and the owner's request.
  await page.goto('/hifz');
  const locked = page.getByTestId('locked-module');
  await expect(locked.getByRole('heading', { level: 2 })).toHaveText('হিফয');
  await expect(locked).toContainText('আপনার প্ল্যানে নেই');
  await expect(locked).toContainText('মুখস্থ পারা');
  await locked.getByTestId('request-trial-HIFZ').click();
  await expect(locked.getByTestId('trial-requested-HIFZ')).toContainText(
    'তারিখে ট্রায়ালের অনুরোধ করা হয়েছে',
  );
  // Nothing was switched on: the sidebar still has no Hifz.
  await expect(page.getByRole('navigation').getByRole('link', { name: 'হিফয' })).toHaveCount(0);

  // The plan page: every module, the request remembered, the checklist shown again.
  await locked.getByRole('link', { name: 'সব মডিউল দেখুন' }).click();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByTestId('module-ATTENDANCE')).toContainText('চালু');
  await expect(page.getByTestId('module-HIFZ')).toContainText('আপনার প্ল্যানে নেই');
  await expect(page.getByTestId('trial-requested-HIFZ')).toBeVisible();
  await expect(page.getByTestId('request-trial-DIARY')).toBeVisible();
  const shown = page.getByRole('switch', { name: 'ড্যাশবোর্ডে দেখান' });
  await expect(shown).not.toBeChecked();
  // A switch that saves at once: click, as the Hifz settings spec does (check() reads the state
  // before React has rendered the saving value).
  await shown.click();
  await expect(page.getByText('সংরক্ষণ করা হয়েছে').first()).toBeVisible();
  await expect(shown).toBeEnabled();
  await expect(shown).toBeChecked();
  shownAgain = true;

  await page.goto('/dashboard');
  await expect(page.getByTestId('getting-started')).toBeVisible();
});
