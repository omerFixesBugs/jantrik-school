'use client';

import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { HifzLoadError } from '@/components/hifz/text';
import { useHifzStudent } from '@/components/hifz/queries';
import { StudentReport } from '@/components/hifz/student-report';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import { useMeContext } from '@/lib/hooks';

/** One student's Hifz for the halaqa's teachers and OWNER/ADMIN (the API checks who). */
export default function HifzStudentPage() {
  return (
    <PageGate page="hifz">
      <Student />
    </PageGate>
  );
}

function Student() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('hifz.common');
  const { data: context } = useMeContext();
  const isAdmin = context?.roles.some((r) => r === 'OWNER' || r === 'ADMIN') ?? false;
  const q = useHifzStudent(id, 'staff');
  return (
    <div className="flex flex-col gap-4">
      <Link
        href={q.data?.section ? `/hifz?section=${q.data.section.id}` : '/hifz'}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {t('back')}
      </Link>
      {q.isPending ? (
        <Skeleton className="h-96" />
      ) : q.isError ? (
        <HifzLoadError onRetry={() => void q.refetch()} />
      ) : (
        <StudentReport report={q.data} canVoid={isAdmin} monthHref={`/hifz/students/${id}/month`} />
      )}
    </div>
  );
}
