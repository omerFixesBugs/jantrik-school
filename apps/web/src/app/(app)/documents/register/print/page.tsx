'use client';

import { PageGate } from '@/components/page-gate';
import { ReprintPage } from '@/components/documents/leaving-forms';

/** Print an issued paper again (sprint 1 P9b: TC, testimonial), counted: OWNER and ADMIN. */
export default function DocumentReprintPage() {
  return (
    <PageGate page="documents">
      <ReprintPage />
    </PageGate>
  );
}
