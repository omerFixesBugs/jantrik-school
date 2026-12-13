import { expect, test } from '@playwright/test';
import type {
  DocumentTemplateDetail,
  FeeStudentHit,
  IssuedDocumentPage,
  IssuedDocumentPrint,
} from '@jantrik/shared';
import { DEMO, api, apiLogin, passwordLogin } from './helpers';
import { findLayoutProblems } from './layout-check';

// Workload item 1 (13 Dec 2026): the QR on a student's ID card opens their fee ledger. A USB
// scanner types the card's verification URL (and Enter) into the counter's search; a phone reads
// it with the camera (the browser's BarcodeDetector, faked here: headless Chromium has none). A
// cancelled card and another QR say so, and the card's code never goes into the address.

const ACCOUNTANT = '01711000004';
/** Arpita (6 ক): the counter spec finds her by ID; here only her card is scanned. */
const STUDENT_CODE = 'SHS-2026-0003';

test('a scanned ID card opens the ledger; a cancelled or unknown card says so', async ({
  page,
}) => {
  test.slow();
  const owner = await apiLogin(DEMO.shaplaOwner);
  const [student] = await api<FeeStudentHit[]>(owner, `/fees/students?q=${STUDENT_CODE}`);
  expect(student, `${STUDENT_CODE} is in the seed`).toBeDefined();
  const liveCards = async () =>
    (
      await api<IssuedDocumentPage>(
        owner,
        `/documents/issued?studentId=${student!.id}&kind=ID_CARD&state=VALID`,
      )
    ).items;
  const revokeAll = async () => {
    for (const d of await liveCards()) {
      await api(owner, `/documents/issued/${d.id}/revoke`, {
        method: 'POST',
        json: { reason: 'CANCELLED' },
      });
    }
  };
  // A run of its own: no live card left from an earlier attempt (a retry).
  await revokeAll();
  const template = await api<DocumentTemplateDetail>(owner, '/documents/templates', {
    method: 'POST',
    json: { presetKey: 'id-card-landscape-bn' },
  });
  const liveCard = async () => (await liveCards())[0]!;
  const urlOf = async (id: string) =>
    (await api<IssuedDocumentPrint>(owner, `/documents/issued/${id}/print`, { method: 'POST' }))
      .verifyUrl;

  try {
    // A card, then a lost one: the old card is cancelled and a new one printed.
    await api(owner, '/documents/id-cards/issue', {
      method: 'POST',
      json: { templateId: template.id, studentIds: [student!.id] },
    });
    const first = await liveCard();
    const oldUrl = await urlOf(first.id);
    await api(owner, `/documents/issued/${first.id}/reissue`, {
      method: 'POST',
      json: { reason: 'LOST' },
    });
    const url = await urlOf((await liveCard()).id);

    await page.setViewportSize({ width: 1366, height: 900 });
    await passwordLogin(page, ACCOUNTANT);
    await expect(page).toHaveURL(/\/dashboard$/);

    // ── A USB scanner at the desk: it types the URL and Enter ──
    await page.goto('/fees');
    const search = page.getByTestId('fees-search');
    await search.pressSequentially(`${url}\n`, { delay: 5 });
    await expect(page).toHaveURL(new RegExp(`/fees/students/${student!.id}$`));
    await expect(page.getByTestId('fees-ledger')).toBeVisible();

    // The cancelled card, and a code no card has. The code never goes into the address: a name
    // is there first, and the debounced update after the scan clears it.
    const q = () => new URL(page.url()).searchParams.get('q');
    await page.goto('/fees');
    await search.fill(STUDENT_CODE);
    await expect.poll(q).toBe(STUDENT_CODE);
    await search.fill(oldUrl);
    await expect(page.getByTestId('fees-card-revoked')).toBeVisible();
    await expect.poll(q).toBeNull();
    expect(page.url()).not.toContain('/v/');
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('card-revoked-bn-1366.png') });
    await search.fill(oldUrl.replace(/\/v\/.*$/, `/v/${'0'.repeat(26)}`));
    await expect(page.getByTestId('fees-card-not-found')).toBeVisible();

    // A name still searches as before.
    await search.fill(STUDENT_CODE);
    await expect(
      page.locator(`[data-testid="fees-hit"][data-code="${STUDENT_CODE}"]`),
    ).toBeVisible();

    // ── A phone's camera: another QR is passed over, the card's opens the ledger ──
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((card: string) => {
      class FakeReader {
        static getSupportedFormats() {
          return Promise.resolve(['qr_code']);
        }
        detect() {
          return Promise.resolve([{ rawValue: 'https://example.com/pay' }, { rawValue: card }]);
        }
      }
      Object.assign(window, { BarcodeDetector: FakeReader });
      navigator.mediaDevices.getUserMedia = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d')!;
        let n = 0;
        setInterval(() => {
          ctx.fillStyle = n++ % 2 ? '#000' : '#fff';
          ctx.fillRect(0, 0, 64, 64);
        }, 50);
        return Promise.resolve(canvas.captureStream(20));
      };
    }, url);
    await page.goto('/fees');
    const scan = page.getByTestId('fees-scan-card');
    await expect(scan).toBeVisible();
    expect(await findLayoutProblems(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('counter-scan-bn-390.png') });
    await scan.click();
    await expect(page).toHaveURL(new RegExp(`/fees/students/${student!.id}$`));
    await expect(page.getByTestId('fees-ledger')).toBeVisible();
  } finally {
    await revokeAll();
    await api(owner, `/documents/templates/${template.id}/archive`, { method: 'POST' });
  }
});
