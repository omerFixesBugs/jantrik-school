'use client';

import type { MarkSheetView } from '@jantrik/shared';
import { ChevronLeftIcon, PrinterIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { LoadProblem } from '@/components/exams/load-problem';
import { MarkEntry } from '@/components/exams/mark-entry';
import { PageGate } from '@/components/page-gate';
import { sheetViewPath, useExamQuery, useExamRoles } from '@/lib/exams/api';
import { onDemand, useOnDemand } from '@/lib/on-demand';

// The office's actions (return, lock, correct, history) load only for OWNER/ADMIN: a teacher's
// marks sheet carries none of them. They load on their own (lib/on-demand.ts), together with the
// sheet view they read, as soon as the page knows the user is OWNER/ADMIN. If they cannot load,
// a note with "Try again" takes their place and the sheet keeps working.
const adminActions = onDemand(() =>
  import('@/components/exams/sheet-admin-actions').then((m) => m.SheetAdminActions),
);

/** Entering one subject's marks for one section (phone-first); admins also return, lock, correct. */
export default function SheetPage() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const t = useTranslations('exams.marks');
  const { isAdmin } = useExamRoles();
  const examSubjectId = params.get('subject') ?? '';
  const sectionId = params.get('section') ?? '';
  const actions = useOnDemand(adminActions);
  const loadActions = actions.load;
  useEffect(() => {
    if (isAdmin) loadActions();
  }, [isAdmin, loadActions]);
  useExamQuery<MarkSheetView>(sheetViewPath(examSubjectId, sectionId), { enabled: isAdmin });
  const SheetAdminActions = actions.value;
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
        {isAdmin && SheetAdminActions && (
          <SheetAdminActions
            key={`a${revision}`}
            examSubjectId={examSubjectId}
            sectionId={sectionId}
            onChanged={() => setRevision((r) => r + 1)}
          />
        )}
        {isAdmin && actions.state === 'failed' && (
          <LoadProblem onRetry={loadActions} testId="sheet-admin-failed" />
        )}
        <MarkEntry key={`m${revision}`} examSubjectId={examSubjectId} sectionId={sectionId} />
      </div>
    </PageGate>
  );
}
