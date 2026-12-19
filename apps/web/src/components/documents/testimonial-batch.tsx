'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BOARD_REGISTRATION_MAX,
  BOARD_ROLL_MAX,
  TESTIMONIAL_BATCH_MAX,
  boardIdentifier,
  foldText,
  formatCount,
  isPlainText,
  formatIdentifier,
  parseGpa,
  toAsciiDigits,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupSection,
  type StudentsPage,
  type TestimonialBatchResult,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ClipboardEvent } from 'react';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys, useDocumentError } from '@/lib/documents/api';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { BackLink } from './back-link';
import {
  DraftNote,
  NoTemplate,
  TemplatePicker,
  registerKey,
  useLeavingTemplate,
} from './leaving-forms';
import { PapersPrint } from './paper-print';

// Testimonials for a whole batch (workload item 3, docs/documents.md → Testimonials): a year's
// section (last year's class ten, for the SSC passers), the exam's details once, each student's
// roll, registration number and result in a grid that takes a paste from the board's spreadsheet,
// then one issue and one print. OWNER and ADMIN only, like one testimonial.

/** The grid's typed columns, in paste order (a spreadsheet's columns left to right). */
const COLUMNS = ['roll', 'registrationNo', 'gpa', 'resultText'] as const;
type Column = (typeof COLUMNS)[number];
type Row = Record<Column, string> & { include: boolean };
const EMPTY_ROW: Row = { include: true, roll: '', registrationNo: '', gpa: '', resultText: '' };
/** The result's longest form (boardDetailsSchema's resultText). */
const RESULT_TEXT_MAX = 120;

/** A row's board roll and registration number as the API keeps them, keyed for the repeat check. */
function keysOf(row: Row): string[] {
  const roll = boardIdentifier(row.roll, BOARD_ROLL_MAX);
  const reg = boardIdentifier(row.registrationNo, BOARD_REGISTRATION_MAX);
  return [roll ? `roll:${roll}` : '', reg ? `reg:${reg}` : ''];
}

/**
 * The first cell a row must fix: missing, not a board number, or the same as another ticked
 * row's (a spreadsheet filled down by mistake; the API refuses it too). Nothing when the row is
 * left out or complete.
 */
function rowProblem(row: Row, repeated: Set<string>): Column | null {
  if (!row.include) return null;
  const [roll, reg] = keysOf(row);
  if (!roll || repeated.has(roll)) return 'roll';
  if (!reg || repeated.has(reg)) return 'registrationNo';
  if (row.gpa.trim() ? parseGpa(row.gpa) === null : !row.resultText.trim()) return 'gpa';
  // A paste skips the input's maxLength; the API refuses a longer or control-character result.
  const result = row.resultText;
  if (foldText(result).length > RESULT_TEXT_MAX || !isPlainText(result, true)) return 'resultText';
  return null;
}

/** A setup or student list query of this page (null: not yet). */
function useBatchQuery<T>(path: string | null) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: [...documentKeys.all(tenantId), 'batch', path],
    queryFn: () => client.api<T>(path!),
    enabled: !!path && !!tenantId,
  });
}

export function TestimonialBatch() {
  const t = useTranslations('documents.leaving');
  const tb = useTranslations('documents.leaving.batch');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const tpl = useLeavingTemplate('TESTIMONIAL', null);
  const years = useBatchQuery<SetupAcademicYear[]>('/setup/academic-years');
  const [yearPicked, setYear] = useState('');
  const yearId = yearPicked || years.data?.find((y) => y.isCurrent)?.id || '';
  const levels = useBatchQuery<SetupClassLevel[]>('/setup/class-levels');
  const sections = useBatchQuery<SetupSection[]>(
    yearId ? `/setup/sections?academicYearId=${yearId}` : null,
  );
  const [sectionId, setSectionId] = useState('');
  const levelOrder = new Map((levels.data ?? []).map((l, i) => [l.id, i]));
  const sectionOptions = [...(sections.data ?? [])]
    .sort(
      (a, b) =>
        (levelOrder.get(a.classLevelId) ?? 0) - (levelOrder.get(b.classLevelId) ?? 0) ||
        a.sortOrder - b.sortOrder,
    )
    .map((s) => {
      const level = levels.data?.find((l) => l.id === s.classLevelId);
      const levelName = level ? displayName(level.nameBn, level.nameEn, locale) : '';
      return { value: s.id, label: `${levelName} · ${s.name}` };
    });
  const students = useBatchQuery<StudentsPage>(
    sectionId
      ? `/students?${new URLSearchParams({
          academicYearId: yearId,
          sectionId,
          sort: 'roll',
          pageSize: String(TESTIMONIAL_BATCH_MAX),
        })}`
      : null,
  );

  const [exam, setExam] = useState('');
  const [board, setBoard] = useState('');
  const [session_, setSession] = useState('');
  const [examYear, setExamYear] = useState('');
  const [conduct, setConduct] = useState('');
  const [remarks, setRemarks] = useState('');
  const [rows, setRows] = useState<Record<string, Row>>({});
  const list = students.data?.items ?? [];
  const rowOf = (id: string) => rows[id] ?? EMPTY_ROW;
  const setCell = (id: string, change: Partial<Row>) =>
    setRows((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY_ROW), ...change } }));
  /** What the last paste could not place: lines past the list, cells past the last column. */
  const [pasteLeft, setPasteLeft] = useState<{ lines: number; cells: boolean } | null>(null);

  /**
   * A paste of several cells (from a spreadsheet) fills down and across from the cell pasted in,
   * skipping the students left out (the board's list has only those who sat the exam).
   */
  const paste = (e: ClipboardEvent<HTMLInputElement>, from: number, column: Column) => {
    const text = e.clipboardData.getData('text/plain');
    if (!/[\t\r\n]/.test(text.trim())) return;
    e.preventDefault();
    const lines = text.replace(/(\r\n|\r|\n)+$/, '').split(/\r\n|\r|\n/);
    const first = COLUMNS.indexOf(column);
    const targets = list.slice(from).filter((s) => rowOf(s.id).include);
    const cells = lines.some((line) => first + line.split('\t').length > COLUMNS.length);
    const extra = Math.max(0, lines.length - targets.length);
    setPasteLeft(extra > 0 || cells ? { lines: extra, cells } : null);
    setRows((prev) => {
      const next = { ...prev };
      lines.forEach((line, i) => {
        const student = targets[i];
        if (!student) return;
        const row = { ...(next[student.id] ?? EMPTY_ROW) };
        line.split('\t').forEach((cell, j) => {
          const col = COLUMNS[first + j];
          if (col) row[col] = cell.trim();
        });
        next[student.id] = row;
      });
      return next;
    });
  };

  const yearN = Number(toAsciiDigits(examYear).trim());
  const commonReady =
    !!exam.trim() &&
    !!board.trim() &&
    !!session_.trim() &&
    Number.isInteger(yearN) &&
    yearN >= 1950 &&
    yearN <= 2100 &&
    !!conduct.trim();
  const included = list.filter((s) => rowOf(s.id).include);
  const seen = new Map<string, number>();
  for (const key of included.flatMap((s) => keysOf(rowOf(s.id)))) {
    if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const repeated = new Set([...seen].filter(([, n]) => n > 1).map(([key]) => key));
  const problems = included.filter((s) => rowProblem(rowOf(s.id), repeated) !== null).length;
  const ready = !!tpl.id && commonReady && included.length > 0 && problems === 0;

  const issue = useMutation({
    mutationFn: () =>
      client.api<TestimonialBatchResult>('/documents/testimonials/batch', {
        method: 'POST',
        json: {
          templateId: tpl.id,
          conduct,
          remarks: remarks.trim() || null,
          rows: included.map((s) => {
            const r = rowOf(s.id);
            return {
              studentId: s.id,
              board: {
                exam,
                board,
                roll: r.roll,
                registrationNo: r.registrationNo,
                session: session_,
                year: examYear,
                gpa: r.gpa.trim() || null,
                resultText: r.resultText.trim() || null,
              },
            };
          }),
        },
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: registerKey(tenantId) });
    },
  });

  const nameOf = (id: string) => {
    const s = list.find((x) => x.id === id);
    return s
      ? `${displayName(s.nameBn, s.nameEn, locale)} (${formatIdentifier(s.studentCode)})`
      : id;
  };

  const header = (
    <SectionCard id="testimonial-batch" title={tb('title')} hint={tb('hint')}>
      <DraftNote />
    </SectionCard>
  );

  if (tpl.list.isError || years.isError || levels.isError) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        <Alert variant="destructive">
          <AlertDescription>
            {explain(tpl.list.error ?? years.error ?? levels.error)}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!tpl.list.data || !years.data || !levels.data) {
    return <Skeleton className="rounded-card h-72" />;
  }
  if (tpl.items.length === 0) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <NoTemplate kind="TESTIMONIAL" />
      </div>
    );
  }

  const result = issue.data;
  if (result) {
    return (
      <div className="flex flex-col gap-(--section-gap)" data-testid="batch-issued">
        <BackLink label={t('back')} />
        {header}
        <SectionCard id="batch-result" title={tb('resultTitle')}>
          <p
            className={cn(
              'text-sm',
              result.issued.length > 0 ? 'text-success' : 'text-muted-foreground',
            )}
            role="status"
            data-testid="batch-issued-count"
          >
            {result.issued.length > 0
              ? tb('issuedCount', {
                  count: formatCount(result.issued.length, locale),
                  n: result.issued.length,
                })
              : tb('noneIssued')}
          </p>
          {result.alreadyIssued.length > 0 && (
            <div className="flex flex-col gap-1 text-sm" data-testid="batch-already">
              <p className="font-medium">{tb('alreadyTitle')}</p>
              <ul className="text-muted-foreground list-inside list-disc">
                {result.alreadyIssued.map((a) => (
                  <li key={a.studentId}>
                    {nameOf(a.studentId)} ·{' '}
                    <span dir="ltr" className="tabular-nums">
                      {formatIdentifier(a.serial)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.skipped.length > 0 && (
            <div className="flex flex-col gap-1 text-sm" data-testid="batch-skipped">
              <p className="font-medium">{tb('skippedTitle')}</p>
              <ul className="text-muted-foreground list-inside list-disc">
                {result.skipped.map((s) => (
                  <li key={s.studentId}>
                    {nameOf(s.studentId)} · {tb(`why.${s.why}`)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </SectionCard>
        {result.issued.length > 0 && <PapersPrint papers={result.issued} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <BackLink label={t('back')} />
      {header}
      <SectionCard id="batch-who" title={tb('whoTitle')} hint={tb('whoHint')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            id="batch-year"
            label={label('academic_year', 'Academic Year')}
            value={yearId}
            onChange={(v) => {
              setYear(v);
              setSectionId('');
              setRows({});
              setPasteLeft(null);
              issue.reset();
            }}
            options={years.data.map((y) => ({ value: y.id, label: y.name }))}
          />
          <SelectField
            id="batch-section"
            label={tb('section', {
              classLevel: label('class_level', 'Class'),
              section: label('section', 'Section', { inText: true }),
            })}
            value={sectionId}
            placeholder={tb('sectionPick', {
              section: label('section', 'Section', { inText: true }),
            })}
            onChange={(v) => {
              setSectionId(v);
              setRows({});
              setPasteLeft(null);
              issue.reset();
            }}
            options={sectionOptions}
          />
        </div>
      </SectionCard>

      <SectionCard id="batch-exam" title={t('testimonial.boardTitle')} hint={tb('examHint')}>
        <TemplatePicker items={tpl.items} value={tpl.id} onChange={tpl.setChosen} />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            id="batch-exam-name"
            label={t('testimonial.exam')}
            hint={t('testimonial.examHint')}
            value={exam}
            onChange={setExam}
            maxLength={120}
            required
          />
          <TextField
            id="batch-board"
            label={t('testimonial.board')}
            value={board}
            onChange={setBoard}
            maxLength={120}
            required
          />
          <TextField
            id="batch-session"
            label={t('testimonial.session')}
            hint={t('testimonial.sessionHint')}
            value={session_}
            onChange={setSession}
            maxLength={12}
            required
          />
          <TextField
            id="batch-exam-year"
            label={t('testimonial.year')}
            value={examYear}
            onChange={setExamYear}
            inputMode="numeric"
            maxLength={4}
            required
          />
          <TextField
            id="batch-conduct"
            label={t('testimonial.conduct')}
            value={conduct}
            onChange={setConduct}
            maxLength={120}
            required
          />
          <TextField
            id="batch-remarks"
            label={t('testimonial.remarks')}
            value={remarks}
            onChange={setRemarks}
            maxLength={500}
          />
        </div>
      </SectionCard>

      {sectionId && (
        <SectionCard id="batch-grid" title={tb('gridTitle')} hint={tb('gridHint')}>
          {students.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{explain(students.error)}</AlertDescription>
            </Alert>
          ) : !students.data ? (
            <Skeleton className="rounded-card h-40" />
          ) : list.length === 0 ? (
            <p className="text-muted-foreground text-sm" data-testid="batch-none">
              {tb('none')}
            </p>
          ) : (
            <>
              {students.data.total > list.length && (
                <p className="text-warning text-sm">
                  {tb('tooMany', { max: formatCount(TESTIMONIAL_BATCH_MAX, locale) })}
                </p>
              )}
              {pasteLeft && (
                <p className="text-warning text-sm" role="status" data-testid="batch-paste-left">
                  {pasteLeft.lines > 0 &&
                    tb('pasteLines', {
                      count: formatCount(pasteLeft.lines, locale),
                      n: pasteLeft.lines,
                    })}{' '}
                  {pasteLeft.cells && tb('pasteCells')}
                </p>
              )}
              <div
                aria-hidden
                className="text-muted-foreground hidden gap-2 px-[calc(0.75rem+1px)] text-xs font-medium md:grid md:grid-cols-[minmax(10rem,1.4fr)_repeat(4,minmax(0,1fr))]"
              >
                <span>{label('student', 'Student')}</span>
                <span>{t('testimonial.roll')}</span>
                <span>{t('testimonial.registrationNo')}</span>
                <span>{t('testimonial.gpa')}</span>
                <span>{t('testimonial.resultText')}</span>
              </div>
              <ul className="flex flex-col gap-2" data-testid="batch-rows">
                {list.map((s, index) => {
                  const row = rowOf(s.id);
                  const problem = rowProblem(row, repeated);
                  const twice = row.include && keysOf(row).some((k) => repeated.has(k));
                  const cell = (
                    column: Column,
                    name: string,
                    mode: 'numeric' | 'decimal' | 'text',
                  ) => (
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                      <span className="text-muted-foreground md:sr-only">{name}</span>
                      <Input
                        value={row[column]}
                        onChange={(e) => setCell(s.id, { [column]: e.target.value })}
                        onPaste={(e) => paste(e, index, column)}
                        inputMode={mode}
                        maxLength={
                          column === 'resultText'
                            ? RESULT_TEXT_MAX
                            : column === 'roll'
                              ? BOARD_ROLL_MAX
                              : BOARD_REGISTRATION_MAX
                        }
                        disabled={!row.include}
                        aria-invalid={problem === column || undefined}
                        data-testid={`batch-${column}`}
                        className="tabular-nums"
                      />
                    </label>
                  );
                  return (
                    <li
                      key={s.id}
                      data-testid="batch-row"
                      data-student={s.id}
                      className={cn(
                        'rounded-card grid gap-2 border p-3 md:grid-cols-[minmax(10rem,1.4fr)_repeat(4,minmax(0,1fr))] md:items-center',
                        !row.include && 'opacity-60',
                      )}
                    >
                      <label className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={row.include}
                          onChange={(e) => setCell(s.id, { include: e.target.checked })}
                          className="size-4 shrink-0"
                          data-testid="batch-include"
                        />
                        <span className="min-w-0">
                          <span className="block truncate font-medium">
                            {displayName(s.nameBn, s.nameEn, locale)}
                          </span>
                          <span className="text-muted-foreground block text-xs" dir="ltr">
                            {formatIdentifier(s.studentCode)}
                            {s.enrolment?.roll != null &&
                              ` · ${tb('classRoll')} ${s.enrolment.roll}`}
                          </span>
                        </span>
                      </label>
                      <div className="grid grid-cols-2 gap-2 md:contents">
                        {cell('roll', t('testimonial.roll'), 'numeric')}
                        {cell('registrationNo', t('testimonial.registrationNo'), 'numeric')}
                        {cell('gpa', t('testimonial.gpa'), 'decimal')}
                        {cell('resultText', t('testimonial.resultText'), 'text')}
                      </div>
                      {twice && (
                        <p
                          className="text-destructive text-xs md:col-span-5"
                          data-testid="batch-twice"
                        >
                          {tb('twice')}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {issue.isError && (
            <Alert variant="destructive" data-testid="leaving-error">
              <AlertDescription>{explain(issue.error)}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {problems > 0 && (
              <p className="text-destructive text-sm" data-testid="batch-problems">
                {tb('problems', { count: formatCount(problems, locale), n: problems })}
              </p>
            )}
            <Button
              disabled={!ready || issue.isPending}
              onClick={() => issue.mutate()}
              data-testid="batch-issue"
            >
              {tb('issue', {
                count: formatCount(included.length, locale),
                n: included.length,
              })}
            </Button>
          </div>
        </SectionCard>
      )}
    </div>
  );
}
