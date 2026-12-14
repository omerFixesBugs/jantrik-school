'use client';

import {
  assessmentSchemeProblems,
  assessmentSpecOf,
  formatCount,
  formatDate,
  isPlainText,
  overrideContent,
  type AssessmentOverrideStatus,
  type AssessmentOverrideView,
  type AssessmentOverridesResponse,
  type AssessmentSchemeContent,
  type AssessmentSectionSchemeView,
  type SetupAcademicYear,
} from '@jantrik/shared';
import {
  CheckIcon,
  Clock3Icon,
  ListChecksIcon,
  PencilIcon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState } from '@/components/fees/setup/kit';
import { SectionCard, TextField } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { schemeChanges, type SchemeChange } from '@/lib/assessment/override-diff';
import { useAuth } from '@/lib/auth/auth-provider';
import { ApiError } from '@/lib/api/errors';
import { useExamMutation, useExamQuery, useInvalidateExams } from '@/lib/exams/api';
import { useMeContext } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { ExamDialog, LoadError, useName } from './kit';
import {
  ComponentFields,
  ProblemList,
  fromContent,
  toContent,
  type ComponentForm,
  type TermForm,
} from './scheme-form';

// Flexible assessment FA3b-1 (docs/plans/flexible-assessment.md → FA3b): a teacher's own numbers
// for their section and subject (a copy of the subject's scheme, only the numbers changed), and
// the office approving or rejecting them. Only an approved, up-to-date copy counts at publish.

const NOTE_MAX = 500;

const STATUS_TONE: Record<AssessmentOverrideStatus, PillTone> = {
  PROPOSED: 'warning',
  APPROVED: 'success',
  REJECTED: 'destructive',
};
const STATUS_ICON = { PROPOSED: Clock3Icon, APPROVED: CheckIcon, REJECTED: XIcon };

/** Refusals that mean someone else changed it meanwhile: show what is there now. */
const MOVED = new Set([
  'STALE',
  'EXISTS',
  'PARTS_CHANGED',
  'OUT_OF_DATE',
  'NOT_PROPOSED',
  'IN_USE',
]);
function useOnMoved(then?: () => void) {
  const invalidate = useInvalidateExams();
  return (e: unknown) => {
    if (e instanceof ApiError && e.code && MOVED.has(e.code)) {
      invalidate();
      then?.();
    }
  };
}

/** The status, and "out of date" when the subject's scheme moved on since. */
function OverridePills({ override: o }: { override: AssessmentOverrideView }) {
  const t = useTranslations('exams.setup.assessment.override');
  const Icon = STATUS_ICON[o.status];
  return (
    <span className="flex flex-wrap gap-1.5">
      <Pill tone={STATUS_TONE[o.status]}>
        <Icon aria-hidden className="size-3.5" />
        {t(`status.${o.status}`)}
      </Pill>
      {!o.fits && (
        <Pill tone="warning">
          <TriangleAlertIcon aria-hidden className="size-3.5" />
          {t('outOfDate')}
        </Pill>
      )}
    </span>
  );
}

/** The numbers a copy changes, one line each ("Class test: full marks 20 → 25"). */
function ChangeList({
  base,
  copy,
  baseName,
}: {
  base: AssessmentSchemeContent;
  copy: AssessmentSchemeContent;
  baseName: string;
}) {
  const t = useTranslations('exams.setup.assessment.override');
  const ta = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const name = useName();
  const changes = schemeChanges(base, copy);
  if (changes.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('noChanges')}</p>;
  }
  // A number being typed may be blank for a moment: never "NaN".
  const n = (v: number | null) =>
    v === null || !Number.isFinite(v) ? '—' : formatCount(v, locale);
  const line = (c: SchemeChange) => {
    if (c.field === 'termWeight') {
      return t('field.termWeight', { term: name(c.term), from: n(c.from), to: n(c.to) });
    }
    if (c.field === 'aggregation') {
      return t('field.aggregation', {
        part: name(c.part),
        from: ta(`aggregation.${c.from}`),
        to: ta(`aggregation.${c.to}`),
      });
    }
    return t(`field.${c.field}`, { part: name(c.part), from: n(c.from), to: n(c.to) });
  };
  return (
    <div className="flex flex-col gap-1 text-sm" data-testid="override-changes">
      <p className="font-medium">{t('changes', { scheme: baseName })}</p>
      <ul className="list-disc ps-5">
        {changes.map((c, i) => (
          <li key={i}>{line(c)}</li>
        ))}
      </ul>
    </div>
  );
}

// ─────────────────────────── The teacher: their section ───────────────────────────

/** On the class tests page: this section's scheme, its own numbers if any, and changing them. */
export function SectionSchemeCard({
  sectionId,
  subjectId,
}: {
  sectionId: string;
  subjectId: string;
}) {
  const t = useTranslations('exams.setup.assessment.override');
  const name = useName();
  const { client } = useAuth();
  const path = `/assessment/overrides/section?sectionId=${sectionId}&subjectId=${subjectId}`;
  const { data, isLoading, error, refetch } = useExamQuery<AssessmentSectionSchemeView>(path);
  const [dialog, setDialog] = useState<'edit' | 'withdraw' | null>(null);
  const moved = useOnMoved(() => setDialog(null));
  const withdraw = useExamMutation(
    (o: AssessmentOverrideView) =>
      client.api(`/assessment/overrides/${o.id}?version=${o.version}`, { method: 'DELETE' }),
    { success: t('withdrawn'), onSuccess: () => setDialog(null), onError: moved },
  );
  if (isLoading) return <Skeleton className="rounded-card h-28" />;
  if (error || !data) return <LoadError error={error} onRetry={() => void refetch()} />;
  // No scheme: the page says so; there is nothing to change the numbers of.
  if (!data.scheme) return null;
  const o = data.override;
  return (
    <SectionCard
      id="section-scheme"
      title={t('title')}
      hint={t('hint')}
      actions={
        <Button size="sm" variant="outline" onClick={() => setDialog('edit')}>
          <PencilIcon aria-hidden />
          {t('change')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="section-scheme-body">
        {!o ? (
          <p className="text-sm">{t('asIs', { scheme: name(data.scheme) })}</p>
        ) : (
          <>
            <OverridePills override={o} />
            {!o.fits && <p className="text-sm">{t('outOfDateHint')}</p>}
            {o.status === 'REJECTED' && o.decisionNote && (
              <p className="text-sm">{t('rejectedWhy', { note: o.decisionNote })}</p>
            )}
            {o.note && (
              <p className="text-muted-foreground text-sm">{t('noteLine', { note: o.note })}</p>
            )}
            <ChangeList base={o.base.content} copy={o.content} baseName={name(o.base)} />
            {o.inUse ? (
              <p className="text-muted-foreground text-sm">{t('inUse')}</p>
            ) : (
              <div>
                <Button size="sm" variant="ghost" onClick={() => setDialog('withdraw')}>
                  <Undo2Icon aria-hidden />
                  {t('withdraw')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {dialog === 'edit' && (
        <OverrideEditor
          view={data}
          sectionId={sectionId}
          subjectId={subjectId}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'withdraw' && o && (
        <ExamDialog
          onClose={() => setDialog(null)}
          title={t('withdrawTitle')}
          description={t('withdrawBody')}
          submitLabel={t('withdraw')}
          pending={withdraw.isPending}
          onSubmit={() => withdraw.mutate(o)}
          destructive
        />
      )}
    </SectionCard>
  );
}

/**
 * The section's numbers, as the office's scheme editor shows them but numbers only: the terms'
 * shares (when there are several), each part's share, full marks, times and how they combine.
 * An out-of-date copy starts again from the subject's scheme as it is now.
 */
function OverrideEditor({
  view,
  sectionId,
  subjectId,
  onClose,
}: {
  view: AssessmentSectionSchemeView;
  sectionId: string;
  subjectId: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.setup.assessment.override');
  const ta = useTranslations('exams.setup.assessment');
  const locale = useLocale() as Locale;
  const name = useName();
  const { client } = useAuth();
  const scheme = view.scheme!;
  const o = view.override;
  const [terms, setTerms] = useState<TermForm[]>(() =>
    // The copy as it is graded: its numbers on the scheme's parts (the points tables included).
    fromContent(o && o.fits ? overrideContent(scheme.content, o.content) : scheme.content, locale),
  );
  const [note, setNote] = useState(o?.note ?? '');
  const content = toContent(terms);
  const problems = assessmentSchemeProblems(assessmentSpecOf(content));
  const noteNow = note.trim() === '' ? null : note.trim();
  const notePlain = isPlainText(note.trim(), true);
  // Nothing to send: the subject's numbers, or what is already waiting or approved.
  const unchanged =
    schemeChanges(scheme.content, content).length === 0 ||
    (!!o &&
      o.fits &&
      o.status !== 'REJECTED' &&
      schemeChanges(o.content, content).length === 0 &&
      noteNow === o.note);
  const termTotal =
    terms.length > 1 && content.terms.every((term) => Number.isInteger(term.weight))
      ? content.terms.reduce((sum, term) => sum + term.weight, 0)
      : null;
  // Someone changed it meanwhile: close, so it opens again from what is there now.
  const moved = useOnMoved(onClose);
  const save = useExamMutation(
    () => {
      const body = { content, note: noteNow };
      return o
        ? client.api(`/assessment/overrides/${o.id}`, {
            method: 'PATCH',
            json: { version: o.version, ...body },
          })
        : client.api('/assessment/overrides', {
            method: 'POST',
            json: { sectionId, subjectId, ...body },
          });
    },
    { success: t('proposed'), onSuccess: onClose, onError: moved },
  );
  const setTerm = (i: number, patch: Partial<TermForm>) =>
    setTerms((all) => all.map((term, j) => (j === i ? { ...term, ...patch } : term)));
  const setComponent = (i: number, k: number, next: ComponentForm) =>
    setTerm(i, { components: terms[i]!.components.map((c, j) => (j === k ? next : c)) });
  const section = o ? `${name(o.classLevel)} ${o.section.name}` : '';
  return (
    <ExamDialog
      onClose={onClose}
      title={o ? t('editTitle', { section, subject: name(o.subject) }) : t('change')}
      description={t('editHint')}
      submitLabel={t('propose')}
      pending={save.isPending || problems.length > 0 || unchanged || !notePlain}
      onSubmit={() => save.mutate(undefined)}
      testId="override-editor"
      submitTestId="override-editor-save"
      wide
    >
      {terms.map((term, i) => (
        <fieldset key={term.key} className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
          <legend className="px-1 font-semibold">{name(term)}</legend>
          {terms.length > 1 && (
            <TextField
              id={`override-term-${i}-weight`}
              label={ta('termWeight')}
              inputMode="numeric"
              value={term.weight}
              onChange={(weight) => setTerm(i, { weight })}
              className="max-w-48"
            />
          )}
          {term.components.map((c, k) => (
            <ComponentFields
              key={c.key}
              id={`override-${i}-${k}`}
              n={k + 1}
              value={c}
              onChange={(next) => setComponent(i, k, next)}
              numbersOnly
            />
          ))}
        </fieldset>
      ))}
      {termTotal !== null && (
        <p className="text-muted-foreground text-sm">
          {ta('termTotal', { total: formatCount(termTotal, locale) })}
        </p>
      )}
      <ChangeList base={scheme.content} copy={content} baseName={name(scheme)} />
      <TextField
        id="override-note"
        label={t('note')}
        value={note}
        maxLength={NOTE_MAX}
        onChange={setNote}
        error={notePlain ? null : t('notePlain')}
      />
      <ProblemList problems={problems} missingName={false} content={content} />
    </ExamDialog>
  );
}

// ─────────────────────────── The office: every section's numbers ───────────────────────────

/** In the assessment tab: this year's section numbers, waiting ones first, to approve or reject. */
export function OverridesCard() {
  const t = useTranslations('exams.setup.assessment.override');
  const { data: context } = useMeContext();
  const years = useExamQuery<SetupAcademicYear[]>('/setup/academic-years');
  const yearId =
    context?.academicYear?.id ??
    years.data?.find((y) => y.isCurrent)?.id ??
    years.data?.[0]?.id ??
    null;
  const list = useExamQuery<AssessmentOverridesResponse>(
    yearId ? `/assessment/overrides?academicYearId=${yearId}` : null,
  );
  const error = years.error ?? list.error;
  const noYear = !!years.data && !yearId;
  return (
    <SectionCard id="assessment-overrides" title={t('reviewTitle')} hint={t('reviewHint')}>
      {error ? (
        <LoadError
          error={error}
          onRetry={() => void (years.error ? years.refetch() : list.refetch())}
        />
      ) : noYear ? (
        <EmptyState icon={ListChecksIcon} title={t('noYear')} />
      ) : !list.data ? (
        <Skeleton className="rounded-card h-24" />
      ) : list.data.overrides.length === 0 ? (
        <EmptyState icon={ListChecksIcon} title={t('reviewEmpty')} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="assessment-overrides-list">
          {list.data.overrides.map((o) => (
            <OverrideRow key={o.id} override={o} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function OverrideRow({ override: o }: { override: AssessmentOverrideView }) {
  const t = useTranslations('exams.setup.assessment.override');
  const locale = useLocale() as Locale;
  const name = useName();
  const { client } = useAuth();
  const [dialog, setDialog] = useState<'reject' | 'withdraw' | null>(null);
  const [why, setWhy] = useState('');
  const moved = useOnMoved(() => setDialog(null));
  const decide = useExamMutation(
    (input: { approve: boolean; note: string | null }) =>
      client.api<AssessmentOverrideView>(`/assessment/overrides/${o.id}/decision`, {
        method: 'POST',
        json: { version: o.version, ...input },
      }),
    {
      success: (out) => (out.status === 'APPROVED' ? t('approved') : t('rejected')),
      onSuccess: () => setDialog(null),
      onError: moved,
    },
  );
  const withdraw = useExamMutation(
    () => client.api(`/assessment/overrides/${o.id}?version=${o.version}`, { method: 'DELETE' }),
    { success: t('withdrawn'), onSuccess: () => setDialog(null), onError: moved },
  );
  const section = `${name(o.classLevel)} ${o.section.name}`;
  const title = `${section} · ${name(o.subject)}`;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3" data-testid="assessment-override">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{title}</span>
        <OverridePills override={o} />
      </div>
      <p className="text-muted-foreground text-sm">
        {t('by', {
          name: displayUserName(o.proposedBy ?? undefined, locale) || '—',
          date: formatDate(o.proposedAt, locale),
        })}
      </p>
      {o.note && <p className="text-sm">{t('teacherNote', { note: o.note })}</p>}
      {!o.fits && <p className="text-sm">{t('officeOutOfDate')}</p>}
      {o.status === 'REJECTED' && o.decisionNote && (
        <p className="text-sm">{t('rejectedWhy', { note: o.decisionNote })}</p>
      )}
      <ChangeList base={o.base.content} copy={o.content} baseName={name(o.base)} />
      <div className="flex flex-wrap gap-2">
        {o.status === 'PROPOSED' && o.fits && (
          <Button
            size="sm"
            disabled={decide.isPending}
            onClick={() => decide.mutate({ approve: true, note: null })}
            aria-label={t('approveRow', { name: title })}
          >
            <CheckIcon aria-hidden />
            {t('approve')}
          </Button>
        )}
        {o.status === 'PROPOSED' && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDialog('reject')}
            aria-label={t('rejectRow', { name: title })}
          >
            <XIcon aria-hidden />
            {t('reject')}
          </Button>
        )}
        {o.inUse ? (
          <span className="text-muted-foreground self-center text-sm">{t('inUse')}</span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDialog('withdraw')}
            aria-label={t('withdrawRow', { name: title })}
          >
            <Undo2Icon aria-hidden />
            {t('withdraw')}
          </Button>
        )}
      </div>
      {dialog === 'reject' && (
        <ExamDialog
          onClose={() => setDialog(null)}
          title={t('rejectTitle', { section, subject: name(o.subject) })}
          submitLabel={t('reject')}
          pending={decide.isPending || why.trim() === '' || !isPlainText(why.trim(), true)}
          onSubmit={() => decide.mutate({ approve: false, note: why.trim() })}
          destructive
        >
          <TextField
            id={`override-reject-${o.id}`}
            label={t('rejectNote')}
            value={why}
            maxLength={NOTE_MAX}
            onChange={setWhy}
            error={isPlainText(why.trim(), true) ? null : t('notePlain')}
            required
          />
        </ExamDialog>
      )}
      {dialog === 'withdraw' && (
        <ExamDialog
          onClose={() => setDialog(null)}
          title={t('withdrawTitle')}
          description={t('withdrawBody')}
          submitLabel={t('withdraw')}
          pending={withdraw.isPending}
          onSubmit={() => withdraw.mutate(undefined)}
          destructive
        />
      )}
    </li>
  );
}
