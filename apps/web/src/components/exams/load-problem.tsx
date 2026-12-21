'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

/** In place of a part of the marks sheet that could not load; the sheet itself keeps working. */
export function LoadProblem({ onRetry, testId }: { onRetry: () => void; testId: string }) {
  const t = useTranslations('exams.marks.onDemand');
  return (
    <div
      role="alert"
      className="text-destructive flex flex-wrap items-center gap-x-3 gap-y-1 text-sm print:hidden"
      data-testid={testId}
    >
      <span>{t('failed')}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t('retry')}
      </Button>
    </div>
  );
}
