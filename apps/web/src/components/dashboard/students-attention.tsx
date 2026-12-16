'use client';

import { formatCount, type MeContext } from '@jantrik/shared';
import { ChevronRightIcon, CircleCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { AttentionStudentItem, useStudentsAttention } from '@/components/students/attention';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';

/** How many students the card shows; the rest are on /students/attention. */
const CARD_ROWS = 10;

/**
 * "Students needing attention" (workload item d): the first ten of the merged list, each with its
 * reasons and a call button, and a link to the whole list. OWNER and ADMIN, with the attendance or
 * the exams module on (the page decides; canSeeAttention).
 */
export function StudentsAttentionCard({ context }: { context: MeContext }) {
  const t = useTranslations('studentsAttention');
  const tCommon = useTranslations('common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const student = label('student', 'Student', { inText: true });
  const { rows, loading, failed, retry } = useStudentsAttention(context);
  const shown = rows.slice(0, CARD_ROWS);

  return (
    <section
      data-slot="card"
      data-testid="students-attention"
      aria-labelledby="students-attention-title"
      aria-busy={loading}
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-(--panel-p)"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="students-attention-title" className="text-lg font-semibold">
          {t('title', { student })}
        </h2>
        {rows.length > 0 && (
          <Link
            href="/students/attention"
            data-testid="students-attention-all"
            className="text-link focus-visible:ring-ring inline-flex min-h-(--control-h-xs) items-center gap-0.5 rounded text-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:ring-2"
          >
            {t('seeAll', { count: formatCount(rows.length, locale) })}
            <ChevronRightIcon aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
        )}
      </div>
      {shown.length === 0 ? (
        loading ? (
          <div className="flex flex-col gap-2" aria-hidden>
            <Skeleton className="h-12 w-full rounded-xl" />
            <Skeleton className="h-12 w-2/3 rounded-xl" />
          </div>
        ) : !failed ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <CircleCheckIcon aria-hidden className="size-4" />
            {t('none', { student })}
          </p>
        ) : null
      ) : (
        <ul className="-my-1 flex flex-col divide-y">
          {shown.map((row) => (
            <AttentionStudentItem key={row.student.id} row={row} />
          ))}
        </ul>
      )}
      {!loading && failed && (
        <p
          className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm"
          data-testid="students-attention-failed"
        >
          {t('failed')}
          <Button size="sm" variant="outline" onClick={retry}>
            {tCommon('retry')}
          </Button>
        </p>
      )}
    </section>
  );
}
