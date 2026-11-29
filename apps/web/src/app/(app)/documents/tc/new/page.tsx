'use client';

import { PageGate } from '@/components/page-gate';
import { TcWizard } from '@/components/documents/leaving-forms';

/** The transfer certificate wizard (sprint 1 P9b): OWNER and ADMIN. */
export default function TcNewPage() {
  return (
    <PageGate page="documents">
      <TcWizard />
    </PageGate>
  );
}
