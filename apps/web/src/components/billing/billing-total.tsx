'use client';

import {
  formatCount,
  formatTaka,
  type BillingEstimate,
  type LockableModule,
  type PricedModule,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';

/**
 * A choice's month on /billing (self-serve step 5a, SS-5a.12), as the monthly invoice works it
 * out (billingMonthly): each line, then the total. At ৳0 no invoice is issued, and it says so.
 */
export function BillingTotal({
  estimate,
  activeStudents,
  packageName,
  moduleName,
}: {
  estimate: BillingEstimate;
  activeStudents: number;
  /** The chosen package's name (its PACKAGE line). */
  packageName: string | null;
  moduleName: (m: LockableModule) => string;
}) {
  const t = useTranslations('billing');
  const locale = useLocale() as Locale;
  const taka = (paisa: number) => formatTaka(paisa, locale);
  const nameOf = (m: PricedModule) => (m === 'CORE' ? t('core') : moduleName(m));
  return (
    <div className="flex flex-col gap-2" data-testid="billing-total">
      <h4 className="text-sm font-semibold">{t('totalTitle')}</h4>
      <ul className="flex flex-col divide-y rounded-lg border text-sm">
        {estimate.lines.map((l, i) => (
          <li
            key={`${l.kind}-${l.module ?? i}`}
            className="flex items-baseline justify-between gap-3 px-3 py-2"
            data-testid={`billing-line-${l.kind}${l.module ? `-${l.module}` : ''}`}
          >
            <span className="min-w-0">
              {l.kind === 'PACKAGE'
                ? t('linePackage', {
                    name: packageName ?? '',
                    count: formatCount(l.students ?? 0, locale),
                    n: l.students ?? 0,
                  })
                : l.kind === 'MODULE'
                  ? t('lineModule', {
                      module: nameOf(l.module!),
                      count: formatCount(l.students ?? 0, locale),
                      price: taka(l.unitPaisa),
                    })
                  : t('lineMinimum')}
            </span>
            <span className="shrink-0 tabular-nums">{taka(l.amountPaisa)}</span>
          </li>
        ))}
        <li className="flex items-baseline justify-between gap-3 px-3 py-2 font-semibold">
          <span>{t('total')}</span>
          <span className="tabular-nums" data-testid="billing-total-amount">
            {taka(estimate.totalPaisa)}
          </span>
        </li>
      </ul>
      <p className="text-muted-foreground text-sm">
        {estimate.totalPaisa > 0
          ? t('estimateNote', { count: formatCount(activeStudents, locale), n: activeStudents })
          : t('totalFree')}
      </p>
    </div>
  );
}
