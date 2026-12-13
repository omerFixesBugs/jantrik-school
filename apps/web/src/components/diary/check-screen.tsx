'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DIARY_CHECK_NOTE_MAX,
  DIARY_CHECK_STATUSES,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTime,
  type DiaryCheckSaveResponse,
  type DiaryCheckSheetView,
} from '@jantrik/shared';
import {
  CheckCheckIcon,
  ChevronLeftIcon,
  CloudOffIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  SendIcon,
  SmartphoneIcon,
} from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  checkDifferences,
  checkInput,
  countMarks,
  differsFrom,
  marksOf,
  nextCheckStatus,
  onRoster,
  readCheckDraft,
  removeCheckDraft,
  startCheck,
  writeCheckDraft,
  type CheckDraftKey,
  type CheckMark,
  type CheckMarks,
} from '@/lib/diary/check-draft';
import { useErrorMessage } from '@/lib/hooks';
import { displayName, displayUserName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { randomId } from '@/lib/uuid';
import { CHECK_STYLE, MarkChip } from './check-marks';
import { EntryText, useDueText, useSubjectText } from './text';

/**
 * Checking a homework (diary item 11, DI-2, docs/diary.md → Checking homework): the attendance
 * register's twin, phone first. A tap cycles a student's mark, a note per student, "all done",
 * the marks kept on the phone until the server has them, the register's conflict prompt.
 */
export function CheckScreen() {
  const { id } = useParams<{ id: string }>();
  const { client, session } = useAuth();
  const describe = useErrorMessage();
  const t = useTranslations('diary.check');
  const tenantId = session?.tenant?.id;
  const query = useQuery({
    queryKey: ['diary', tenantId, 'check', id],
    queryFn: () => client.api<DiaryCheckSheetView>(`/diary/entries/${id}/checks`),
    // The screen starts from the load it waits for, never a snapshot (as the day screen).
    refetchOnMount: 'always',
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  if (query.isPending) return <CheckSkeleton />;
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          {describe(query.error)}
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t('retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <CheckSheet
      key={id}
      initial={query.data}
      draftKey={{ userId: session?.user.id ?? '', tenantId: tenantId ?? '', entryId: id }}
    />
  );
}

/** Refusals that make the sheet read-only for this person, with what to tell them. */
const REFUSED = {
  CHECK_CLOSED: 'refusedClosed',
  NOT_ASSIGNED: 'refusedNotAssigned',
  ENTRY_WITHDRAWN: 'refusedWithdrawn',
} as const;

type SendState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'offline' }
  | { kind: 'conflict'; server: DiaryCheckSheetView };

function CheckSheet({
  initial,
  draftKey,
}: {
  initial: DiaryCheckSheetView;
  draftKey: CheckDraftKey;
}) {
  const t = useTranslations('diary.check');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const subjectText = useSubjectText();
  const dueText = useDueText();
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const [start] = useState(() => startCheck(initial, readCheckDraft(draftKey)));
  const [sheet, setSheet] = useState(initial);
  const [marks, setMarks] = useState<CheckMarks>(start.marks);
  const [baseVersion, setBaseVersion] = useState(start.baseVersion);
  // New for every change: a retry of the same marks is answered, never applied twice.
  const [submissionId, setSubmissionId] = useState(randomId);
  const [send, setSend] = useState<SendState>({ kind: 'idle' });
  const [notice, setNotice] = useState<'restored' | 'roster' | null>(
    start.restored ? 'restored' : null,
  );
  const [noteFor, setNoteFor] = useState<string | null>(null);

  const entry = sheet.entry;
  const editable = sheet.canCheck && send.kind !== 'sending';
  // Marks the server does not have yet; a sheet never saved is savable as it is ("all done").
  const unsent = differsFrom(sheet, marks) || baseVersion !== (sheet.saved?.version ?? null);
  const canSave = unsent || sheet.saved === null;
  const counts = countMarks(sheet, marks);

  // Leaving with marks the server does not have: they stay on the phone, but say so.
  useEffect(() => {
    if (!unsent || !sheet.canCheck) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsent, sheet.canCheck]);

  const change = (next: CheckMarks, base = baseVersion) => {
    setMarks(next);
    setSubmissionId(randomId());
    writeCheckDraft(draftKey, base, next);
  };
  const mark = (studentId: string, patch: Partial<CheckMark>) =>
    change({ ...marks, [studentId]: { ...marks[studentId]!, ...patch } });

  const adopt = (server: DiaryCheckSheetView) => {
    setSheet(server);
    setMarks(marksOf(server));
    setBaseVersion(server.saved?.version ?? null);
    setSubmissionId(randomId());
    removeCheckDraft(draftKey);
  };

  const submit = async (on = sheet, current = marks, base = baseVersion, sid = submissionId) => {
    setSend({ kind: 'sending' });
    try {
      const res = await client.api<DiaryCheckSaveResponse>(`/diary/entries/${entry.id}/checks`, {
        method: 'PUT',
        json: checkInput(on, current, base, sid),
      });
      adopt(res.sheet);
      setNotice(null);
      setSend({ kind: 'idle' });
      toast.success(t('saved'));
      // The day's counts and the guardians' pages show what was saved.
      void queryClient.invalidateQueries({ queryKey: ['diary', draftKey.tenantId] });
    } catch (error) {
      if (error instanceof NetworkError) return setSend({ kind: 'offline' });
      const server =
        error instanceof ApiError && error.status === 409
          ? (error.body as { sheet?: DiaryCheckSheetView } | undefined)?.sheet
          : undefined;
      if (server && error instanceof ApiError && error.code === 'VERSION_CONFLICT') {
        // Saved elsewhere with the same marks (often our own earlier try): nothing to choose.
        if (checkDifferences(current, server).length === 0) {
          adopt(server);
          return setSend({ kind: 'idle' });
        }
        return setSend({ kind: 'conflict', server });
      }
      if (server && error instanceof ApiError && error.code === 'ROSTER_CHANGED') {
        setSheet(server);
        change(onRoster(server, current), server.saved?.version ?? null);
        setBaseVersion(server.saved?.version ?? null);
        setNotice('roster');
        return setSend({ kind: 'idle' });
      }
      setSend({ kind: 'idle' });
      const code = error instanceof ApiError ? error.code : undefined;
      if (code && code in REFUSED) {
        // The sheet is no longer this person's to save: show it read-only, marks kept on the phone.
        toast.error(t(REFUSED[code as keyof typeof REFUSED]));
        void client
          .api<DiaryCheckSheetView>(`/diary/entries/${entry.id}/checks`)
          .then(setSheet)
          .catch(() => undefined);
        return;
      }
      toast.error(code === 'BUSY' ? t('busy') : describe(error));
    }
  };

  const keepMine = (server: DiaryCheckSheetView) => {
    const base = server.saved?.version ?? null;
    const next = onRoster(server, marks);
    const sid = randomId();
    setSheet(server);
    setMarks(next);
    setBaseVersion(base);
    setSubmissionId(sid);
    writeCheckDraft(draftKey, base, next);
    void submit(server, next, base, sid);
  };

  const subject = subjectText(entry.subject);
  const checkedAt = sheet.saved ? formatTime(sheet.saved.checkedAt, locale).replace(' ', ' ') : '';
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-2" data-testid="diary-check">
      <div className="flex flex-col gap-2">
        <ButtonLink
          href={`/diary?${new URLSearchParams({ section: entry.sectionId, date: entry.date })}`}
          variant="ghost"
          size="sm"
          className="-ms-2 min-h-11 w-fit"
        >
          <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
          {t('back')}
        </ButtonLink>
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground text-sm">
          {subject} · {formatDate(entry.date, locale, 'full')}
          {entry.dueOn && <> · {dueText(entry.dueOn)}</>}
        </p>
        <EntryText body={entry.body} className="bg-muted/40 line-clamp-4 rounded-lg px-3 py-2" />
        <p
          className={cn(
            'inline-flex w-fit items-center gap-1.5 rounded-2xl px-3 py-1 text-sm font-medium',
            unsent ? 'bg-warning-soft text-warning' : 'bg-muted text-muted-foreground',
          )}
          data-testid="diary-check-state"
          data-unsent={unsent || undefined}
          aria-live="polite"
        >
          {unsent ? <SmartphoneIcon aria-hidden className="size-4" /> : null}
          {unsent
            ? t('onPhone')
            : sheet.saved
              ? t('savedBy', {
                  name: displayUserName(sheet.saved.checkedBy, locale),
                  time: checkedAt,
                })
              : t('notSaved')}
        </p>
      </div>

      {notice && (
        <p className="bg-warning-soft rounded-xl px-4 py-3 text-sm" role="status">
          {notice === 'restored' ? t('restored') : t('rosterChanged')}
        </p>
      )}
      {!sheet.canCheck && (
        <p className="bg-muted rounded-xl px-4 py-3 text-sm" role="status">
          {t('readOnly')}
        </p>
      )}
      {send.kind === 'offline' && (
        <Alert>
          <CloudOffIcon aria-hidden />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {t('offline')}
            <Button size="sm" variant="outline" onClick={() => void submit()}>
              {t('retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {sheet.rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('empty')}</p>
      ) : (
        <ul
          className="bg-card divide-y overflow-hidden rounded-xl border shadow-xs"
          data-testid="diary-check-list"
        >
          {sheet.rows.map(({ student }) => {
            const m = marks[student.id] ?? { status: 'DONE' as const, note: '' };
            const style = CHECK_STYLE[m.status];
            const name = displayName(student.nameBn, student.nameEn, locale);
            const roll = student.roll != null ? formatIdentifier(student.roll) : t('noRoll');
            const noteOpen = noteFor === student.id;
            const noteId = `check-note-${student.id}`;
            return (
              <li key={student.id} className={cn('flex flex-col', style.row)}>
                <div className="flex items-center">
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() => mark(student.id, { status: nextCheckStatus(m.status) })}
                    aria-label={t('rowLabel', { roll, name, status: t(`status.${m.status}`) })}
                    data-status={m.status}
                    data-testid="diary-check-row"
                    className={cn(
                      'flex min-h-16 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-start transition-colors sm:px-4',
                      'focus-visible:ring-ring outline-none focus-visible:ring-3 focus-visible:ring-inset',
                      'active:brightness-95 disabled:cursor-default',
                    )}
                  >
                    <span className="font-numeric bg-canvas text-foreground flex size-11 shrink-0 items-center justify-center rounded-full border text-base font-semibold">
                      {student.roll != null ? formatIdentifier(student.roll) : '–'}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="line-clamp-2 text-base leading-snug font-medium break-words">
                        {name}
                      </span>
                      {m.note.trim() && !noteOpen && (
                        <span dir="auto" className="text-muted-foreground line-clamp-1 text-sm">
                          {m.note}
                        </span>
                      )}
                    </span>
                    <span
                      className={cn(
                        'inline-flex h-9 min-w-24 shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 text-sm font-semibold whitespace-nowrap',
                        style.pill,
                      )}
                    >
                      <style.icon aria-hidden className="size-4" />
                      {t(`status.${m.status}`)}
                    </span>
                  </button>
                  {(editable || m.note.trim()) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="me-1 size-11 shrink-0"
                      aria-label={t('addNote', { name })}
                      aria-expanded={noteOpen}
                      aria-controls={noteId}
                      onClick={() => setNoteFor(noteOpen ? null : student.id)}
                    >
                      <MessageSquareTextIcon aria-hidden />
                    </Button>
                  )}
                </div>
                {noteOpen && (
                  <div id={noteId} className="px-3 pb-3 sm:px-4">
                    <Input
                      dir="auto"
                      value={m.note}
                      maxLength={DIARY_CHECK_NOTE_MAX}
                      readOnly={!editable}
                      aria-label={t('addNote', { name })}
                      placeholder={t('notePlaceholder')}
                      onChange={(e) => mark(student.id, { note: e.target.value })}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {sheet.canCheck && sheet.rows.length > 0 && (
        <div className="bg-card/95 sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:shadow-md">
          <ul
            className="grid grid-cols-4 gap-2"
            aria-label={t('counts')}
            data-testid="diary-check-counts"
          >
            {DIARY_CHECK_STATUSES.map((s) => (
              <li
                key={s}
                className={cn('flex flex-col items-center rounded-lg py-1.5', CHECK_STYLE[s].pill)}
              >
                <span className="font-numeric text-lg leading-tight font-semibold">
                  {formatCount(counts[s], locale)}
                </span>
                <span className="text-xs">{t(`status.${s}`)}</span>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="lg"
              className="min-w-0 flex-[1_1_9rem]"
              disabled={!editable}
              onClick={() =>
                change(
                  Object.fromEntries(
                    sheet.rows.map((r) => [
                      r.student.id,
                      { ...(marks[r.student.id] ?? { note: '' }), status: 'DONE' as const },
                    ]),
                  ),
                )
              }
            >
              <CheckCheckIcon aria-hidden />
              {t('allDone')}
            </Button>
            <Button
              size="lg"
              className="min-w-0 flex-[2_1_11rem]"
              disabled={!editable || !canSave}
              onClick={() => void submit()}
              data-testid="diary-check-save"
            >
              {send.kind === 'sending' ? (
                <LoaderCircleIcon aria-hidden className="animate-spin" />
              ) : (
                <SendIcon aria-hidden />
              )}
              {sheet.saved ? t('saveChanges') : t('save')}
            </Button>
          </div>
        </div>
      )}

      {send.kind === 'conflict' && (
        <CheckConflict
          marks={marks}
          server={send.server}
          onMine={() => keepMine(send.server)}
          onTheirs={() => {
            adopt(send.server);
            setSend({ kind: 'idle' });
          }}
        />
      )}
    </div>
  );
}

/** Who saved it meanwhile and when, only the students marked differently, two choices. */
function CheckConflict({
  marks,
  server,
  onMine,
  onTheirs,
}: {
  marks: CheckMarks;
  server: DiaryCheckSheetView;
  onMine: () => void;
  onTheirs: () => void;
}) {
  const t = useTranslations('diary.check');
  const locale = useLocale() as Locale;
  const diff = checkDifferences(marks, server);
  return (
    <Dialog open disablePointerDismissal onOpenChange={() => undefined}>
      <DialogContent showCloseButton={false} data-testid="diary-check-conflict">
        <DialogHeader>
          <DialogTitle>
            {t('conflictTitle', {
              name: displayUserName(server.saved?.checkedBy, locale),
              time: server.saved ? formatTime(server.saved.checkedAt, locale) : '',
            })}
          </DialogTitle>
          <DialogDescription>{t('conflictBody')}</DialogDescription>
        </DialogHeader>
        <ul className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-lg border">
          {diff.map(({ student, mine, theirs }) => (
            <li key={student.id} className="flex flex-col gap-1 px-3 py-2">
              <span className="font-medium">
                {student.roll != null && (
                  <span className="font-numeric text-muted-foreground me-2">
                    {formatIdentifier(student.roll)}
                  </span>
                )}
                {displayName(student.nameBn, student.nameEn, locale)}
              </span>
              <span className="flex flex-wrap gap-2 text-sm">
                <MarkChip who={t('conflictYours')} status={mine.status} />
                <MarkChip who={t('conflictOthers')} status={theirs.status} />
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="outline" size="lg" onClick={onTheirs}>
            {t('conflictTheirs')}
          </Button>
          <Button size="lg" onClick={onMine}>
            {t('conflictMine')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CheckSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-36" />
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-16 w-full rounded-xl" />
      ))}
    </div>
  );
}
