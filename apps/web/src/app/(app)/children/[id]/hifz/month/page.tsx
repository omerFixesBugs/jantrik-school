'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { MonthReportView } from '@/components/hifz/month-report';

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
  const { id } = useParams<{ id: string }>();
  const raw = useSearchParams().get('month');
  const month = raw && MONTH_RE.test(raw) ? raw : undefined;
  return (
    <MonthReportView
      key={month ?? 'this'}
      studentId={id}
      as="guardian"
      month={month}
      hrefFor={(m) => `/children/${id}/hifz/month?month=${m}`}
      backHref={`/children/${id}/hifz`}
    />
  );
}
