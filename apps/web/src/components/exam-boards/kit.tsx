'use client';

import { formatBoardExamYear, type ExamBoardRef } from '@jantrik/shared';
import { ChevronLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import type { ReactNode } from 'react';
import { ContextGate } from '@/components/page-gate';
import type { Locale } from '@/i18n/config';
import { useAuthedImage } from '@/lib/authed-image';
import { cn } from '@/lib/utils';

// Board registration's small parts (build program item 7, docs/plans/board-registration.md).

/** Module EXAMS, OWNER and ADMIN (BR-1); the API refuses everyone else too. */
export function BoardsGate({ children }: { children: ReactNode }) {
  return (
    <ContextGate
      allow={(ctx) =>
        ctx.modules.includes('EXAMS') && ctx.roles.some((r) => r === 'OWNER' || r === 'ADMIN')
      }
    >
      {children}
    </ContextGate>
  );
}

/** "১৪৪৮ হিজরি (২০২৭ ঈসায়ী)" in the UI's language. */
export function useExamYearText() {
  const locale = useLocale() as Locale;
  return (y: { hijriYear: number; gregorianYear: number }) =>
    formatBoardExamYear(y.hijriYear, y.gregorianYear, locale);
}

/** Arabic text in its own right-to-left element (Noto Naskh Arabic through `:lang(ar)`). */
export function Arabic({
  value,
  className,
  testId,
}: {
  value: string | null | undefined;
  className?: string;
  testId?: string;
}) {
  if (!value) return null;
  return (
    <bdi lang="ar" dir="rtl" className={className} data-testid={testId}>
      {value}
    </bdi>
  );
}

/** The board's logo (an authenticated image), or nothing. */
export function BoardLogo({
  board,
  className,
}: {
  board: Pick<ExamBoardRef, 'id' | 'logoFileId'>;
  className?: string;
}) {
  const url = useAuthedImage(
    board.logoFileId ? `/exam-boards/${board.id}/logo` : null,
    board.logoFileId,
  );
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the stored logo
  return <img src={url} alt="" className={cn('object-contain', className)} />;
}

/** A link back up (never printed). */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm print:hidden"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {children}
    </Link>
  );
}
