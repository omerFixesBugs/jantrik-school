'use client';

import {
  aggregateComponent,
  assessmentSource,
  isFeed,
  formatCount,
  formatDate,
  formatIdentifier,
  formatMarks,
  toAsciiDigits,
  toBanglaDigits,
  todayIn,
  type AssessmentGridView,
  type AssessmentSectionSchemeView,
  type AssessmentInstanceView,
  type AssessmentMineItem,
  type IsoDate,
} from '@jantrik/shared';
import { ChevronRightIcon, ClipboardListIcon, PencilIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { DateInput } from '@/components/date-input';
import { EmptyState } from '@/components/fees/setup/kit';
import { Field, SectionCard, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useExamMutation, useExamQuery } from '@/lib/exams/api';
import { ExamDialog, LoadError, useName } from './kit';
import { SectionSchemeCard } from './override-card';

const gridHref = (sectionId: string, subjectId: string) =>
  `/exams/assessments?section=${sectionId}&subject=${subjectId}`;

/** The section's subjects the caller enters class tests for (a scheme in use). */
export function MyAssessments() {
  const t = useTranslations('exams.assessments');
  const locale = useLocale() as Locale;
  const name = useName();
  const { data, isLoading, error, refetch } =
    useExamQuery<AssessmentMineItem[]>('/assessment/mine');
  if (isLoading) return <Skeleton className="h-40 rounded-card" />;
  if (error) return <LoadError error={error} onRetry={() => void refetch()} />;
  if (!data || data.length === 0) {
    return (
      <EmptyState
        icon={ClipboardListIcon}
        title={t('noneTitle')}
        text={t('noneText')}
        testId="assessments-none"
      />
    );
  }
  return (
    <SectionCard id="my-assessments" title={t('mineTitle')} hint={t('mineHint')}>
      <ul className="divide-y">
        {data.map((x) => (
          <li key={`${x.section.id}:${x.subject.id}`}>
            <Link
              href={gridHref(x.section.id, x.subject.id)}
              className="hover:bg-muted focus-visible:ring-ring flex min-h-14 items-center gap-3 rounded-lg px-2 py-2 outline-none focus-visible:ring-3"
              data-testid="my-assessment"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">
                  {name(x.subject)} · {name(x.section.classLevel)} {x.section.name}
                </span>
                <span className="text-muted-foreground block text-sm">
                  {t('columns', { count: formatCount(x.columns, locale), n: x.columns })}
                </span>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="text-muted-foreground size-5 rtl:rotate-180"
              />
            </Link>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

type Part = NonNullable<
  AssessmentGridView['scheme']
>['content']['terms'][number]['components'][number];

/** A section's subject: its columns part by part, and every mark so far. */
export function AssessmentGrid({ sectionId, subjectId }: { sectionId: string; subjectId: string }) {
  const t = useTranslations('exams.assessments');
  const locale = useLocale() as Locale;
  const name = useName();
  const path = `/assessment/grid?sectionId=${sectionId}&subjectId=${subjectId}`;
  const { data: loaded, isLoading, error, refetch } = useExamQuery<AssessmentGridView>(path);
  // The section's own numbers (FA3b-1), the same query as its card's.
  const own = useExamQuery<AssessmentSectionSchemeView>(
    loaded?.scheme
      ? `/assessment/overrides/section?sectionId=${sectionId}&subjectId=${subjectId}`
      : null,
  ).data?.override;
  const [dialog, setDialog] = useState<
    { termKey: string; part: Part } | { column: AssessmentInstanceView } | null
  >(null);
  if (isLoading) return <Skeleton className="h-64 rounded-card" />;
  if (error || !loaded) return <LoadError error={error} onRetry={() => void refetch()} />;
  // Approved and fitting, they grade the section: the parts' counts and aggregates follow them.
  // The same terms and parts, so the columns (under the subject's scheme) group as before.
  const data: AssessmentGridView =
    own &&
    own.status === 'APPROVED' &&
    own.fits &&
    loaded.scheme &&
    own.base.id === loaded.scheme.id
      ? { ...loaded, scheme: { ...loaded.scheme, content: own.content } }
      : loaded;
  const entered = (id: string) => data.marks.filter((m) => m.assessmentId === id).length;
  const columnHref = (id: string) => `${gridHref(sectionId, subjectId)}&column=${id}`;
  const terms = data.scheme?.content.terms ?? [];
  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="assessment-grid">
      <header className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">
          {name(data.subject)} · {name(data.section.classLevel)} {data.section.name}
        </h2>
        {data.scheme && (
          <p className="text-muted-foreground text-sm">
            {t('schemeLine', { scheme: name(data.scheme) })}
          </p>
        )}
      </header>
      {data.scheme && <SectionSchemeCard sectionId={sectionId} subjectId={subjectId} />}
      {!data.scheme && (
        <Alert data-testid="assessment-no-scheme">
          <AlertDescription>{t('noScheme')}</AlertDescription>
        </Alert>
      )}
      {/* A feed (FA4) has no columns: its marks come from the daily lesson evaluation or (FA4-H)
          the Hifz register. */}
      {terms.flatMap((term) =>
        term.components
          .filter((part) => isFeed(assessmentSource(part.kind)))
          .map((part) => (
            <p
              key={`${term.key}:${part.key}`}
              className="text-muted-foreground text-sm"
              data-testid="assessment-feed-part"
            >
              {t(assessmentSource(part.kind) === 'HIFZ' ? 'hifzPart' : 'feedPart', {
                part: terms.length > 1 ? `${name(term)} · ${name(part)}` : name(part),
              })}
            </p>
          )),
      )}
      {terms.map((term) =>
        term.components
          .filter((part) => assessmentSource(part.kind) === 'ENTRY')
          .map((part) => {
            const columns = data.assessments.filter(
              (a) =>
                a.schemeId === data.scheme!.id &&
                a.termKey === term.key &&
                a.componentKey === part.key,
            );
            return (
              <SectionCard
                key={`${term.key}:${part.key}`}
                id={`part-${term.key}-${part.key}`}
                title={terms.length > 1 ? `${name(term)} · ${name(part)}` : name(part)}
                hint={t('partHint', {
                  planned: formatCount(part.instances, locale),
                  done: formatCount(columns.length, locale),
                })}
              >
                <div className="flex flex-col gap-2" data-testid="assessment-part">
                  {columns.length > 0 && (
                    <ul className="divide-y">
                      {columns.map((c) => (
                        <li key={c.id} className="flex items-center gap-2">
                          <Link
                            href={columnHref(c.id)}
                            className="hover:bg-muted focus-visible:ring-ring flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 outline-none focus-visible:ring-3"
                            data-testid="assessment-column"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block font-medium">{c.title}</span>
                              <span className="text-muted-foreground block text-sm">
                                {t('columnMeta', {
                                  date: formatDate(c.heldOn, locale),
                                  full: formatCount(c.fullMarks, locale),
                                  done: formatCount(entered(c.id), locale),
                                  total: formatCount(data.students.length, locale),
                                })}
                              </span>
                            </span>
                            <ChevronRightIcon
                              aria-hidden
                              className="text-muted-foreground size-5 rtl:rotate-180"
                            />
                          </Link>
                          <Button
                            variant="ghost"
                            size="icon-lg"
                            aria-label={t('editColumn', { title: c.title })}
                            onClick={() => setDialog({ column: c })}
                            data-testid="assessment-column-edit"
                          >
                            <PencilIcon aria-hidden />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Button
                    variant="outline"
                    className="w-fit"
                    onClick={() => setDialog({ termKey: term.key, part })}
                    data-testid="assessment-new-column"
                  >
                    <PlusIcon aria-hidden />
                    {t('newColumn')}
                  </Button>
                </div>
              </SectionCard>
            );
          }),
      )}
      {data.assessments.length > 0 && <MarksTable data={data} />}
      {dialog && (
        <ColumnDialog
          key={'column' in dialog ? dialog.column.id : `${dialog.termKey}:${dialog.part.key}`}
          sectionId={sectionId}
          subjectId={subjectId}
          target={dialog}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

/**
 * Every mark so far, a student a row (scrolls sideways on a phone): each part's columns, then the
 * student's aggregate of that part as it stands (the plan's live aggregate, by the scheme's rule).
 */
function MarksTable({ data }: { data: AssessmentGridView }) {
  const t = useTranslations('exams.assessments');
  const tm = useTranslations('exams.marks');
  const locale = useLocale() as Locale;
  const name = useName();
  const by = new Map(data.marks.map((m) => [`${m.assessmentId}:${m.studentId}`, m]));
  // Later columns have larger orders (the grid lists them by date): LATEST takes the last.
  const order = new Map(data.assessments.map((a, i) => [a.id, i]));
  const groups: { key: string; part: Part | null; columns: AssessmentInstanceView[] }[] = [];
  for (const term of data.scheme?.content.terms ?? []) {
    for (const part of term.components) {
      const columns = data.assessments.filter(
        (a) =>
          a.schemeId === data.scheme!.id && a.termKey === term.key && a.componentKey === part.key,
      );
      if (columns.length > 0) groups.push({ key: `${term.key}:${part.key}`, part, columns });
    }
  }
  const grouped = new Set(groups.flatMap((g) => g.columns.map((c) => c.id)));
  const rest = data.assessments.filter((a) => !grouped.has(a.id));
  if (rest.length > 0) groups.push({ key: 'rest', part: null, columns: rest });
  const cell = (c: AssessmentInstanceView, studentId: string) => {
    const m = by.get(`${c.id}:${studentId}`);
    if (!m) return '–';
    if (m.absent) {
      return m.madeUpH !== null
        ? `${tm('absentShort')} → ${formatMarks(m.madeUpH, locale)}`
        : tm('absentShort');
    }
    return m.scoreH !== null ? formatMarks(m.scoreH, locale) : '–';
  };
  const aggregate = (part: Part, columns: AssessmentInstanceView[], studentId: string) => {
    try {
      const r = aggregateComponent(
        part,
        columns.map((c) => {
          const m = by.get(`${c.id}:${studentId}`);
          return {
            order: order.get(c.id)!,
            fullMarks: c.fullMarks,
            scoreH: m?.scoreH ?? null,
            absent: m?.absent ?? false,
            madeUpH: m?.madeUpH ?? null,
          };
        }),
      );
      return r.aggregateH === null
        ? '–'
        : `${formatMarks(r.aggregateH, locale)}/${formatCount(r.outOf, locale)}`;
    } catch {
      return '–';
    }
  };
  return (
    <SectionCard id="assessment-marks" title={t('marksTitle')}>
      <div className="-mx-1 overflow-x-auto px-1">
        <table className="w-max min-w-full text-sm">
          <thead>
            <tr className="text-muted-foreground border-b text-start">
              <th scope="col" className="bg-card sticky start-0 px-2 py-2 text-start font-medium">
                {t('student')}
              </th>
              {groups.map((g) => [
                ...g.columns.map((c) => (
                  <th key={c.id} scope="col" className="px-2 py-2 text-end font-medium">
                    {c.title}
                    <span className="block font-normal">/{formatCount(c.fullMarks, locale)}</span>
                  </th>
                )),
                g.part && (
                  <th
                    key={`${g.key}:total`}
                    scope="col"
                    className="text-foreground px-2 py-2 text-end font-semibold"
                  >
                    {t('aggregate', { part: name(g.part) })}
                  </th>
                ),
              ])}
            </tr>
          </thead>
          <tbody>
            {data.students.map((st) => (
              <tr key={st.studentId} className="border-b last:border-0">
                <th scope="row" className="bg-card sticky start-0 px-2 py-2 text-start font-medium">
                  <span className="font-numeric text-muted-foreground me-2">
                    {st.roll != null ? formatIdentifier(st.roll) : '–'}
                  </span>
                  {name(st)}
                </th>
                {groups.map((g) => [
                  ...g.columns.map((c) => (
                    <td key={c.id} className="font-numeric px-2 py-2 text-end">
                      {cell(c, st.studentId)}
                    </td>
                  )),
                  g.part && (
                    <td
                      key={`${g.key}:total`}
                      className="font-numeric px-2 py-2 text-end font-semibold"
                      data-testid="assessment-aggregate"
                    >
                      {aggregate(g.part, g.columns, st.studentId)}
                    </td>
                  ),
                ])}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}

/** A new column for a part, or an existing one's title, date and full marks (or its removal). */
function ColumnDialog({
  sectionId,
  subjectId,
  target,
  onClose,
}: {
  sectionId: string;
  subjectId: string;
  target: { termKey: string; part: Part } | { column: AssessmentInstanceView };
  onClose: () => void;
}) {
  const t = useTranslations('exams.assessments');
  const locale = useLocale() as Locale;
  const name = useName();
  const { client } = useAuth();
  const existing = 'column' in target ? target.column : null;
  const [title, setTitle] = useState(existing?.title ?? '');
  const [heldOn, setHeldOn] = useState<IsoDate | ''>(existing?.heldOn ?? todayIn('Asia/Dhaka'));
  const [fullMarks, setFullMarks] = useState(() => {
    const n = String(existing?.fullMarks ?? ('part' in target ? target.part.fullMarks : 20));
    return locale === 'bn' ? toBanglaDigits(n) : n;
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const full = Number(toAsciiDigits(fullMarks.trim()));
  const valid = title.trim() !== '' && heldOn !== '' && Number.isInteger(full) && full >= 1;
  const save = useExamMutation(
    () =>
      existing
        ? client.api(`/assessment/instances/${existing.id}`, {
            method: 'PATCH',
            json: { version: existing.version, title: title.trim(), heldOn, fullMarks: full },
          })
        : client.api('/assessment/instances', {
            method: 'POST',
            json: {
              sectionId,
              subjectId,
              termKey: (target as { termKey: string }).termKey,
              componentKey: (target as { part: Part }).part.key,
              title: title.trim(),
              heldOn,
              fullMarks: full,
            },
          }),
    { success: t('saved'), onSuccess: onClose },
  );
  const remove = useExamMutation(
    () => client.api(`/assessment/instances/${existing!.id}`, { method: 'DELETE' }),
    { success: t('deleted'), onSuccess: onClose },
  );
  if (confirmDelete && existing) {
    return (
      <ExamDialog
        onClose={() => setConfirmDelete(false)}
        title={t('deleteTitle', { title: existing.title })}
        description={t('deleteBody')}
        submitLabel={t('delete')}
        destructive
        pending={remove.isPending}
        onSubmit={() => remove.mutate(undefined)}
        submitTestId="assessment-delete-confirm"
      />
    );
  }
  return (
    <ExamDialog
      onClose={onClose}
      title={
        existing ? t('editTitle') : t('newTitle', { part: name((target as { part: Part }).part) })
      }
      submitLabel={existing ? t('save') : t('create')}
      pending={save.isPending}
      onSubmit={() => valid && save.mutate(undefined)}
      testId="assessment-column-dialog"
      submitTestId="assessment-column-save"
    >
      <div className="flex flex-col gap-4">
        <TextField
          id="assessment-title"
          label={t('title')}
          value={title}
          onChange={setTitle}
          maxLength={80}
          placeholder={t('titlePlaceholder')}
          required
        />
        <Field id="assessment-held-on" label={t('heldOn')} required>
          <DateInput id="assessment-held-on" value={heldOn} onValueChange={setHeldOn} required />
        </Field>
        <TextField
          id="assessment-full-marks"
          label={t('fullMarks')}
          value={fullMarks}
          onChange={setFullMarks}
          inputMode="numeric"
          hint={t('fullMarksHint')}
          required
        />
        {existing && (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive w-fit"
            onClick={() => setConfirmDelete(true)}
            data-testid="assessment-column-delete"
          >
            {t('delete')}
          </Button>
        )}
      </div>
    </ExamDialog>
  );
}
