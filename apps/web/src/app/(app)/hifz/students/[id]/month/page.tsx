'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { MonthReportView } from '@/components/hifz/month-report';
import { PageGate } from '@/components/page-gate';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A student's monthly Hifz report for the halaqa's ustad and OWNER/ADMIN (the API checks who). */
export default function HifzStudentMonthPage() {
  return (
    <PageGate page="hifz">
      <Suspense>
        <Month />
      </Suspense>
    </PageGate>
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
      as="staff"
      month={month}
      hrefFor={(m) => `/hifz/students/${id}/month?month=${m}`}
      backHref={`/hifz/students/${id}`}
    />
  );
}
