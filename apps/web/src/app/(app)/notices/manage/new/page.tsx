'use client';

import { NoticeForm } from '@/components/notices/notice-form';
import { ManagerPageGate } from '@/components/page-gate';

/** A new notice (a draft until it is published from the list). */
export default function NewNoticePage() {
  return (
    <ManagerPageGate page="notices">
      <NoticeForm />
    </ManagerPageGate>
  );
}
