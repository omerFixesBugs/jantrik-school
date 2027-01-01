import { expect, test, type Page, type Route } from '@playwright/test';
import { toBanglaDigits } from '@jantrik/shared';
import { findContrastProblems } from './contrast-check';
import { api, apiLogin, DEMO, readOtp } from './helpers';
import { findLayoutProblems } from './layout-check';

// Self-serve step 6b: the public sign-up pages (/start; docs/plans/self-serve-saas.md → "Part 2
// as built: the /start pages (6b)"). Sign-up is open in jantrik_e2e only (global-setup.ts,
// SS-6b.11). Every request comes from this machine, one address: 6a takes 3 sign-ups from an
// address a Dhaka day before it queues the next, so this file makes two for real (a fresh phone
// each, per attempt); closed, the failures and the waiting answer are mocked.

const PHONE_VIEW = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** Text under AA and layout problems: none (the light theme, the default). */
async function expectClean(page: Page, where: string) {
  const contrast = await findContrastProblems(page);
  expect.soft(contrast, `${where}: text under AA: ${JSON.stringify(contrast)}`).toEqual([]);
  const layout = await findLayoutProblems(page);
  expect.soft(layout, `${where}: ${JSON.stringify(layout)}`).toEqual([]);
}

/** The phone and its code, in Bangla digits; returns the sign-up token the verify gave. */
async function proveThePhone(page: Page, phone: string, words: Words): Promise<string> {
  await page.getByLabel(words.phone, { exact: true }).fill(toBanglaDigits(phone));
  await page.getByTestId('turnstile-standin').check();
  await page.getByRole('button', { name: words.sendCode }).click();
  await expect(page.getByRole('heading', { name: words.codeTitle })).toBeFocused();
  const code = await readOtp(phone);
  await page.getByLabel(words.code).pressSequentially(toBanglaDigits(code));
  const verified = page.waitForResponse((r) => r.url().endsWith('/public/signup/otp/verify'));
  await page.getByRole('button', { name: words.verify }).click();
  const answer = (await (await verified).json()) as { signupToken: string };
  await expect(page.getByRole('heading', { name: words.formTitle })).toBeFocused();
  await expect(page.getByTestId('start-form')).toBeVisible();
  return answer.signupToken;
}

interface Words {
  phone: string;
  sendCode: string;
  codeTitle: string;
  code: string;
  verify: string;
  formTitle: string;
}
const BN: Words = {
  phone: 'মোবাইল নম্বর',
  sendCode: 'কোড পাঠান',
  codeTitle: 'কোডটি লিখুন',
  code: 'সাইন আপ কোড',
  verify: 'এগিয়ে যান',
  formTitle: 'আপনার প্রতিষ্ঠানের তথ্য',
};
const EN: Words = {
  phone: 'Mobile number',
  sendCode: 'Send code',
  codeTitle: 'Enter the code',
  code: 'Sign-up code',
  verify: 'Continue',
  formTitle: 'About your institute',
};

/** The form ticket refuses a submit under 15 s after the code (6a, SS-6a.3). */
const TICKET_WAIT_MS = 15_000;

test.describe('in Bangla, on a phone', () => {
  test.use(PHONE_VIEW);

  test('the type from the link, a taken link name, then the setup wizard and /billing', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const phone = `0179900061${testInfo.retry}`;
    // SS-20: /start?type= picks the type (the madrasa's starting set, SS-17).
    await page.goto('/start?type=QAWMI');
    await expect(
      page.getByRole('heading', { level: 1, name: 'জান্ত্রিকে আপনার প্রতিষ্ঠান চালু করুন' }),
    ).toBeVisible();
    await expect(page.getByTestId('start-step')).toHaveText('ধাপ ১ / ৩');
    // The robot check loads when the number field is reached, not before.
    await expect(page.getByTestId('turnstile-standin')).toHaveCount(0);
    await expectClean(page, 'phone step 390');

    const token = await proveThePhone(page, phone, BN);
    await expect(page.getByTestId('start-step')).toHaveText('ধাপ ৩ / ৩');
    // The token lives in the page's memory only (SS-6b.6).
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href, document.cookie]),
    );
    expect(kept).not.toContain(token);

    const form = page.getByTestId('start-form');
    await expect(form.getByRole('radio', { name: 'কওমি মাদ্রাসা' })).toBeChecked();
    const modules = page.getByTestId('start-modules');
    await expect(modules.getByRole('checkbox', { name: 'মূল অংশ' })).toBeChecked();
    await expect(modules.getByRole('checkbox', { name: 'মূল অংশ' })).toBeDisabled();
    for (const m of ['ATTENDANCE', 'FEES', 'EXAMS', 'NOTICES', 'DOCUMENTS', 'HIFZ', 'BOARDING']) {
      await expect(page.getByTestId(`start-module-${m}`).getByRole('checkbox')).toBeChecked();
    }
    for (const m of ['ADMISSION', 'ONLINE_PAYMENTS', 'LIBRARY']) {
      await expect(page.getByTestId(`start-module-${m}`).getByRole('checkbox')).not.toBeChecked();
    }
    // Each module says what it does; the e2e list prices are ৳0: no price, no estimate (SS-6b.4).
    await expect(page.getByTestId('start-module-HIFZ')).toContainText('হিফয');
    await expect(modules).not.toContainText('৳');

    await page.getByLabel('আপনার নাম').fill('রহিমা খাতুন');
    await page.getByLabel('প্রতিষ্ঠানের নাম (বাংলায়)').fill('আলোর পথ মাদ্রাসা');
    await page.getByLabel('প্রতিষ্ঠানের নাম (ইংরেজিতে)').fill('Alor Poth Madrasa');
    const slug = page.getByLabel('লিংকের নাম');
    await expect(slug).toHaveValue('alor-poth-madrasa');
    // A link name the demo school has: refused at the submit, on its field, every value kept.
    await slug.fill('shapla-school');
    await page.getByLabel('আনুমানিক কতজন শিক্ষার্থী?').fill('২৫০');
    await expect(page.getByTestId('start-estimate')).toHaveText('');
    await page.getByTestId('start-terms').check();
    await expectClean(page, 'form 390');
    await page.waitForTimeout(TICKET_WAIT_MS);
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    await expect(page.getByText('এই লিংকের নাম আগেই নেওয়া হয়েছে। অন্য একটি দিন।')).toBeVisible();
    await expect(slug).toBeFocused();
    await expect(slug).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel('আপনার নাম')).toHaveValue('রহিমা খাতুন');
    await expect(page.getByLabel('আনুমানিক কতজন শিক্ষার্থী?')).toHaveValue('২৫০');
    await expect(page.getByTestId('start-terms')).toBeChecked();

    // Another name, the same token (6a frees it after a refusal): the institute is made.
    await slug.fill(`alor-poth-madrasa-${testInfo.retry}`);
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    await expect(page).toHaveURL(/\/setup\/welcome/);
    await expect(page.getByTestId('setup-wizard')).toBeVisible();

    // /billing's module picker, shared with /start (the list's prices made non-zero in the
    // answer only: the e2e list is all ৳0, so /billing offers no choice).
    await page.route('**/api/billing', async (route: Route) => {
      const response = await route.fetch();
      const view = (await response.json()) as {
        offer: { onSale: boolean; modulePrices: Record<string, number> } | null;
      };
      if (view.offer) {
        view.offer.onSale = true;
        view.offer.modulePrices = { ...view.offer.modulePrices, CORE: 1000, FEES: 500 };
      }
      await route.fulfill({ response, json: view });
    });
    await page.goto('/billing');
    const picker = page.getByTestId('billing-modules');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('checkbox', { name: 'মূল অংশ' })).toBeChecked();
    await expect(page.getByTestId('billing-module-FEES')).toContainText('৳');
    await expect(page.getByTestId('billing-module-LIBRARY')).toContainText('ফ্রি');
  });

  test('closed: one line, nothing asked', async ({ page }) => {
    await page.route('**/api/public/signup/options', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), open: false } });
    });
    await page.goto('/start');
    await expect(page.getByTestId('start-end-closed')).toContainText('এখন সাইন আপ বন্ধ আছে');
    await expect(page.getByLabel('মোবাইল নম্বর')).toHaveCount(0);
    await expect(page.getByTestId('start-step')).toHaveCount(0);
    await expectClean(page, 'closed 390');
  });

  test('mocked failures: the form’s own checks, saved, expired, then waiting for approval', async ({
    page,
  }) => {
    // The routes' answers are mocked: no SMS, no sign-up (the address's day stays for the others).
    await page.route('**/api/public/signup/otp', (route) =>
      route.fulfill({ status: 202, json: { expiresIn: 300 } }),
    );
    let tokens = 0;
    await page.route('**/api/public/signup/otp/verify', (route) => {
      tokens += 1;
      return route.fulfill({
        json: { signupToken: `token-${tokens}`, expiresIn: 1800, formTicket: 'ticket' },
      });
    });
    const sent: { token: string | null; body: Record<string, unknown> }[] = [];
    const answers = [
      { status: 503, json: { code: 'SIGNUP_UNFINISHED', message: 'x' } },
      { status: 401, json: { code: 'SIGNUP_TOKEN_INVALID', message: 'x' } },
      { status: 202, json: { outcome: 'PENDING_APPROVAL' } },
    ];
    await page.route('**/api/public/signup/submit', (route) => {
      sent.push({
        token: route.request().headers()['x-signup-token'] ?? null,
        body: route.request().postDataJSON() as Record<string, unknown>,
      });
      return route.fulfill(answers[sent.length - 1]!);
    });

    const code = async () => {
      await page.getByLabel('সাইন আপ কোড').pressSequentially('১২৩৪৫৬');
      await page.getByRole('button', { name: 'এগিয়ে যান' }).click();
      await expect(page.getByTestId('start-form')).toBeVisible();
    };
    await page.goto('/start');
    await page.getByLabel('মোবাইল নম্বর', { exact: true }).fill('01799000699');
    // The robot check first.
    await page.getByRole('button', { name: 'কোড পাঠান' }).click();
    await expect(page.getByText('আগে “আমি রোবট নই” ঘরে টিক দিন।')).toBeVisible();
    await page.getByTestId('turnstile-standin').check();
    await page.getByRole('button', { name: 'কোড পাঠান' }).click();
    await code();

    // Nothing filled: each field says why, and the first takes the focus.
    const form = page.getByTestId('start-form');
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    await expect(page.getByTestId('start-form-problem')).toHaveText(
      'কয়েকটি ঘর ঠিক করতে হবে; নিচে দেখানো আছে।',
    );
    await expect(page.getByLabel('আপনার নাম')).toBeFocused();
    await expect(page.getByText('প্রতিষ্ঠানের ধরন বেছে নিন।')).toBeVisible();
    await expect(page.getByText('এগোতে সেবার শর্তাবলি মেনে নিন।')).toBeVisible();
    expect(sent).toHaveLength(0);

    await page.getByLabel('আপনার নাম').fill('করিম উদ্দিন');
    await page.getByLabel('প্রতিষ্ঠানের নাম (বাংলায়)').fill('নতুন আলো স্কুল');
    await page.getByLabel('প্রতিষ্ঠানের নাম (ইংরেজিতে)').fill('Notun Alo School');
    await form.getByRole('radio', { name: 'কোচিং সেন্টার' }).check();
    // The Terms open in a new tab: this page keeps what was typed.
    await expect(form.getByRole('link', { name: /সেবার শর্তাবলি/ })).toHaveAttribute(
      'target',
      '_blank',
    );
    await page.getByTestId('start-terms').check();
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    // 503: saved, not finished; the same token sends it again (6a, SS-6a.30).
    await expect(page.getByTestId('start-unfinished')).toBeVisible();
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    // 401: the token ran out; the phone again, the number kept, then the same form.
    await expect(page.getByTestId('start-expired')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'আপনার মোবাইল নম্বর' })).toBeFocused();
    await expect(page.getByLabel('মোবাইল নম্বর', { exact: true })).toHaveValue('01799000699');
    await page.getByTestId('turnstile-standin').check();
    await page.getByRole('button', { name: 'কোড পাঠান' }).click();
    await code();
    await expect(page.getByLabel('আপনার নাম')).toHaveValue('করিম উদ্দিন');
    await expect(page.getByLabel('লিংকের নাম')).toHaveValue('notun-alo-school');
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();
    await expect(page.getByTestId('start-end-pending')).toContainText('আবেদন পেয়েছি');
    await expect(page.getByTestId('start-end-pending')).toContainText(
      'আমরা দেখে আপনাকে SMS-এ জানাব।',
    );
    await expect(page.getByRole('heading', { name: 'আবেদন পেয়েছি' })).toBeFocused();

    expect(sent.map((s) => s.token)).toEqual(['token-1', 'token-1', 'token-2']);
    expect(sent[2]!.body).toMatchObject({
      ownerName: 'করিম উদ্দিন',
      instituteNameBn: 'নতুন আলো স্কুল',
      instituteNameEn: 'Notun Alo School',
      slug: 'notun-alo-school',
      studentCount: null,
      formTicket: 'ticket',
      website: '',
      client: 'web',
      locale: 'bn',
    });
  });
});

test('in English: a teacher’s phone makes an institute, then signs in as always', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  // A person with an account (a teacher at the Alo coaching centre), made for this test, so no
  // later spec finds a seeded teacher owning a second institute.
  const phone = `0179900062${testInfo.retry}`;
  await api(await apiLogin(DEMO.aloOwner), '/staff', {
    method: 'POST',
    json: { phone, name: 'Nasrin Akter', roles: ['TEACHER'] },
  });

  const context = await browser.newContext({
    baseURL,
    locale: 'bn-BD',
    timezoneId: 'Asia/Dhaka',
    viewport: { width: 1366, height: 900 },
  });
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: baseURL! }]);
  const page = await context.newPage();
  try {
    await page.goto('/start');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Start your institute on Jantrik' }),
    ).toBeVisible();
    await proveThePhone(page, phone, EN);

    const form = page.getByTestId('start-form');
    await page.getByLabel('Your name').fill('Nasrin Akter');
    await page.getByLabel('Institute name in Bangla').fill('নাসরিন টিউটোরিয়াল হোম');
    await page.getByLabel('Institute name in English').fill('Nasrin Tutorial Home');
    await form.getByRole('radio', { name: 'Coaching Centre' }).check();
    await expect(page.getByLabel('Link name')).toHaveValue('nasrin-tutorial-home');
    await page.getByTestId('start-module-LIBRARY').getByRole('checkbox').check();
    await page.getByTestId('start-terms').check();
    await expectClean(page, 'form 1366 en');
    await page.waitForTimeout(TICKET_WAIT_MS);
    await form.getByTestId('turnstile-standin').check();
    await page.getByTestId('start-submit').click();

    // Made, and nobody signed in: their account may have a password of its own (SS-6a.35).
    const end = page.getByTestId('start-end-createdSignIn');
    await expect(end).toContainText('Your institute is ready.');
    await expect(end).toContainText('Sign in with a login code.');
    await expect(end).not.toContainText(/already/i);
    await expect(end.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    await expectClean(page, 'created, sign in 1366 en');
  } finally {
    await context.close();
  }
});
