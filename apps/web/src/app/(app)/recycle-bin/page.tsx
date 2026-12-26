'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CQ_PART_LABELS,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTime,
  formatWallClock,
  MCQ_OPTION_LABELS,
  type RecycleBinItemView,
  type RecycleBinKind,
  type RecycleBinList,
  type RecycleBinPreview,
  type RecycleBinPreviewBody,
  type RecycleBinRestored,
  type RecycleBinSectionFull,
  type Role,
} from '@jantrik/shared';
import { ArrowRightIcon, RotateCcwIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { Pill } from '@/components/kit/pill';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';
import {
  binKinds,
  binName,
  binRestoreState,
  binSeesAll,
  RECYCLE_BIN_KEY,
  RESTORED_QUERY_ROOTS,
  restoredHref,
  sectionFullOf,
} from '@/lib/recycle-bin';

type Filter = 'ALL' | RecycleBinKind;

/**
 * What a restore answered, shown under its item: what came back with a link to it (and a student's
 * rolls given to someone else meanwhile), or why not in words.
 */
type Outcome =
  | { id: string; ok: true; text: string; notes: string[]; href: string }
  | { id: string; ok: false; message: string };

/** A restore and whether it overrides a full section (OWNER/ADMIN, after "Restore anyway"). */
type RestoreRequest = { item: RecycleBinItemView; overrideCapacity?: boolean };

/**
 * The recycle bin (phase 2 item 7a, docs/recycle-bin.md): deleted questions, draft papers,
 * routine versions not yet in force and deactivated students, newest first, kept 30 days;
 * OWNER/ADMIN preview one (its counts and first lines) and restore it, answered with a link to it
 * or the conflict in words. A teacher (the owner's decision of 20 Dec 2026) sees only the items
 * they deleted, "Items you deleted", and restores their questions and papers; a kind only an owner
 * or admin restores says so in place of the button.
 */
export default function RecycleBinPage() {
  return (
    <PageGate page="recycleBin">
      <RecycleBin />
    </PageGate>
  );
}

function RecycleBin() {
  const t = useTranslations('recycleBin');
  const ts = useTranslations('studentStatus');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useBinError();
  // PageGate renders this only once the context is here.
  const me = useMeContext().data;
  const roles: Role[] = me?.roles ?? [];
  // The institute's today: no Restore after an item's last day (the API would refuse it).
  const today = me?.today ?? '';
  const stateOf = (item: RecycleBinItemView) => binRestoreState(item, roles, today);
  const seesAll = binSeesAll(roles);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [viewing, setViewing] = useState<RecycleBinItemView | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // A student's restore refused for a full section: asked "Restore anyway" (the owner, 22 Dec 2026).
  const [full, setFull] = useState<{
    item: RecycleBinItemView;
    full: RecycleBinSectionFull;
  } | null>(null);
  const student = label('student', 'Student');
  const kindsText = (k: RecycleBinKind) => t(`kinds.${k}`, { student });
  const itemTitle = (item: RecycleBinItemView) => {
    const s = item.summary;
    switch (s.kind) {
      case 'ROUTINE_VERSION':
        return t('routineFrom', { date: formatDate(s.validFrom, locale, 'long') });
      case 'STUDENT':
        return binName(s.name, locale) || formatIdentifier(s.studentCode);
      default:
        return item.label;
    }
  };
  const restoredWords = useRestoredWords();
  const list = useInfiniteQuery({
    queryKey: [RECYCLE_BIN_KEY, session?.tenant?.id, 'list', filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams();
      if (filter !== 'ALL') query.set('kind', filter);
      if (pageParam) query.set('before', idPart(pageParam));
      const qs = query.toString();
      return client.api<RecycleBinList>(`/recycle-bin${qs ? `?${qs}` : ''}`);
    },
    getNextPageParam: (last) => last.next,
  });
  const restore = useMutation({
    mutationFn: ({ item, overrideCapacity }: RestoreRequest) =>
      client.api<RecycleBinRestored>(`/recycle-bin/${idPart(item.id)}/restore`, {
        method: 'POST',
        ...(overrideCapacity ? { json: { overrideCapacity: true } } : {}),
      }),
    onSuccess: (done) => {
      setFull(null);
      for (const root of RESTORED_QUERY_ROOTS[done.kind]) {
        void queryClient.invalidateQueries({ queryKey: [root] });
      }
      const title = itemTitle(done);
      setOutcome({
        id: done.id,
        ok: true,
        text:
          done.summary.kind === 'STUDENT'
            ? t('restoredStudent', { label: title, status: ts(done.summary.statusBefore) })
            : t('restoredText', { label: title }),
        notes: restoredWords(done.rollsLeftOut ?? [], done.notEnrolledIn ?? null),
        href: restoredHref(done),
      });
      setViewing(null);
    },
    onError: (e, { item }) => {
      setViewing(null);
      const seats = sectionFullOf(e);
      if (seats) {
        setOutcome(null);
        setFull({ item, full: seats });
        return;
      }
      setFull(null);
      setOutcome({ id: item.id, ok: false, message: describe(e) });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: [RECYCLE_BIN_KEY] }),
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const options = [
    { value: 'ALL' as const, label: t('all') },
    ...binKinds(roles).map((k) => ({ value: k, label: kindsText(k) })),
  ];
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground max-w-prose">
        {seesAll
          ? t('intro', { student: label('student', 'Student', { inText: true }) })
          : t('introOwn')}
      </p>
      {/* Five choices are wider than a phone: the row scrolls rather than the page. */}
      <div className="-mx-1 max-w-full self-start overflow-x-auto px-1 py-0.5">
        <SegmentedControl
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setOutcome(null);
          }}
          options={options}
          label={t('filter')}
          testId="bin-filter"
        />
      </div>
      {list.isError ? (
        <Alert>
          <AlertDescription>{describe(list.error)}</AlertDescription>
        </Alert>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {filter === 'ALL' ? t('empty') : t('emptyKind', { kind: kindsText(filter) })}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="bin-list">
          {items.map((item) => (
            <BinRow
              key={item.id}
              item={item}
              title={itemTitle(item)}
              state={stateOf(item)}
              outcome={outcome?.id === item.id ? outcome : null}
              restoring={restore.isPending && restore.variables?.item.id === item.id}
              onView={() => setViewing(item)}
              onRestore={() => restore.mutate({ item })}
            />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
          data-testid="bin-more"
        >
          {t('more')}
        </Button>
      )}
      {viewing && (
        <PreviewDialog
          item={viewing}
          title={itemTitle(viewing)}
          state={stateOf(viewing)}
          restoring={restore.isPending}
          onRestore={() => restore.mutate({ item: viewing })}
          onClose={() => setViewing(null)}
        />
      )}
      {full && (
        <SectionFullDialog
          name={itemTitle(full.item)}
          full={full.full}
          restoring={restore.isPending}
          onRestore={() => restore.mutate({ item: full.item, overrideCapacity: true })}
          onClose={() => setFull(null)}
        />
      )}
    </div>
  );
}

/**
 * A student's restore into a full section (409 SECTION_FULL, the owner's decision of 22 Dec 2026):
 * "<section> is full: <enrolled> of <capacity>", then "Restore anyway" (sends `overrideCapacity`)
 * or Cancel. Only an owner or admin gets here: a teacher never restores a student.
 */
function SectionFullDialog({
  name,
  full,
  restoring,
  onRestore,
  onClose,
}: {
  name: string;
  full: RecycleBinSectionFull;
  restoring: boolean;
  onRestore: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('recycleBin.sectionFull');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const words = {
    section: label('section', 'Section'),
    sectionName: full.sectionName,
    name,
    enrolled: formatCount(full.enrolled, locale),
    capacity: formatCount(full.capacity, locale),
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="bin-section-full">
        <DialogHeader>
          <DialogTitle className="break-words">{t('title', words)}</DialogTitle>
          <DialogDescription>{t('body', words)}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button onClick={onRestore} disabled={restoring} data-testid="bin-restore-anyway">
            <RotateCcwIcon aria-hidden />
            {t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BinRow({
  item,
  title,
  state,
  outcome,
  restoring,
  onView,
  onRestore,
}: {
  item: RecycleBinItemView;
  title: string;
  /** Restore offered, or why not: done, past its last day, or an owner's or admin's to do. */
  state: RestoreState;
  outcome: Outcome | null;
  restoring: boolean;
  onView: () => void;
  onRestore: () => void;
}) {
  const t = useTranslations('recycleBin');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const restored = item.restoredAt !== null;
  // A name the institute knows (a staff profile); an account without one is left unnamed.
  const deletedBy = personName(item.deletedBy, locale);
  const restoredBy = item.restoredBy ? personName(item.restoredBy, locale) : '';
  return (
    <li
      className="bg-card flex flex-col gap-2 rounded-xl border p-3 shadow-xs"
      data-testid="bin-item"
      data-kind={item.kind}
      data-entity={item.entityId}
      data-restored={restored}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <span className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <Pill tone="neutral">
              {t(`kind.${item.kind}`, { student: label('student', 'Student') })}
            </Pill>
            {restored && <Pill tone="success">{t('restoredPill')}</Pill>}
          </span>
          <span className="font-medium break-words" data-testid="bin-label">
            {title}
          </span>
          <Summary item={item} />
          <span className="text-muted-foreground text-sm">
            {deletedBy
              ? t('deleted', {
                  name: deletedBy,
                  date: formatDate(item.deletedAt, locale, 'medium'),
                  time: formatTime(item.deletedAt, locale),
                })
              : t('deletedNoName', {
                  date: formatDate(item.deletedAt, locale, 'medium'),
                  time: formatTime(item.deletedAt, locale),
                })}
          </span>
          <span className="text-muted-foreground text-sm">
            {!item.restoredAt
              ? t('until', { date: formatDate(item.lastDay, locale, 'long') })
              : restoredBy
                ? t('restoredOn', {
                    name: restoredBy,
                    date: formatDate(item.restoredAt, locale, 'medium'),
                  })
                : t('restoredNoName', { date: formatDate(item.restoredAt, locale, 'medium') })}
          </span>
        </span>
        <span className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onView} data-testid="bin-view">
            {t('view')}
          </Button>
          {state === 'restore' && (
            <Button size="sm" onClick={onRestore} disabled={restoring} data-testid="bin-restore">
              <RotateCcwIcon aria-hidden />
              {restoring ? t('restoring') : t('restore')}
            </Button>
          )}
        </span>
      </div>
      <NoRestore state={state} />
      {outcome && (
        <Alert variant={outcome.ok ? 'default' : 'destructive'} data-testid="bin-outcome">
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {outcome.ok ? (
              <>
                <span>{outcome.text}</span>
                {outcome.notes.map((note) => (
                  <span key={note} className="basis-full" data-testid="bin-outcome-note">
                    {note}
                  </span>
                ))}
                <Link
                  href={outcome.href}
                  className="inline-flex min-h-11 items-center gap-1 font-medium underline underline-offset-3"
                  data-testid="bin-open"
                >
                  {t('open')}
                  <ArrowRightIcon aria-hidden className="size-4 rtl:rotate-180" />
                </Link>
              </>
            ) : (
              <span>{outcome.message}</span>
            )}
          </AlertDescription>
        </Alert>
      )}
    </li>
  );
}

/**
 * The kind's own line: a question's subject and class, a paper's exam, a routine's year, a
 * student's code, class, section and roll, and the status they had.
 */
function Summary({ item }: { item: RecycleBinItemView }) {
  const t = useTranslations('recycleBin.summary');
  const ts = useTranslations('studentStatus');
  const joined = useJoined();
  const label = useLabel();
  const locale = useLocale() as Locale;
  const n = (v: number) => formatCount(v, locale);
  const s = item.summary;
  const lines: string[] = [];
  switch (s.kind) {
    case 'QUESTION':
      lines.push(
        t('question', {
          subject: binName(s.subject, locale),
          classLevel: binName(s.classLevel, locale),
        }),
        joined('detail', [
          s.questionKind === 'MCQ' ? t('MCQ') : t('CQ', { marks: n(s.marks) }),
          s.chapter ? t('chapter', { chapter: s.chapter }) : null,
          s.picture ? t('picture') : null,
        ]),
      );
      break;
    case 'QUESTION_PAPER':
      lines.push(
        t('paper', {
          exam: binName(s.exam, locale),
          subject: binName(s.subject, locale),
          classLevel: binName(s.classLevel, locale),
        }),
        t('paperCounts', { mcq: n(s.mcq), cq: n(s.cq) }),
      );
      break;
    case 'ROUTINE_VERSION':
      lines.push(
        joined('detail', [t('routine', { year: s.year }), s.note]),
        t('routineCounts', { periods: n(s.periods), cells: n(s.cells) }),
      );
      break;
    case 'STUDENT': {
      const classLevel = s.classLevel ? binName(s.classLevel, locale) : null;
      lines.push(
        joined('detail', [
          formatIdentifier(s.studentCode),
          classLevel && s.section
            ? t('placement', { classLevel, section: label('section', 'Section'), name: s.section })
            : classLevel,
          s.roll === null
            ? null
            : t('roll', { roll: label('roll', 'Roll'), number: formatIdentifier(s.roll) }),
          s.year,
        ]),
        t('statusBefore', { status: ts(s.statusBefore) }),
      );
      break;
    }
  }
  return (
    <>
      {lines.map((line) => (
        <span key={line} className="text-sm break-words">
          {line}
        </span>
      ))}
    </>
  );
}

function PreviewDialog({
  item,
  title,
  state,
  restoring,
  onRestore,
  onClose,
}: {
  item: RecycleBinItemView;
  title: string;
  state: RestoreState;
  restoring: boolean;
  onRestore: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('recycleBin');
  const tc = useTranslations('common');
  const label = useLabel();
  const { client, session } = useAuth();
  const describe = useBinError();
  const preview = useQuery({
    queryKey: [RECYCLE_BIN_KEY, session?.tenant?.id, 'preview', item.id],
    queryFn: () => client.api<RecycleBinPreview>(`/recycle-bin/${idPart(item.id)}`),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
        data-testid="bin-preview"
      >
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>
            {t('format.previewOf', {
              kind: t(`kind.${item.kind}`, { student: label('student', 'Student') }),
              what: t('preview.title'),
            })}
          </DialogDescription>
        </DialogHeader>
        {preview.isError ? (
          <Alert>
            <AlertDescription>{describe(preview.error)}</AlertDescription>
          </Alert>
        ) : !preview.data ? (
          <Skeleton className="h-40 rounded-lg" />
        ) : (
          <PreviewBody body={preview.data.body} />
        )}
        <NoRestore state={state} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tc('close')}
          </Button>
          {state === 'restore' && (
            <Button onClick={onRestore} disabled={restoring} data-testid="bin-preview-restore">
              <RotateCcwIcon aria-hidden />
              {restoring ? t('restoring') : t('restore')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Counts and first lines, in words: never the kept rows themselves. */
function PreviewBody({ body }: { body: RecycleBinPreviewBody }) {
  const t = useTranslations('recycleBin.preview');
  const f = useTranslations('recycleBin.format');
  const ts = useTranslations('studentStatus');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const n = (v: number) => formatCount(v, locale);
  const heading = 'text-muted-foreground text-sm font-medium';
  switch (body.kind) {
    case 'QUESTION':
      return (
        <div className="flex flex-col gap-3">
          <p className="break-words whitespace-pre-wrap">{body.stem}</p>
          {body.options && (
            <div className="flex flex-col gap-1">
              <span className={heading}>{t('options')}</span>
              <ol className="flex flex-col gap-1">
                {body.options.map((o, i) => (
                  <li key={i} className="break-words">
                    {f('numbered', { label: MCQ_OPTION_LABELS[locale][i] ?? n(i + 1), text: o })}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {body.parts && (
            <div className="flex flex-col gap-1">
              <span className={heading}>{t('parts')}</span>
              <ol className="flex flex-col gap-1">
                {body.parts.map((p, i) => (
                  <li key={i} className="flex justify-between gap-3 break-words">
                    <span>
                      {f('numbered', {
                        label: CQ_PART_LABELS[locale][i] ?? n(i + 1),
                        text: p.text,
                      })}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-sm tabular-nums">
                      {t('marks', { marks: n(p.marks) })}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      );
    case 'QUESTION_PAPER':
      return (
        <div className="flex flex-col gap-3">
          <p className="font-medium break-words">{body.title}</p>
          {body.instructions && (
            <div className="flex flex-col gap-1">
              <span className={heading}>{t('instructions')}</span>
              <p className="break-words whitespace-pre-wrap">{body.instructions}</p>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <span className={heading}>{t('questions')}</span>
            {body.questions.length === 0 ? (
              <p className="text-muted-foreground">{t('noQuestions')}</p>
            ) : (
              <ol className="flex flex-col gap-1.5" data-testid="bin-preview-questions">
                {body.questions.map((q, i) => (
                  <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3">
                    {/* Another person's item (a teacher's view): neither its line nor its link. */}
                    <span className="min-w-0 break-words">
                      {q.inBinNotYours ? (
                        <span className="text-muted-foreground">{t('notYoursLine')}</span>
                      ) : (
                        q.line
                      )}
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      {q.inBin && <Pill tone="warning">{t('inBin')}</Pill>}
                      {q.inBinNotYours && <Pill tone="warning">{t('inBinNotYours')}</Pill>}
                      <span className="text-muted-foreground text-sm tabular-nums">
                        {t('marks', { marks: n(q.marks) })}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {body.more > 0 && (
              <p className="text-muted-foreground text-sm">
                {t('moreQuestions', { count: n(body.more) })}
              </p>
            )}
          </div>
        </div>
      );
    case 'ROUTINE_VERSION':
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <span className={heading}>{t('bell')}</span>
            {body.periods.length === 0 ? (
              <p className="text-muted-foreground">{t('noBell')}</p>
            ) : (
              <ol className="flex flex-col gap-1">
                {body.periods.map((p, i) => (
                  <li key={i} className="flex justify-between gap-3">
                    <span className="tabular-nums">
                      {f('time', {
                        start: formatWallClock(p.startTime, locale),
                        end: formatWallClock(p.endTime, locale),
                      })}
                    </span>
                    <span className="text-muted-foreground break-words">
                      {p.kind === 'BREAK' ? (p.label ?? t('break')) : (p.label ?? t('class'))}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <p className="text-sm">
            {t('sections', { section: label('section', 'Section'), count: n(body.sections) })}
          </p>
        </div>
      );
    case 'STUDENT':
      return (
        <div className="flex flex-col gap-3" data-testid="bin-preview-student">
          <div className="flex flex-col gap-1">
            <span className={heading}>{t('statusBefore')}</span>
            <p>{ts(body.statusBefore)}</p>
          </div>
          <div className="flex flex-col gap-1">
            <span className={heading}>{label('roll', 'Roll')}</span>
            {body.rolls.length === 0 ? (
              <p className="text-muted-foreground">
                {t('noRolls', { roll: label('roll', 'Roll', { inText: true }) })}
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {body.rolls.map((r, i) => (
                  <li key={i} className="break-words" data-free={r.free}>
                    {t(r.free ? 'rollFree' : 'rollTaken', {
                      section: label('section', 'Section'),
                      name: r.section,
                      year: r.year,
                      roll: label('roll', 'Roll', { inText: true }),
                      number: formatIdentifier(r.roll),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {body.notEnrolledIn && (
            <Alert data-testid="bin-preview-not-enrolled">
              <AlertDescription>
                {t('notEnrolledIn', {
                  year: body.notEnrolledIn,
                  classLevel: label('class_level', 'Class', { inText: true }),
                  academicYear: label('academic_year', 'Academic year', { inText: true }),
                })}
              </AlertDescription>
            </Alert>
          )}
          {body.changed && (
            <Alert variant="destructive">
              <AlertDescription>{t('changed')}</AlertDescription>
            </Alert>
          )}
        </div>
      );
  }
}

/**
 * What a student's restore did not bring back, one line each: the rolls given to someone else
 * meanwhile, and a class in the current year (adding them to one comes in a later PR).
 */
function useRestoredWords() {
  const t = useTranslations('recycleBin');
  const label = useLabel();
  return useCallback(
    (rolls: RecycleBinRestored['rollsLeftOut'], notEnrolledIn: string | null): string[] => [
      ...rolls.map((r) =>
        t('rollLeftOut', {
          roll: label('roll', 'Roll'),
          number: formatIdentifier(r.roll),
          section: label('section', 'Section', { inText: true }),
          name: r.section,
          year: r.year,
        }),
      ),
      ...(notEnrolledIn
        ? [
            t('notEnrolledIn', {
              year: notEnrolledIn,
              classLevel: label('class_level', 'Class', { inText: true }),
              academicYear: label('academic_year', 'Academic year', { inText: true }),
            }),
          ]
        : []),
    ],
    [t, label],
  );
}

type RestoreState = ReturnType<typeof binRestoreState>;

/** Why an item not restored has no Restore button: past its last day, or not this person's to do. */
function NoRestore({ state }: { state: RestoreState }) {
  const t = useTranslations('recycleBin');
  if (state === 'tooLate') {
    return (
      <p className="text-muted-foreground text-sm" data-testid="bin-too-late">
        {t('tooLate')}
      </p>
    );
  }
  if (state === 'adminOnly') {
    return (
      <p className="text-muted-foreground text-sm" data-testid="bin-admin-only">
        {t('adminOnly')}
      </p>
    );
  }
  return null;
}

/** A person as the bin names them: the Bangla name in Bangla when there is one. */
function personName(p: { name: string; nameBn: string | null }, locale: Locale): string {
  return (locale === 'bn' && p.nameBn) || p.name;
}

/**
 * Parts in one line, joined as the language joins them (recycleBin.format: `detail` " · ", `list`
 * ", "); empty parts are left out.
 */
function useJoined() {
  const f = useTranslations('recycleBin.format');
  return useCallback(
    (how: 'detail' | 'list', parts: (string | null | undefined)[]): string =>
      parts
        .filter((x): x is string => Boolean(x))
        .reduce((before, after) => (before ? f(how, { before, after }) : after), ''),
    [f],
  );
}

/** A restore's or a read's refusal in words (P2-7a.3), with what the answer names. */
function useBinError() {
  const t = useTranslations('recycleBin.errors');
  const f = useTranslations('recycleBin.format');
  const joined = useJoined();
  const locale = useLocale() as Locale;
  const label = useLabel();
  const fallback = useErrorMessage();
  return useCallback(
    (e: unknown): string => {
      if (!(e instanceof ApiError)) return fallback(e);
      const body = (e.body ?? {}) as Record<string, unknown>;
      const count = typeof body['missing'] === 'number' ? formatCount(body['missing'], locale) : '';
      const date =
        typeof body['validFrom'] === 'string' ? formatDate(body['validFrom'], locale, 'long') : '';
      const inText = (key: string, fallbackWord: string) =>
        label(key, fallbackWord, { inText: true });
      switch (e.code) {
        case 'ALREADY_RESTORED':
        case 'RESTORE_SCHEMA_CHANGED':
        case 'MODULE_OFF':
        case 'ARCHIVED':
        case 'RESTORE_ADMIN_ONLY':
        case 'STUDENT_CHANGED':
          return t(e.code);
        case 'NOT_ASSIGNED':
          return t('NOT_ASSIGNED', { subject: inText('subject', 'subject') });
        case 'STUDENT_LIMIT':
          return t('STUDENT_LIMIT', { student: inText('student', 'student') });
        case 'RESTORE_TOO_LATE':
          // The bin's own 30 days (`lastDay`), or a routine whose start day has come.
          return typeof body['lastDay'] === 'string'
            ? t('RESTORE_TOO_LATE_bin', { date: formatDate(body['lastDay'], locale, 'long') })
            : t('RESTORE_TOO_LATE', { date });
        case 'OUTSIDE_YEAR': {
          const day = (key: string) =>
            typeof body[key] === 'string' ? formatDate(body[key], locale, 'long') : '';
          return t('OUTSIDE_YEAR', {
            date,
            academicYear: inText('academic_year', 'academic year'),
            start: day('startDate'),
            end: day('endDate'),
          });
        }
        case 'RESTORE_TAKEN':
          return body['taken'] === 'validFrom'
            ? t('RESTORE_TAKEN_validFrom', { date })
            : body['taken'] === 'roll' && typeof body['roll'] === 'number'
              ? t('RESTORE_TAKEN_roll', {
                  roll: label('roll', 'Roll'),
                  number: formatIdentifier(body['roll']),
                })
              : t('RESTORE_TAKEN');
        case 'RESTORE_PARENT_GONE': {
          const parent = body['parent'];
          const inBin = Array.isArray(body['inBin'])
            ? (body['inBin'] as { label?: unknown }[]).flatMap((b) =>
                typeof b.label === 'string' ? [f('quoted', { text: b.label })] : [],
              )
            : [];
          // Another person's items are only counted to a teacher (never named or linked): an
          // owner or admin restores them (review round 3 of #168).
          const notYours = typeof body['inBinNotYours'] === 'number' ? body['inBinNotYours'] : 0;
          switch (parent) {
            case 'question': {
              const said = [
                inBin.length > 0
                  ? t('gone.questionInBin', { labels: joined('list', inBin) })
                  : null,
                notYours > 0
                  ? t('gone.questionNotYours', { count: formatCount(notYours, locale) })
                  : null,
              ].filter((x): x is string => x !== null);
              return said.length > 0
                ? said.reduce((before, after) => f('sentences', { before, after }))
                : t('gone.question', { count });
            }
            case 'chapter':
              return typeof body['name'] === 'string'
                ? t('gone.chapter', { name: body['name'] })
                : t('gone.chapterNoName');
            case 'subject':
            case 'examSubject':
            case 'part':
              return t(`gone.${parent}`, { subject: inText('subject', 'subject') });
            case 'academicYear':
              return t('gone.academicYear', {
                academicYear: inText('academic_year', 'academic year'),
              });
            case 'shift':
              return t('gone.shift', { shift: label('shift', 'Shift'), count });
            case 'section':
              return t('gone.section', { section: label('section', 'Section'), count });
            case 'room':
              return t('gone.room', { count });
            case 'picture':
              return t('gone.picture');
            case 'student':
              return t('gone.student', { student: label('student', 'Student') });
            default:
              return t('gone.other');
          }
        }
      }
      if (e.status === 404) return t('notFound');
      return fallback(e);
    },
    [t, f, joined, locale, label, fallback],
  );
}
