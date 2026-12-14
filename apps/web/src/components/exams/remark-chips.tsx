'use client';

import type { RemarkBank, RemarkSnippetView } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useExamQuery } from '@/lib/exams/api';

// The comment bank on the remarks page (workload item 10a): under the remark being written, the
// institute's comments, the UI language's first; one tap adds one. The text field keeps focus
// (a press on a comment never takes it), so typing goes on where it was.

/** The bank's comments that are on, the UI language's first (cached with the exams queries). */
export function useRemarkSnippets(): RemarkSnippetView[] {
  const locale = useLocale();
  const bank = useExamQuery<RemarkBank>('/exams/remark-snippets');
  const on = (bank.data?.snippets ?? []).filter((x) => x.isActive);
  return [...on.filter((x) => x.language === locale), ...on.filter((x) => x.language !== locale)];
}

export function RemarkChips({
  snippets,
  onPick,
  id,
}: {
  snippets: RemarkSnippetView[];
  onPick: (text: string) => void;
  id: string;
}) {
  const t = useTranslations('exams.remarks.bank');
  if (snippets.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-labelledby={`${id}-label`}>
      <p id={`${id}-label`} className="text-muted-foreground text-xs">
        {t('quick')} · {t('quickHint')}
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {snippets.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              lang={s.language}
              className="border-input bg-card hover:bg-muted focus-visible:border-ring focus-visible:ring-ring/40 min-h-11 rounded-full border px-3 py-1.5 text-start text-sm outline-none focus-visible:ring-3"
              // Keep the remark's field focused (the keyboard stays up on a phone).
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => onPick(s.text)}
              data-testid="remark-chip"
            >
              {s.text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
