import { expect, test } from '@playwright/test';
import { formatDateInput, todayIn, toBanglaDigits } from '@jantrik/shared';
import { api, apiLogin, DEMO, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Phase 2 item 3 (the admission CRM): the office adds an enquiry from a phone call (a second one
// for the same child is refused), the counselor logs the call and sets today's follow-up, sees it
// on today's calls with a call button, and the office converts it into an application.

interface Cycle {
  id: string;
}
interface Options {
  years: { id: string; isCurrent: boolean }[];
  classLevels: { id: string; nameBn: string }[];
}

test('admission enquiry: office adds → counselor logs a call and a follow-up → office converts', async ({
  browser,
}, testInfo) => {
  test.setTimeout(200_000);
  // Its own phone and birth registration number per run (a retry must not be a duplicate).
  const n = String((Date.now() + testInfo.retry) % 1e6).padStart(6, '0');
  const phone = `01913${n}`;
  const shownPhone = `${phone.slice(0, 5)}-${phone.slice(5)}`;
  const child = 'রাইসা ইসলাম';
  const today = todayIn('Asia/Dhaka');

  // An open cycle for class 6. It opens before the other specs' cycles, so their class pickers
  // (newest first) keep their own class at the top.
  const owner = await apiLogin(DEMO.shaplaOwner);
  const options = await api<Options>(owner, '/admission/options');
  const cycle = await api<Cycle>(owner, '/admission/cycles', {
    method: 'POST',
    json: {
      academicYearId: options.years.find((y) => y.isCurrent)!.id,
      nameBn: 'ভর্তি জিজ্ঞাসা (e2e)',
      opensAt: '2025-12-01T00:00:00+06:00',
      closesAt: '2030-12-31T00:00:00+06:00',
    },
  });
  const class6 = options.classLevels.find((c) => c.nameBn === 'ষষ্ঠ শ্রেণি')!;
  await api(owner, `/admission/cycles/${cycle.id}/classes`, {
    method: 'PUT',
    json: { classes: [{ classLevelId: class6.id }] },
  });
  await api(owner, `/admission/cycles/${cycle.id}/status`, {
    method: 'POST',
    json: { status: 'OPEN' },
  });

  // Each person signs in once, in their own browser.
  const officeContext = await browser.newContext();
  const counselorContext = await browser.newContext();
  try {
    const office = await officeContext.newPage();
    await passwordLogin(office, DEMO.shaplaOwner);
    await expect(office).toHaveURL(/\/dashboard$/);

    // An address whose lead id is no id: "not found", and nothing asked of the API with it.
    const calls: string[] = [];
    office.on('request', (r) => {
      if (r.url().includes('/api/')) calls.push(new URL(r.url()).pathname);
    });
    await office.goto('/admission/applications/new?lead=../../students/x');
    await expect(office.getByTestId('lead-not-found')).toBeVisible();
    await office.goto('/admission/leads/not-an-id');
    await expect(office.getByTestId('lead-not-found')).toBeVisible();
    expect(calls.filter((c) => c.includes('/students') || c.includes('/admission/leads/'))).toEqual(
      [],
    );

    // The office: a new enquiry, phone first (typed with Bangla digits), given to Nasrin.
    await office.goto('/admission');
    await office.getByTestId('leads-link').click();
    await expect(office).toHaveURL(/\/admission\/leads$/);
    await office.getByTestId('new-lead').click();
    const fillLead = async () => {
      await office.locator('#lead-phone').fill(toBanglaDigits(phone));
      await office.locator('#lead-child').fill(child);
      await office.locator('#lead-guardian').fill('জাহিদ ইসলাম');
      await office.locator('#lead-class').selectOption({ label: 'ষষ্ঠ শ্রেণি' });
      await office.locator('#lead-source').selectOption({ label: 'ফেসবুক' });
    };
    await fillLead();
    await office.locator('#lead-counselor').selectOption({ label: 'নাসরিন আক্তার' });
    await office.getByTestId('save-lead').click();
    await expect(office).toHaveURL(/\/admission\/leads\/[0-9a-f-]{36}$/);
    const leadId = /\/admission\/leads\/([0-9a-f-]{36})$/.exec(office.url())![1]!;
    await expect(office.getByTestId('lead-stage')).toHaveAttribute('data-stage', 'NEW');
    await expect(office.getByTestId('call-link')).toHaveAttribute(
      'href',
      `tel:+880${phone.slice(1)}`,
    );

    // The same family asking again about the same child: refused, with a link to the first.
    await office.goto('/admission/leads/new');
    await fillLead();
    await office.getByTestId('save-lead').click();
    const duplicate = office.getByTestId('lead-duplicate');
    await expect(duplicate).toBeVisible();
    await expect(duplicate.getByRole('link')).toHaveAttribute('href', `/admission/leads/${leadId}`);

    // The office opens the edit dialog and leaves it open while the counselor works the enquiry.
    await office.goto(`/admission/leads/${leadId}`);
    await expect(office.getByTestId('lead-stage')).toHaveAttribute('data-stage', 'NEW');
    const officeReadAt = Date.now();
    await office.getByTestId('lead-edit').click();
    const editDialog = office.getByTestId('lead-edit-dialog');
    await expect(editDialog).toBeVisible();

    // The counselor (a teacher): finds it from the menu, without a follow-up date yet.
    const counselor = await counselorContext.newPage();
    await passwordLogin(counselor, DEMO.shaplaTeacher);
    await expect(counselor).toHaveURL(/\/dashboard$/);
    await counselor.getByRole('link', { name: 'ভর্তি ফলো-আপ' }).first().click();
    await expect(counselor).toHaveURL(/\/admission\/follow-ups$/);
    await counselor.getByRole('link', { name: /ফলো-আপের তারিখ নেই/ }).click();
    await expect(counselor).toHaveURL(/followUp=none/);
    await counselor.getByRole('link', { name: child, exact: true }).click();
    await expect(counselor).toHaveURL(new RegExp(`/admission/leads/${leadId}$`));
    // A counselor works the enquiry but neither edits, reassigns nor converts it.
    await expect(counselor.getByTestId('lead-convert')).toHaveCount(0);
    await expect(counselor.getByTestId('lead-edit')).toHaveCount(0);

    // The call: what was said, and a follow-up today (the date typed with Bangla digits).
    await counselor
      .locator('#contact-note')
      .fill('শনিবার স্কুল দেখতে আসবেন; বেতনের কথা জানতে চেয়েছেন।');
    await counselor.locator('#contact-next').fill(formatDateInput(today, 'bn'));
    await counselor.getByTestId('save-contact').click();
    await expect(counselor.getByTestId('lead-stage')).toHaveAttribute('data-stage', 'CONTACTED');
    const timeline = counselor.getByTestId('lead-activities');
    await expect(timeline).toContainText('শনিবার স্কুল দেখতে আসবেন');
    await expect(timeline).toContainText('নাসরিন আক্তার');
    expect(await findLayoutProblems(counselor)).toEqual([]);

    // Today's calls: the enquiry, with its number as a call button.
    await counselor.goto('/admission/follow-ups');
    const dueToday = counselor.getByTestId('follow-ups-today');
    await expect(dueToday).toContainText(child);
    await expect(dueToday.getByTestId('call-link')).toContainText(shownPhone);

    // Back on the office's open dialog: a reconnect reads the lead again once its copy is stale
    // (30 s), bringing in the counselor's call. Saving the dialog, made on the older copy, is
    // 409 STALE (said, and the lead shown again), never a save over the newer one.
    await office.waitForTimeout(Math.max(0, officeReadAt + 31_000 - Date.now()));
    const reread = office.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname.endsWith(`/admission/leads/${leadId}`),
    );
    await officeContext.setOffline(true);
    await officeContext.setOffline(false);
    await reread;
    await expect(office.getByTestId('lead-stage')).toHaveAttribute('data-stage', 'CONTACTED');
    await editDialog.locator('#edit-note').fill('বড় ভাই এই প্রতিষ্ঠানে পড়ে।');
    await editDialog.getByRole('button', { name: 'সংরক্ষণ' }).click();
    await expect(
      office.getByText('এর মধ্যে অন্য কেউ এই জিজ্ঞাসাটি বদলেছেন।', { exact: false }),
    ).toBeVisible();
    await expect(editDialog).toBeHidden();

    // The office converts it: the walk-in form opens pre-filled, only class 6 to choose.
    await office.goto(`/admission/leads/${leadId}`);
    await expect(office.getByTestId('lead-activities')).toContainText('শনিবার স্কুল দেখতে আসবেন');
    await office.getByTestId('lead-convert').click();
    await expect(office).toHaveURL(new RegExp(`/admission/applications/new\\?lead=${leadId}$`));
    await expect(office.getByTestId('from-lead')).toContainText(child);
    await expect(office.locator('#nameBn')).toHaveValue(child);
    await expect(office.locator('#guardianNameBn')).toHaveValue('জাহিদ ইসলাম');
    await expect(office.locator('#phone')).toHaveValue(phone);
    await expect(office.locator('#cycleClassId option')).toHaveCount(2);
    await office.locator('#dateOfBirth').fill('০১/০৩/২০১৪');
    await office.locator('#gender').selectOption('FEMALE');
    await office.locator('#birthRegistrationNo').fill(toBanglaDigits(`20142692512${n}`));
    await office.getByTestId('save-application').click();
    await expect(office).toHaveURL(/\/admission\/applications\/[0-9a-f-]{36}$/);

    // The enquiry is now applied, linked to its application, and off the counselor's list.
    await office.goto(`/admission/leads/${leadId}`);
    await expect(office.getByTestId('lead-stage')).toHaveAttribute('data-stage', 'APPLIED');
    await expect(office.getByTestId('lead-application')).toBeVisible();
    await counselor.reload();
    await expect(counselor.getByTestId('follow-ups-today')).not.toContainText(child);
  } finally {
    await officeContext.close();
    await counselorContext.close();
  }
});
