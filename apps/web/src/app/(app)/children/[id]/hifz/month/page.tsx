'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { MonthReportView } from '@/components/hifz/month-report';
import { useGuardianHifzOn } from '@/components/hifz/queries';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A guardian's view of one child's monthly Hifz report, read only (HR-12). */
export default function ChildHifzMonthPage() {
  return (
    <Suspense>
      <Month />
    </Suspense>
  );
}

function Month() {
  const t = useTranslations('hifz.guardian');
  const tCommon = useTranslations('hifz.common');
  const { id } = useParams<{ id: string }>();
  const raw = useSearchParams().get('month');
  // Not a guardian of an institute that runs Hifz: the same text as the child's Hifz page, not a
  // load error with a retry that can never succeed.
  const on = useGuardianHifzOn();
  const month = raw && MONTH_RE.test(raw) ? raw : undefined;
  const backHref = `/children/${id}/hifz`;
  if (on === undefined) return null;
  if (!on)
    return (
      <div className="flex flex-col gap-4">
        <Link
          href={backHref}
          className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
        >
          <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
          {tCommon('back')}
        </Link>
        <p
          className="bg-card rounded-card border px-6 py-10 text-center"
          data-testid="child-hifz-unavailable"
        >
          {t('unavailable')}
        </p>
      </div>
    );
  return (
    <MonthReportView
      key={month ?? 'this'}
      studentId={id}
      as="guardian"
      month={month}
      hrefFor={(m) => `/children/${id}/hifz/month?month=${m}`}
      backHref={backHref}
    />
  );
}
