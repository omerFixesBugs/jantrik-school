'use client';

import type { LockableModule } from '@jantrik/shared';
import { InfoIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { BillingPackageOption, RemovalNotices } from '@/lib/billing-choice';

// What /billing says when a change switches something off (SS-5a.14, the owner's decisions of
// 29 Dec 2026): no refund for what this month's invoice paid for, and nothing extra to switch it
// back on within the month; a module switched on after that invoice is paid by days, only for the
// days it is on. Nothing in a trial or before billing starts (removalNotices gives null then).
// After a platform admin's change since the month was settled, only that nothing is refunded: no
// promise the database would not keep (the review of #215, round 2, S1). The same for a module
// whose way back would be billed by days, beside another package or setting than the one that
// paid for it (the owner's decision of 30 Dec 2026; the review of #215, round 3, SF2).

export function BillingNotices({
  notices,
  moduleName,
  packageName,
  testId = 'billing-removal-notice',
}: {
  notices: RemovalNotices | null;
  moduleName: (m: LockableModule) => string;
  packageName: (p: BillingPackageOption) => string;
  testId?: string;
}) {
  const t = useTranslations('billing');
  if (!notices) return null;
  const names = (modules: LockableModule[]) => modules.map((m) => moduleName(m)).join(', ');
  return (
    <ul className="flex flex-col gap-1.5 text-sm" data-testid={testId}>
      {notices.packageLeft && (
        <li className="flex gap-2">
          <InfoIcon aria-hidden className="text-primary-ink mt-0.5 size-4 shrink-0" />
          <span>
            {notices.backFree
              ? t('noticePackageNoRefund', { name: packageName(notices.packageLeft) })
              : t('noticeNoRefundOnly', { names: packageName(notices.packageLeft) })}
          </span>
        </li>
      )}
      {notices.noRefund.length > 0 && (
        <li className="flex gap-2">
          <InfoIcon aria-hidden className="text-primary-ink mt-0.5 size-4 shrink-0" />
          <span>
            {t('noticeNoRefund', {
              modules: names(notices.noRefund),
              count: notices.noRefund.length,
            })}
          </span>
        </li>
      )}
      {notices.noRefundOnly.length > 0 && (
        <li className="flex gap-2">
          <InfoIcon aria-hidden className="text-primary-ink mt-0.5 size-4 shrink-0" />
          <span>{t('noticeNoRefundOnly', { names: names(notices.noRefundOnly) })}</span>
        </li>
      )}
      {notices.byDays.length > 0 && (
        <li className="flex gap-2">
          <InfoIcon aria-hidden className="text-primary-ink mt-0.5 size-4 shrink-0" />
          <span>
            {t('noticeByDays', { modules: names(notices.byDays), count: notices.byDays.length })}
          </span>
        </li>
      )}
    </ul>
  );
}
