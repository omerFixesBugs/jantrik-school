'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ChildDocumentRequests } from '@/components/documents/requests';

/** A guardian asks for a child's TC or testimonial and follows the requests (workload item 2). */
export default function ChildDocumentsPage() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('documents.requests');
  return (
    <div className="flex flex-col gap-4" data-testid="child-documents">
      <Link
        href="/dashboard"
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('back')}
      </Link>
      <ChildDocumentRequests childId={id} />
    </div>
  );
}
