'use client';

import {
  CQ_PART_LABELS,
  MCQ_OPTION_LABELS,
  MCQ_STATEMENTS_PROMPT,
  MCQ_STATEMENT_LABELS,
  formatQuestionNumber,
  questionDir,
  type QuestionKind,
  type QuestionLanguage,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** What a question looks like on paper; a draft's marks not yet valid are null (left blank). */
export interface PreviewQuestion {
  kind: QuestionKind;
  language: QuestionLanguage;
  stem: string;
  statements: string[] | null;
  options: string[] | null;
  answer: number | null;
  parts: { text: string; marks: number | null }[] | null;
  explanation: string | null;
}

const blank = (text: string) => (text.trim() === '' ? '…' : text);

/**
 * A question as the printed paper shows it (exam tools part 1): black on white whatever the theme,
 * in its own language and direction, on the type scale of docs/design.md (`text-base` for the
 * question, `text-sm` for marks and the answer line). MCQ options two by two, a CQ's parts with
 * their marks at the line's end. The answer and the explanation are for the bank only (a paper's
 * answer key prints apart, 2b).
 */
export function QuestionPreview({
  q,
  pictureUrl,
  className,
}: {
  q: PreviewQuestion;
  pictureUrl: string | null;
  className?: string;
}) {
  const t = useTranslations('exams.questions.preview');
  const locale = useLocale();
  const n = (value: number) => formatQuestionNumber(value, q.language);
  const total = (q.parts ?? []).reduce((sum, p) => sum + (p.marks ?? 0), 0);
  const optionLabels = MCQ_OPTION_LABELS[q.language];
  const partLabels = CQ_PART_LABELS[q.language];
  return (
    <article
      lang={q.language}
      dir={questionDir(q.language)}
      className={cn(
        'flex flex-col gap-3 rounded-md border border-neutral-300 bg-white p-4 text-neutral-950 shadow-sm',
        className,
      )}
      aria-label={t('label')}
      data-testid="question-preview"
    >
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 text-base leading-relaxed break-words whitespace-pre-line">
          {blank(q.stem)}
        </p>
        {q.kind === 'CQ' && (
          <span className="shrink-0 text-sm font-semibold tabular-nums">{n(total)}</span>
        )}
      </div>
      {pictureUrl && (
        // An object URL of the stored picture (or the file chosen): next/image cannot load it.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={pictureUrl}
          alt=""
          className="mx-auto max-h-64 max-w-full object-contain"
          data-testid="question-preview-picture"
        />
      )}
      {q.statements && (
        <>
          <ol className="flex flex-col gap-1 ps-4 text-base">
            {q.statements.map((s, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-7 shrink-0" dir="ltr">
                  {MCQ_STATEMENT_LABELS[i]}.
                </span>
                <span className="min-w-0 break-words">{blank(s)}</span>
              </li>
            ))}
          </ol>
          <p className="text-base">{MCQ_STATEMENTS_PROMPT[q.language]}</p>
        </>
      )}
      {q.options && (
        <ol className="grid gap-x-6 gap-y-1 text-base sm:grid-cols-2">
          {q.options.map((o, i) => (
            <li key={i} className="flex gap-2">
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-full',
                  q.answer === i && 'border border-neutral-900 font-semibold',
                )}
                data-answer={q.answer === i ? '' : undefined}
              >
                {optionLabels[i]}
              </span>
              <span className="min-w-0 pt-0.5 break-words">{blank(o)}</span>
            </li>
          ))}
        </ol>
      )}
      {q.parts && (
        <ol className="flex flex-col gap-1.5 text-base">
          {q.parts.map((p, i) => (
            <li key={i} className="flex items-start gap-2">
              <span className="w-6 shrink-0">{partLabels[i]}.</span>
              <span className="min-w-0 flex-1 break-words whitespace-pre-line">
                {blank(p.text)}
              </span>
              <span className="w-6 shrink-0 text-end text-sm tabular-nums">
                {p.marks === null ? '' : n(p.marks)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {(q.answer !== null || q.explanation) && (
        // The bank's own line, in the UI's language and direction; the question's text in its own.
        <p
          lang={locale}
          dir="ltr"
          className="border-t border-dashed border-neutral-300 pt-2 text-sm text-neutral-700"
          data-testid="question-preview-answer"
        >
          {q.answer !== null && (
            <>
              {t('answer')}{' '}
              <span lang={q.language} className="font-semibold">
                {optionLabels[q.answer]}
              </span>
            </>
          )}
          {q.answer !== null && q.explanation && ' · '}
          {q.explanation && (
            <span lang={q.language} dir={questionDir(q.language)} className="whitespace-pre-line">
              {q.explanation}
            </span>
          )}
        </p>
      )}
    </article>
  );
}
