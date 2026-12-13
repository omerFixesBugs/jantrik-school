'use client';

import { useTranslations } from 'next-intl';
import { PageGate } from '@/components/page-gate';
import { BackLink } from '@/components/documents/leaving-forms';
import { RequestFeesCard } from '@/components/documents/request-fees';
import { OfficeDocumentRequests } from '@/components/documents/requests';

/** Guardians' TC and testimonial requests (workload item 2, DR-A) and their fees (DR-B): OWNER
 * and ADMIN. */
export default function DocumentRequestsPage() {
  const t = useTranslations('documents.requests');
  return (
    <PageGate page="documents">
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        <OfficeDocumentRequests />
        <RequestFeesCard />
      </div>
    </PageGate>
  );
}
