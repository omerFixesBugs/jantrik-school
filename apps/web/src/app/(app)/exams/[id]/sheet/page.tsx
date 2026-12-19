'use client';

import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { MarkEntry } from '@/components/exams/mark-entry';
import { PageGate } from '@/components/page-gate';
import { useExamRoles } from '@/lib/exams/api';

// The office's actions (return, lock, correct, history) load only for OWNER/ADMIN: a teacher's
// marks sheet carries none of them.
const SheetAdminActions = dynamic(
  () => import('@/components/exams/sheet-admin-actions').then((m) => m.SheetAdminActions),
  { ssr: false },
);

/** Entering one subject's marks for one section (phone-first); admins also return, lock, correct. */
export default function SheetPage() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const t = useTranslations('exams.marks');
  const { isAdmin } = useExamRoles();
  const examSubjectId = params.get('subject') ?? '';
  const sectionId = params.get('section') ?? '';
  // After an admin action the sheet reloads from the server (a new controller).
  const [revision, setRevision] = useState(0);
  return (
    <PageGate page="exams">
      <div className="flex flex-col gap-(--section-gap)">
        <div className="flex flex-wrap items-center justify-between gap-x-4 print:hidden">
          <Link
            href={`/exams/${id}`}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) w-fit items-center gap-1 text-sm"
          >
            <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
            {t('back')}
          </Link>
          <Link
            href={`/exams/${id}/sheet/blank?${params}`}
            className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) w-fit items-center gap-1.5 text-sm"
            data-testid="blank-sheet-link"
          >
            <PrinterIcon aria-hidden className="size-4" />
            {t('blank.link')}
          </Link>
        </div>
        {isAdmin && (
          <SheetAdminActions
            key={`a${revision}`}
            examSubjectId={examSubjectId}
            sectionId={sectionId}
            onChanged={() => setRevision((r) => r + 1)}
          />
        )}
        <MarkEntry key={`m${revision}`} examSubjectId={examSubjectId} sectionId={sectionId} />
      </div>
    </PageGate>
  );
}
