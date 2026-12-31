import { createTranslator } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadMessages } from '@/i18n/load-messages';
import { ApiError } from '@/lib/api/errors';
import { usePlatformError } from './institute-kit';

// The platform's refusals in words (the invoice dialog's void and payment forms show them in a
// toast). SS-5a4.5 (the review of #221, round 2; default, owner to confirm, 31 Dec 2026): a void
// while the owner's bKash claim on the invoice waits is 409 HAS_PENDING_CLAIM, and the admin is
// told to decide the claim first. Messages: each call's namespace and key, as text; the words
// from the real messages.

vi.mock('next-intl', async (actual) => ({
  ...(await actual<typeof import('next-intl')>()),
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
  useLocale: () => 'en',
}));

function Explained({ error }: { error: unknown }) {
  return createElement('output', null, usePlatformError()(error));
}
const explain = (error: unknown) =>
  renderToStaticMarkup(createElement(Explained, { error })).replace(/<\/?output>/g, '');

describe('the platform’s void: a bKash claim waiting on the invoice (SS-5a4.5)', () => {
  it('is named as such; the void’s other refusals as before', () => {
    expect(explain(new ApiError(409, 'HAS_PENDING_CLAIM', 'x'))).toBe(
      'platformBilling.errorHasPendingClaim',
    );
    expect(explain(new ApiError(409, 'HAS_PAYMENTS', 'x'))).toBe(
      'platformBilling.errorHasPayments',
    );
    expect(explain(new ApiError(409, 'INVOICE_CLOSED', 'x'))).toBe('platformBilling.errorClosed');
  });

  it('tells the admin to reject the claim to void the invoice, and that an approved one cannot be voided, in English and in Bangla', async () => {
    for (const [locale, text] of [
      [
        'en',
        'This invoice has a bKash claim waiting. Reject the claim to void the invoice; once a claim is approved, the invoice has a payment and cannot be voided.',
      ],
      [
        'bn',
        'এই ইনভয়েসে একটি বিকাশ পরিশোধের দাবি যাচাইয়ের অপেক্ষায় আছে। ইনভয়েস বাতিল করতে দাবিটি বাতিল করুন; কোনো দাবি গ্রহণ করা হলে ইনভয়েসে পরিশোধ যুক্ত হয়, তখন আর ইনভয়েসটি বাতিল করা যায় না।',
      ],
    ] as const) {
      const t = createTranslator({
        locale,
        messages: (await loadMessages(locale)) as never,
        namespace: 'platformBilling' as never,
      }) as unknown as (key: string) => string;
      expect(t('errorHasPendingClaim')).toBe(text);
    }
  });
});
