'use client';

import { ApplyForm } from '@/components/staff-leave/apply-form';
import { LeaveTabs } from '@/components/staff-leave/kit';
import { PageGate } from '@/components/page-gate';

/** Applying for leave: one's own, or (OWNER/ADMIN) a paper application for someone else. */
export default function LeaveApplyPage() {
  return (
    <PageGate page="leave">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-(--section-gap)">
        <LeaveTabs />
        <ApplyForm />
      </div>
    </PageGate>
  );
}
