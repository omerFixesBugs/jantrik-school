'use client';

import { useTranslations } from 'next-intl';
import { PageGate } from '@/components/page-gate';
import { BackLink } from '@/components/documents/leaving-forms';
import { OfficeDocumentRequests } from '@/components/documents/requests';

/** Guardians' TC and testimonial requests (workload item 2, DR-A): OWNER and ADMIN. */
export default function DocumentRequestsPage() {
  const t = useTranslations('documents.requests');
  return (
    <PageGate page="documents">
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        <OfficeDocumentRequests />
      </div>
    </PageGate>
  );
}
