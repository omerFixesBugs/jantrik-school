'use client';

import {
  CQ_PART_LABELS,
  CQ_TEMPLATES,
  MCQ_OPTION_LABELS,
  MCQ_STATEMENT_LABELS,
  QUESTION_DIFFICULTIES,
  QUESTION_KINDS,
  QUESTION_LANGUAGES,
  QUESTION_LIMITS,
  cqPartLevel,
  formatCount,
  questionDir,
  type QuestionChapterView,
  type QuestionLanguage,
  type QuestionView,
} from '@jantrik/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Field, SelectField, ToggleField } from '@/components/form-kit';
import { ChooseImageButton, imageForm, useFilePreview } from '@/components/image-upload';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage, useImageErrorMessage } from '@/lib/authed-image';
import { useExamMutation, useInvalidateExams } from '@/lib/exams/api';
import {
  draftBody,
  draftFrom,
  draftPreview,
  draftProblems,
  newDraft,
  withTemplate,
  type DraftProblem,
  type QuestionDraft,
} from '@/lib/exams/question-draft';
import { cn } from '@/lib/utils';
import { ExamDialog } from './kit';
import { QuestionPreview } from './question-preview';

// The question editor (phase 2 item 2a, /exams/questions): an MCQ or a CQ typed in Bangla,
// English or Arabic, with its live preview as the paper prints it. A new question is created
// first and its picture sent after (the picture route needs the question's id).

const textareaClass =
  'min-h-20 w-full min-w-0 rounded-md border border-input bg-card px-3 py-2 text-(length:--input-fs) outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/40 aria-invalid:border-destructive';

export function QuestionEditor({
  subjectId,
  chapters,
  question,
  defaultChapterId,
  onClose,
}: {
  subjectId: string;
  chapters: QuestionChapterView[];
  /** Null: a new question. */
  question: QuestionView | null;
  /** A new question's chapter (the one the list shows), '' for none. */
  defaultChapterId: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.questions');
  const locale = useLocale();
  const { client } = useAuth();
  const invalidate = useInvalidateExams();
  const imageError = useImageErrorMessage();
  // The saved copy this edit started from: a new question becomes one once created.
  const [base, setBase] = useState<QuestionView | null>(question);
  const [draft, setDraft] = useState<QuestionDraft>(() =>
    question
      ? draftFrom(question, locale === 'bn' ? 'bn' : 'en')
      : newDraft(locale === 'en' ? 'en' : 'bn', defaultChapterId),
  );
  const [checked, setChecked] = useState(false);
  const [stale, setStale] = useState<QuestionView | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = useFilePreview();
  const [dropPicture, setDropPicture] = useState(false);
  const storedPicture = base?.picture && !dropPicture ? base.picture : null;
  const stored = useAuthedImage(
    storedPicture && base ? `/question-bank/questions/${base.id}/picture` : null,
    storedPicture?.id ?? null,
  );
  const pictureUrl = chosen.preview ?? stored;
  const problems = draftProblems(draft);
  const problem = (key: string) =>
    checked && problems[key] ? t(`problems.${problems[key] as DraftProblem}`) : null;
  const set = (patch: Partial<QuestionDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const lang = { lang: draft.language, dir: questionDir(draft.language) } as const;

  const save = useExamMutation(
    (body: Record<string, unknown>) =>
      base
        ? client.api<QuestionView>(`/question-bank/questions/${base.id}`, {
            method: 'PATCH',
            json: { ...body, version: base.version },
          })
        : client.api<QuestionView>('/question-bank/questions', {
            method: 'POST',
            json: { ...body, subjectId },
          }),
    {
      errors: { STALE: t('editor.stale'), UNKNOWN_CHAPTER: t('editor.unknownChapter') },
      refreshOnError: true,
      onError: (e) => {
        const current = e instanceof ApiError ? (e.body as { question?: QuestionView }) : null;
        if (e instanceof ApiError && e.code === 'STALE' && current?.question)
          setStale(current.question);
      },
    },
  );

  const submit = async () => {
    setChecked(true);
    if (Object.keys(problems).length > 0) {
      toast.error(t('editor.fix'));
      return;
    }
    setBusy(true);
    try {
      let saved: QuestionView;
      try {
        saved = await save.mutateAsync(draftBody(draft));
      } catch {
        return; // the mutation has said why
      }
      setBase(saved);
      setStale(null);
      try {
        if (chosen.file) {
          await client.api(`/question-bank/questions/${saved.id}/picture`, {
            method: 'PUT',
            body: imageForm(chosen.file),
          });
          chosen.choose(null);
        } else if (dropPicture && saved.picture) {
          await client.api(`/question-bank/questions/${saved.id}/picture`, { method: 'DELETE' });
          setDropPicture(false);
        }
      } catch (e) {
        invalidate();
        toast.error(t('editor.pictureFailed', { reason: imageError(e) }));
        return;
      }
      invalidate();
      toast.success(t('editor.saved'));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const hasPicture = !!chosen.file || !!storedPicture;
  return (
    <ExamDialog
      onClose={onClose}
      title={base ? t('editor.editTitle') : t('editor.newTitle')}
      submitLabel={t('editor.save')}
      pending={busy}
      onSubmit={() => void submit()}
      testId="question-editor"
      submitTestId="question-save"
      className="sm:max-w-3xl lg:max-w-6xl"
    >
      {stale && (
        <Alert>
          <AlertDescription className="flex flex-col gap-2">
            <span>{t('editor.staleNote')}</span>
            <span className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setBase(stale);
                  setDraft(draftFrom(stale, locale === 'bn' ? 'bn' : 'en'));
                  chosen.choose(null);
                  setDropPicture(false);
                  setStale(null);
                }}
              >
                {t('editor.loadTheirs')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setBase(stale);
                  setStale(null);
                }}
              >
                {t('editor.keepMine')}
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <Group label={t('editor.kind')}>
              {base ? (
                // The kind is fixed once saved (422 KIND_FIXED): a CQ is another question.
                <Pill tone="accent" className="min-h-(--control-h-sm) px-3.5 text-sm">
                  {t(`kind.${draft.kind}`)}
                </Pill>
              ) : (
                <SegmentedControl
                  label={t('editor.kind')}
                  value={draft.kind}
                  onChange={(kind) => set({ kind })}
                  options={QUESTION_KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
                  testId="question-kind"
                />
              )}
            </Group>
            <Group label={t('editor.language')}>
              <SegmentedControl<QuestionLanguage>
                label={t('editor.language')}
                value={draft.language}
                onChange={(language) => set({ language })}
                options={QUESTION_LANGUAGES.map((l) => ({ value: l, label: t(`language.${l}`) }))}
                testId="question-language"
              />
            </Group>
          </div>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            <SelectField
              id="question-chapter"
              label={t('editor.chapter')}
              value={draft.chapterId}
              onChange={(chapterId) => set({ chapterId })}
              placeholder={t('chapters.none')}
              options={chapters.map((c) => ({ value: c.id, label: c.name }))}
            />
            <Group label={t('editor.difficulty')}>
              <SegmentedControl
                label={t('editor.difficulty')}
                value={draft.difficulty}
                onChange={(difficulty) => set({ difficulty })}
                options={QUESTION_DIFFICULTIES.map((d) => ({
                  value: d,
                  label: t(`difficulty.${d}`),
                }))}
                testId="question-difficulty"
              />
            </Group>
          </div>
          <TextAreaField
            id="question-stem"
            label={draft.kind === 'MCQ' ? t('editor.stemMcq') : t('editor.stemCq')}
            value={draft.stem}
            onChange={(stem) => set({ stem })}
            error={problem('stem')}
            maxLength={QUESTION_LIMITS.stem}
            rows={draft.kind === 'CQ' ? 5 : 3}
            {...lang}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t('editor.picture')}</span>
            <div className="flex flex-wrap items-center gap-2">
              <ChooseImageButton
                opaque={false}
                size="sm"
                onChoose={(file) => {
                  chosen.choose(file);
                  setDropPicture(false);
                }}
                onTooLarge={() => toast.error(t('editor.tooLarge'))}
                testId="question-picture"
              >
                {hasPicture ? t('editor.changePicture') : t('editor.addPicture')}
              </ChooseImageButton>
              {hasPicture && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    chosen.choose(null);
                    setDropPicture(!!base?.picture);
                  }}
                  data-testid="question-picture-remove"
                >
                  <Trash2Icon aria-hidden />
                  {t('editor.removePicture')}
                </Button>
              )}
            </div>
            <p className="text-muted-foreground text-sm">{t('editor.pictureHint')}</p>
          </div>
          {draft.kind === 'MCQ' ? (
            <McqFields draft={draft} set={set} problem={problem} />
          ) : (
            <CqFields draft={draft} set={set} setDraft={setDraft} problem={problem} />
          )}
          <TextAreaField
            id="question-explanation"
            label={t('editor.explanation')}
            hint={t('editor.explanationHint')}
            value={draft.explanation}
            onChange={(explanation) => set({ explanation })}
            error={problem('explanation')}
            maxLength={QUESTION_LIMITS.explanation}
            rows={2}
            {...lang}
          />
          <Field
            id="question-tags"
            label={t('editor.tags')}
            hint={t('editor.tagsHint')}
            error={problem('tags')}
          >
            <Input
              id="question-tags"
              value={draft.tags}
              onChange={(e) => set({ tags: e.target.value })}
              aria-invalid={problem('tags') ? true : undefined}
              aria-describedby={problem('tags') ? 'question-tags-error' : 'question-tags-hint'}
            />
          </Field>
        </div>
        <div className="flex min-w-0 flex-col gap-2 self-start lg:sticky lg:top-0">
          <h3 className="text-sm font-semibold">{t('editor.preview')}</h3>
          <QuestionPreview q={draftPreview(draft)} pictureUrl={pictureUrl} />
        </div>
      </div>
    </ExamDialog>
  );
}

type Problem = (key: string) => string | null;
type Setter = (patch: Partial<QuestionDraft>) => void;

/** The MCQ's statements (multiple completion), its four options and the right one. */
function McqFields({
  draft,
  set,
  problem,
}: {
  draft: QuestionDraft;
  set: Setter;
  problem: Problem;
}) {
  const t = useTranslations('exams.questions.editor');
  const lang = { lang: draft.language, dir: questionDir(draft.language) } as const;
  const labels = MCQ_OPTION_LABELS[draft.language];
  const statement = (i: number, value: string) =>
    set({ statements: draft.statements.map((s, j) => (j === i ? value : s)) });
  return (
    <>
      <ToggleField
        id="question-multi"
        checked={draft.multi}
        onChange={(multi) => set({ multi })}
        label={t('multi')}
        hint={t('multiHint')}
      />
      {draft.multi && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium">{t('statements')}</legend>
          {draft.statements.map((s, i) => (
            <div key={i} className="flex items-start gap-2">
              <span className="text-muted-foreground mt-2 w-7 shrink-0 text-sm" dir="ltr">
                {MCQ_STATEMENT_LABELS[i]}.
              </span>
              <Input
                value={s}
                onChange={(e) => statement(i, e.target.value)}
                maxLength={QUESTION_LIMITS.statement}
                aria-label={t('statement', { label: MCQ_STATEMENT_LABELS[i]! })}
                aria-invalid={problem(`statements.${i}`) ? true : undefined}
                data-testid="question-statement"
                {...lang}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={draft.statements.length <= QUESTION_LIMITS.statementsMin}
                onClick={() => set({ statements: draft.statements.filter((_, j) => j !== i) })}
                aria-label={t('removeStatement', { label: MCQ_STATEMENT_LABELS[i]! })}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
          ))}
          {draft.statements.some((_, i) => problem(`statements.${i}`)) && (
            <p className="text-destructive text-sm" role="alert">
              {t('statementsMissing')}
            </p>
          )}
          {draft.statements.length < QUESTION_LIMITS.statementsMax && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() => set({ statements: [...draft.statements, ''] })}
            >
              <PlusIcon aria-hidden />
              {t('addStatement')}
            </Button>
          )}
        </fieldset>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('options')}</legend>
        <p className="text-muted-foreground text-sm">{t('optionsHint')}</p>
        {draft.options.map((o, i) => (
          <div key={i} className="flex items-center gap-2">
            <label
              className={cn(
                'flex min-h-(--control-h) shrink-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-sm font-medium',
                'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-3',
                draft.answer === i ? 'border-primary-ink bg-primary-soft' : 'bg-card',
              )}
            >
              <input
                type="radio"
                name="question-answer"
                checked={draft.answer === i}
                onChange={() => set({ answer: i })}
                className="accent-primary size-4"
                aria-label={t('answerIs', { label: labels[i]! })}
                data-testid="question-answer"
              />
              <span lang={draft.language}>{labels[i]}</span>
            </label>
            <Input
              value={o}
              onChange={(e) =>
                set({ options: draft.options.map((x, j) => (j === i ? e.target.value : x)) })
              }
              maxLength={QUESTION_LIMITS.option}
              aria-label={t('option', { label: labels[i]! })}
              aria-invalid={problem(`options.${i}`) ? true : undefined}
              data-testid="question-option"
              {...lang}
            />
          </div>
        ))}
        {(draft.options.some((_, i) => problem(`options.${i}`)) || problem('answer')) && (
          <p className="text-destructive text-sm" role="alert">
            {problem('answer') ?? t('optionsMissing')}
          </p>
        )}
      </fieldset>
    </>
  );
}

/** The CQ's template and its parts: NCTB's four of 1-2-3-4 marks, or free parts with own marks. */
function CqFields({
  draft,
  set,
  setDraft,
  problem,
}: {
  draft: QuestionDraft;
  set: Setter;
  setDraft: (fn: (d: QuestionDraft) => QuestionDraft) => void;
  problem: Problem;
}) {
  const t = useTranslations('exams.questions');
  const locale = useLocale();
  const lang = { lang: draft.language, dir: questionDir(draft.language) } as const;
  const labels = CQ_PART_LABELS[draft.language];
  const fixed = draft.cqTemplate === 'FOUR_LEVELS';
  const part = (i: number, patch: Partial<QuestionDraft['parts'][number]>) =>
    set({ parts: draft.parts.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  return (
    <>
      <Group label={t('editor.template')} hint={t(`editor.templateHint.${draft.cqTemplate}`)}>
        <SegmentedControl
          label={t('editor.template')}
          value={draft.cqTemplate}
          onChange={(template) => setDraft((d) => withTemplate(d, template))}
          options={CQ_TEMPLATES.map((x) => ({ value: x, label: t(`template.${x}`) }))}
          testId="question-template"
        />
      </Group>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('editor.parts')}</legend>
        {draft.parts.map((p, i) => {
          const level = cqPartLevel(draft.cqTemplate, i);
          const textError = problem(`parts.${i}.text`);
          const marksError = problem(`parts.${i}.marks`);
          return (
            <div key={i} className="flex flex-col gap-1.5" data-testid="question-part">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium" lang={draft.language}>
                  {labels[i]}.
                </span>
                {level && <span className="text-muted-foreground">{t(`levels.${level}`)}</span>}
              </div>
              <div className="flex items-start gap-2">
                <textarea
                  value={p.text}
                  onChange={(e) => part(i, { text: e.target.value })}
                  rows={2}
                  maxLength={QUESTION_LIMITS.part}
                  className={textareaClass}
                  aria-label={t('editor.part', { label: labels[i]! })}
                  aria-invalid={textError ? true : undefined}
                  data-testid="question-part-text"
                  {...lang}
                />
                {fixed ? (
                  <span className="bg-muted flex h-(--control-h) w-20 shrink-0 items-center justify-center rounded-md text-sm tabular-nums">
                    {t('editor.marksFixed', {
                      n: Number(p.marks),
                      marks: formatCount(Number(p.marks), locale === 'bn' ? 'bn' : 'en'),
                    })}
                  </span>
                ) : (
                  <Input
                    value={p.marks}
                    onChange={(e) => part(i, { marks: e.target.value })}
                    inputMode="numeric"
                    className="w-20 shrink-0"
                    aria-label={t('editor.partMarks', { label: labels[i]! })}
                    aria-invalid={marksError ? true : undefined}
                    data-testid="question-part-marks"
                  />
                )}
                {!fixed && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={draft.parts.length <= 1}
                    onClick={() => set({ parts: draft.parts.filter((_, j) => j !== i) })}
                    aria-label={t('editor.removePart', { label: labels[i]! })}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                )}
              </div>
              {(textError || marksError) && (
                <p className="text-destructive text-sm" role="alert">
                  {textError ?? marksError}
                </p>
              )}
            </div>
          );
        })}
        {!fixed && draft.parts.length < QUESTION_LIMITS.freePartsMax && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => set({ parts: [...draft.parts, { text: '', marks: '' }] })}
          >
            <PlusIcon aria-hidden />
            {t('editor.addPart')}
          </Button>
        )}
      </fieldset>
    </>
  );
}

/** A labelled group of controls that are not one input (a segmented control). */
function Group({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div>{children}</div>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
    </div>
  );
}

function TextAreaField({
  id,
  label,
  hint,
  value,
  onChange,
  error,
  ...props
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
} & Omit<React.ComponentProps<'textarea'>, 'value' | 'onChange' | 'id'>) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={textareaClass}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        {...props}
      />
    </Field>
  );
}
