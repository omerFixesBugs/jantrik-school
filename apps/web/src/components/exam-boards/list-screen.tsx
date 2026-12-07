'use client';

import {
  BOARD_NAME_MAX,
  candidateGaps,
  candidateName,
  formatBoardSerial,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTaka,
  moveCandidate,
  type BoardCandidateView,
  type BoardListResponse,
  type BoardPrintChoice,
  type BoardPrintKind,
  type BoardRegisterStudentsResponse,
  type CandidateFormField,
  type SetupClassLevel,
} from '@jantrik/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  ListOrderedIcon,
  LockIcon,
  LockOpenIcon,
  PencilIcon,
  PencilLineIcon,
  PrinterIcon,
  Trash2Icon,
  UserPlusIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ExamDialog, ExamsTabs, LoadError } from '@/components/exams/kit';
import { MoneyField } from '@/components/fees/money-field';
import { localDigits } from '@/components/fees/setup/kit';
import { SelectField, TextField, useFieldErrors } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useBoardMutation, useBoardQuery } from '@/lib/exam-boards/api';
import { boardPrintHref, orderByClassAndRoll, parseSerial } from '@/lib/exam-boards/print';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';
import { Arabic, BackLink, useExamYearText } from './kit';

// A marhala's list in an exam year (build program item 7, BR-5 to BR-12): the markaz and the
// board's fees (information only), the candidates with their gap-free serials, registering from
// a class, the form's fields, finalizing and printing.

export function BoardListScreen({ yearId, marhalaId }: { yearId: string; marhalaId: string }) {
  const t = useTranslations('exams.boards');
  const locale = useLocale() as Locale;
  const yearText = useExamYearText();
  const path = `/exam-boards/years/${yearId}/marhalas/${marhalaId}`;
  const q = useBoardQuery<BoardListResponse>(path);
  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.isError) return <LoadError error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;
  const final = data.list.finalizedAt !== null;
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <ExamsTabs />
      <div className="flex flex-col gap-2">
        <BackLink href={`/exams/boards/years/${yearId}`}>{yearText(data.year)}</BackLink>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold break-words" data-testid="list-title">
            {displayName(data.marhala.nameBn, data.marhala.nameEn, locale)}
          </h2>
          <Arabic value={data.marhala.nameAr} className="text-muted-foreground text-lg" />
          {final ? (
            <Pill tone="success">
              <CheckCircle2Icon aria-hidden className="size-3.5" />
              {t('state.final')}
            </Pill>
          ) : (
            <Pill tone="warning">
              <PencilLineIcon aria-hidden className="size-3.5" />
              {t('state.draft')}
            </Pill>
          )}
        </div>
        <p className="text-muted-foreground text-sm break-words">
          {displayName(data.board.nameBn, data.board.nameEn, locale)} · {yearText(data.year)}
        </p>
      </div>
      <SettingsCard
        key={[
          data.list.id,
          data.list.markazNameBn,
          data.list.markazNameAr,
          data.list.markazCode,
          data.list.registrationFeePaisa,
          data.list.examFeePaisa,
        ].join('|')}
        path={path}
        data={data}
      />
      <CandidatesCard path={path} data={data} yearId={yearId} marhalaId={marhalaId} />
    </div>
  );
}

/** The markaz and the fees (BR-5): information only, never a student's due. */
function SettingsCard({ path, data }: { path: string; data: BoardListResponse }) {
  const t = useTranslations('exams.boards');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const fieldErrors = useFieldErrors();
  const [markazNameBn, setMarkazNameBn] = useState(data.list.markazNameBn ?? '');
  const [markazNameAr, setMarkazNameAr] = useState(data.list.markazNameAr ?? '');
  const [markazCode, setMarkazCode] = useState(data.list.markazCode ?? '');
  const [registrationFee, setRegistrationFee] = useState<number | null>(
    data.list.registrationFeePaisa,
  );
  const [examFee, setExamFee] = useState<number | null>(data.list.examFeePaisa);
  const save = useBoardMutation(
    () =>
      client.api(path, {
        method: 'PUT',
        json: {
          markazNameBn: markazNameBn.trim() || null,
          markazNameAr,
          markazCode: markazCode.trim() || null,
          registrationFeePaisa: registrationFee ?? 0,
          examFeePaisa: examFee ?? 0,
        },
      }),
    { success: tSetup('saved') },
  );
  const errors = fieldErrors(save.error);
  const count = data.candidates.length;
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-4 border p-(--panel-p)"
      aria-labelledby="list-settings-title"
      data-testid="list-settings"
    >
      <div className="flex flex-col gap-1">
        <h3 id="list-settings-title" className="text-base font-semibold">
          {t('markaz.title')}
        </h3>
        <p className="text-muted-foreground text-sm">{t('feesInfoOnly')}</p>
      </div>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        <div className="grid gap-3 md:grid-cols-2">
          <TextField
            id="markaz-name-bn"
            label={t('markaz.nameBn')}
            value={markazNameBn}
            onChange={setMarkazNameBn}
            maxLength={BOARD_NAME_MAX}
            lang="bn"
            error={errors['markazNameBn']}
            data-testid="markaz-name"
          />
          <TextField
            id="markaz-name-ar"
            label={t('markaz.nameAr')}
            value={markazNameAr}
            onChange={setMarkazNameAr}
            maxLength={BOARD_NAME_MAX}
            lang="ar"
            dir="rtl"
            error={errors['markazNameAr']}
          />
          <TextField
            id="markaz-code"
            label={t('markaz.code')}
            hint={t('board.ilhaqHint')}
            value={markazCode}
            onChange={setMarkazCode}
            maxLength={30}
            autoComplete="off"
            error={errors['markazCode']}
          />
          <div className="grid grid-cols-2 gap-3">
            <MoneyField
              id="fee-registration"
              label={t('fees.registration')}
              valuePaisa={registrationFee}
              onChange={setRegistrationFee}
              error={errors['registrationFeePaisa']}
              testId="fee-registration"
            />
            <MoneyField
              id="fee-exam"
              label={t('fees.exam')}
              valuePaisa={examFee}
              onChange={setExamFee}
              error={errors['examFeePaisa']}
              testId="fee-exam"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm" data-testid="list-total">
            {t('listTotal', {
              fee: formatTaka(data.totals.perCandidatePaisa, locale),
              count,
              n: formatCount(count, locale),
              total: formatTaka(data.totals.totalPaisa, locale),
            })}
          </p>
          <Button
            type="submit"
            disabled={save.isPending || registrationFee === null || examFee === null}
            data-testid="list-settings-save"
          >
            {tSetup('save')}
          </Button>
        </div>
      </form>
    </section>
  );
}

const FIELD_KEYS: Record<CandidateFormField, string> = {
  nameBn: 'nameBn',
  nameEn: 'nameEn',
  nameAr: 'nameAr',
  fatherNameBn: 'fatherNameBn',
  fatherNameEn: 'fatherNameEn',
  fatherNameAr: 'fatherNameAr',
  motherNameBn: 'motherNameBn',
  motherNameEn: 'motherNameEn',
  motherNameAr: 'motherNameAr',
  dateOfBirth: 'dateOfBirth',
};

type Confirm = 'finalize' | 'reopen' | { remove: BoardCandidateView };

function CandidatesCard({
  path,
  data,
  yearId,
  marhalaId,
}: {
  path: string;
  data: BoardListResponse;
  yearId: string;
  marhalaId: string;
}) {
  const t = useTranslations('exams.boards');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const final = data.list.finalizedAt !== null;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [registering, setRegistering] = useState(false);
  const [editing, setEditing] = useState<BoardCandidateView | null>(null);
  const [printing, setPrinting] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const candidates = data.candidates;
  const ids = candidates.map((c) => c.id);
  // Ticks of candidates no longer on the list are dropped.
  const ticked = new Set([...selected].filter((id) => ids.includes(id)));
  // The order this page shows goes with the new one: a list changed since is refused (BR-23).
  const order = useBoardMutation((candidateIds: string[]) =>
    client.api(`${path}/order`, { method: 'PUT', json: { candidateIds, expectedIds: ids } }),
  );
  const state = useBoardMutation(
    (action: 'finalize' | 'reopen') => client.api(`${path}/${action}`, { method: 'POST' }),
    { onSuccess: () => setConfirm(null) },
  );
  const remove = useBoardMutation(
    (id: string) => client.api(`/exam-boards/candidates/${id}`, { method: 'DELETE' }),
    { success: t('candidate.removed'), onSuccess: () => setConfirm(null) },
  );
  const busy = order.isPending || state.isPending || remove.isPending;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-4 border p-(--panel-p)"
      aria-labelledby="candidates-title"
      data-testid="candidates"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="candidates-title" className="text-base font-semibold">
            {t('candidate.title', { n: formatCount(candidates.length, locale) })}
          </h3>
          <p className="text-muted-foreground text-sm">
            {final ? t('state.finalHint') : t('state.draftHint')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!final && (
            <Button onClick={() => setRegistering(true)} data-testid="register-open">
              <UserPlusIcon aria-hidden />
              {t('register.open')}
            </Button>
          )}
          {!final && candidates.length > 1 && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => order.mutate(orderByClassAndRoll(candidates))}
              data-testid="order-by-roll"
            >
              <ListOrderedIcon aria-hidden />
              {t('candidate.byRoll')}
            </Button>
          )}
          {candidates.length > 0 && (
            <Button
              variant="outline"
              onClick={() => setConfirm(final ? 'reopen' : 'finalize')}
              data-testid={final ? 'list-reopen' : 'list-finalize'}
            >
              {final ? <LockOpenIcon aria-hidden /> : <LockIcon aria-hidden />}
              {final ? t('state.reopen') : t('state.finalize')}
            </Button>
          )}
          {candidates.length > 0 && (
            <Button variant="outline" onClick={() => setPrinting(true)} data-testid="print-open">
              <PrinterIcon aria-hidden />
              {t('print.open')}
            </Button>
          )}
        </div>
      </div>

      {candidates.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="candidates-empty">
          {t('candidate.empty')}
        </p>
      ) : (
        <>
          <label className="flex min-h-11 w-fit items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-5"
              checked={ticked.size === candidates.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(ids) : new Set())}
              data-testid="candidates-tick-all"
            />
            {t('candidate.tickAll', { n: formatCount(ticked.size, locale) })}
          </label>
          <ol className="flex flex-col divide-y rounded-lg border">
            {candidates.map((c, i) => (
              <CandidateRow
                key={c.id}
                candidate={c}
                ticked={ticked.has(c.id)}
                onTick={(on) => toggle(c.id, on)}
                onEdit={() => setEditing(c)}
                draft={!final}
                busy={busy}
                first={i === 0}
                last={i === candidates.length - 1}
                onMove={(delta) => order.mutate(moveCandidate(ids, c.id, delta))}
                onRemove={() => setConfirm({ remove: c })}
              />
            ))}
          </ol>
        </>
      )}

      {registering && (
        <RegisterDialog path={path} data={data} onClose={() => setRegistering(false)} />
      )}
      {editing && (
        <CandidateDialog key={editing.id} candidate={editing} onClose={() => setEditing(null)} />
      )}
      {printing && (
        <PrintDialog
          data={data}
          ticked={candidates.filter((c) => ticked.has(c.id)).map((c) => c.serialNo)}
          yearId={yearId}
          marhalaId={marhalaId}
          onClose={() => setPrinting(false)}
        />
      )}
      {confirm === 'finalize' && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t('state.finalizeTitle')}
          body={t('state.finalizeBody')}
          confirmLabel={t('state.finalize')}
          destructive={false}
          pending={state.isPending}
          onConfirm={() => state.mutate('finalize')}
        />
      )}
      {confirm === 'reopen' && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t('state.reopenTitle')}
          body={t('state.reopenBody')}
          confirmLabel={t('state.reopen')}
          pending={state.isPending}
          onConfirm={() => state.mutate('reopen')}
        />
      )}
      {typeof confirm === 'object' && confirm !== null && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setConfirm(null)}
          title={t('candidate.removeTitle', {
            name: candidateName(confirm.remove, locale),
            serial: formatBoardSerial(confirm.remove.serialNo, locale),
          })}
          body={t('candidate.removeBody')}
          confirmLabel={t('candidate.remove')}
          pending={remove.isPending}
          onConfirm={() => remove.mutate(confirm.remove.id)}
        />
      )}
    </section>
  );
}

function CandidateRow({
  candidate: c,
  ticked,
  onTick,
  onEdit,
  draft,
  busy,
  first,
  last,
  onMove,
  onRemove,
}: {
  candidate: BoardCandidateView;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onEdit: () => void;
  draft: boolean;
  busy: boolean;
  first: boolean;
  last: boolean;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('exams.boards');
  const locale = useLocale() as Locale;
  const name = candidateName(c, locale);
  const father = candidateName({ nameBn: c.fatherNameBn, nameEn: c.fatherNameEn }, locale);
  const gaps = candidateGaps(c);
  const where = c.placement
    ? [
        displayName(c.placement.classNameBn, c.placement.classNameEn, locale),
        c.placement.sectionName,
        c.placement.rollNo
          ? t('candidate.roll', { roll: formatIdentifier(c.placement.rollNo) })
          : null,
      ]
        .filter(Boolean)
        .join(', ')
    : t('candidate.notEnrolled');
  return (
    <li className="flex items-start gap-3 px-3 py-2.5" data-testid="candidate-row">
      {/* The label makes the tick a 44 px target on a phone. */}
      <label className="-my-1.5 -ms-3 flex size-11 shrink-0 items-center justify-center">
        <input
          type="checkbox"
          className="accent-primary size-5"
          checked={ticked}
          onChange={(e) => onTick(e.target.checked)}
          aria-label={t('candidate.tick', { name })}
          data-testid="candidate-tick"
        />
      </label>
      <span
        className="bg-muted mt-0.5 inline-flex h-7 min-w-9 shrink-0 items-center justify-center rounded-md px-1.5 text-sm font-semibold tabular-nums"
        data-testid="candidate-serial"
      >
        {formatBoardSerial(c.serialNo, locale)}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-x-2">
          <span className="font-medium break-words" data-testid="candidate-name">
            {name}
          </span>
          <Arabic value={c.nameAr} className="text-muted-foreground" testId="candidate-name-ar" />
        </span>
        <span className="text-muted-foreground text-sm break-words">
          {[
            father ? t('candidate.father', { name: father }) : null,
            c.dateOfBirth ? t('candidate.born', { date: formatDate(c.dateOfBirth, locale) }) : null,
            where,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            <span className="text-muted-foreground">{t('candidate.registrationNo')}: </span>
            <span className="font-medium" data-testid="candidate-reg-no">
              {c.registrationNo ?? t('none')}
            </span>
          </span>
          {gaps.length > 0 && (
            <Pill tone="warning" className="whitespace-normal">
              {t('candidate.missing', {
                fields: gaps.map((f) => t(`field.${FIELD_KEYS[f]}`)).join(', '),
              })}
            </Pill>
          )}
        </span>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1">
        {draft && (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy || first}
              onClick={() => onMove(-1)}
              aria-label={t('candidate.up', { name })}
            >
              <ArrowUpIcon aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy || last}
              onClick={() => onMove(1)}
              aria-label={t('candidate.down', { name })}
            >
              <ArrowDownIcon aria-hidden />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onEdit}
          aria-label={t('candidate.edit', { name })}
          data-testid="candidate-edit"
        >
          <PencilIcon aria-hidden />
        </Button>
        {draft && (
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            onClick={onRemove}
            aria-label={t('candidate.removeLabel', { name })}
          >
            <Trash2Icon aria-hidden />
          </Button>
        )}
      </div>
    </li>
  );
}

/** Registering a class's students (BR-15): those registered this year show where. */
function RegisterDialog({
  path,
  data,
  onClose,
}: {
  path: string;
  data: BoardListResponse;
  onClose: () => void;
}) {
  const t = useTranslations('exams.boards.register');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const classes = useBoardQuery<SetupClassLevel[]>('/setup/class-levels');
  const active = (classes.data ?? []).filter((c) => c.isActive);
  const [chosen, setChosen] = useState('');
  const classLevelId =
    chosen ||
    (active.some((c) => c.id === data.marhala.classLevelId) ? data.marhala.classLevelId : null) ||
    active[0]?.id ||
    '';
  const [sectionId, setSectionId] = useState('');
  const students = useBoardQuery<BoardRegisterStudentsResponse>(
    classLevelId ? `${path}/students?classLevelId=${classLevelId}` : null,
  );
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const all = students.data?.students ?? [];
  const sections = [
    ...new Map(
      all
        .filter((s) => s.placement.sectionId)
        .map((s) => [s.placement.sectionId!, s.placement.sectionName ?? '']),
    ),
  ];
  const shown = sectionId ? all.filter((s) => s.placement.sectionId === sectionId) : all;
  const free = shown.filter((s) => !s.registered);
  const chosenIds = shown.filter((s) => picked.has(s.id)).map((s) => s.id);
  const register = useBoardMutation(
    () => client.api(`${path}/candidates`, { method: 'POST', json: { studentIds: chosenIds } }),
    {
      success: t('done', { n: formatCount(chosenIds.length, locale) }),
      onSuccess: onClose,
    },
  );
  const pick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  return (
    <ExamDialog
      onClose={onClose}
      title={t('title')}
      description={t('hint')}
      submitLabel={t('submit', { n: formatCount(chosenIds.length, locale) })}
      pending={register.isPending || chosenIds.length === 0}
      onSubmit={() => register.mutate(undefined)}
      testId="register-dialog"
      submitTestId="register-submit"
      wide
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          id="register-class"
          label={t('class')}
          value={classLevelId}
          onChange={(v) => {
            setChosen(v);
            setSectionId('');
            setPicked(new Set());
          }}
          options={active.map((c) => ({
            value: c.id,
            label: displayName(c.nameBn, c.nameEn, locale),
          }))}
        />
        <SelectField
          id="register-section"
          label={t('section')}
          value={sectionId}
          onChange={setSectionId}
          placeholder={t('allSections')}
          options={sections.map(([id, name]) => ({ value: id, label: name }))}
        />
      </div>
      {classes.isError ? (
        <LoadError error={classes.error} onRetry={() => void classes.refetch()} />
      ) : students.isError ? (
        <LoadError error={students.error} onRetry={() => void students.refetch()} />
      ) : !classLevelId || students.isPending ? (
        <Skeleton className="h-40" />
      ) : shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('none')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <label className="flex min-h-11 w-fit items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-5"
              checked={free.length > 0 && free.every((s) => picked.has(s.id))}
              disabled={free.length === 0}
              onChange={(e) =>
                setPicked(e.target.checked ? new Set(free.map((s) => s.id)) : new Set())
              }
              data-testid="register-all"
            />
            {t('pickAll', { n: formatCount(free.length, locale) })}
          </label>
          <ul className="flex max-h-[50dvh] flex-col divide-y overflow-y-auto rounded-lg border">
            {shown.map((s) => (
              <li key={s.id}>
                <label
                  className={cn(
                    'flex min-h-11 items-center gap-3 px-3 py-2',
                    s.registered && 'text-muted-foreground',
                  )}
                  data-testid="register-student"
                >
                  <input
                    type="checkbox"
                    className="accent-primary size-5 shrink-0"
                    checked={picked.has(s.id)}
                    disabled={s.registered !== null}
                    onChange={(e) => pick(s.id, e.target.checked)}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="break-words">{displayName(s.nameBn, s.nameEn, locale)}</span>
                    <span className="text-xs">
                      {[
                        s.placement.sectionName,
                        s.placement.rollNo
                          ? t('roll', { roll: formatIdentifier(s.placement.rollNo) })
                          : null,
                        s.registered
                          ? t('already', {
                              marhala: displayName(
                                s.registered.marhala.nameBn,
                                s.registered.marhala.nameEn,
                                locale,
                              ),
                              serial: formatBoardSerial(s.registered.serialNo, locale),
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ExamDialog>
  );
}

/** The form's fields (BR-8) and the board's registration number (BR-9). */
function CandidateDialog({
  candidate,
  onClose,
}: {
  candidate: BoardCandidateView;
  onClose: () => void;
}) {
  const t = useTranslations('exams.boards');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const fieldErrors = useFieldErrors();
  const [f, setF] = useState({
    nameBn: candidate.nameBn ?? '',
    nameEn: candidate.nameEn ?? '',
    nameAr: candidate.nameAr ?? '',
    fatherNameBn: candidate.fatherNameBn ?? '',
    fatherNameEn: candidate.fatherNameEn ?? '',
    fatherNameAr: candidate.fatherNameAr ?? '',
    motherNameBn: candidate.motherNameBn ?? '',
    motherNameEn: candidate.motherNameEn ?? '',
    motherNameAr: candidate.motherNameAr ?? '',
    dateOfBirth: candidate.dateOfBirth ?? '',
    registrationNo: candidate.registrationNo ?? '',
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = useBoardMutation(
    () =>
      client.api(`/exam-boards/candidates/${candidate.id}`, {
        method: 'PATCH',
        json: Object.fromEntries(
          Object.entries(f).map(([k, v]) => [k, k.endsWith('Ar') ? v : v.trim() || null]),
        ),
      }),
    { success: tSetup('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);
  const person = (who: '' | 'father' | 'mother', title: string) => {
    const key = (lang: 'Bn' | 'En' | 'Ar') =>
      (who ? `${who}Name${lang}` : `name${lang}`) as keyof typeof f;
    return (
      <fieldset className="flex flex-col gap-3 rounded-lg border p-3">
        <legend className="px-1 text-sm font-medium">{title}</legend>
        <TextField
          id={`cand-${key('Bn')}`}
          label={t('field.bangla')}
          value={f[key('Bn')]}
          onChange={set(key('Bn'))}
          maxLength={BOARD_NAME_MAX}
          lang="bn"
          error={errors[key('Bn')]}
        />
        <TextField
          id={`cand-${key('Ar')}`}
          label={t('field.arabic')}
          value={f[key('Ar')]}
          onChange={set(key('Ar'))}
          maxLength={BOARD_NAME_MAX}
          lang="ar"
          dir="rtl"
          error={errors[key('Ar')]}
          data-testid={`cand-${key('Ar')}`}
        />
        <TextField
          id={`cand-${key('En')}`}
          label={t('field.english')}
          value={f[key('En')]}
          onChange={set(key('En'))}
          maxLength={BOARD_NAME_MAX}
          lang="en"
          error={errors[key('En')]}
        />
      </fieldset>
    );
  };
  return (
    <ExamDialog
      onClose={onClose}
      title={t('candidate.editTitle', {
        name: candidateName(candidate, locale),
        serial: formatBoardSerial(candidate.serialNo, locale),
      })}
      description={t('candidate.editHint')}
      submitLabel={tSetup('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="candidate-dialog"
      submitTestId="candidate-save"
      wide
    >
      <div className="grid gap-3 md:grid-cols-3">
        {person('', t('field.candidate'))}
        {person('father', t('field.father'))}
        {person('mother', t('field.mother'))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="cand-dob"
          type="date"
          label={t('field.dateOfBirth')}
          value={f.dateOfBirth}
          onChange={set('dateOfBirth')}
          error={errors['dateOfBirth']}
        />
        <TextField
          id="cand-reg-no"
          label={t('candidate.registrationNo')}
          hint={t('candidate.registrationNoHint')}
          value={f.registrationNo}
          onChange={set('registrationNo')}
          maxLength={30}
          autoComplete="off"
          error={errors['registrationNo']}
          data-testid="cand-reg-no"
        />
      </div>
    </ExamDialog>
  );
}

/** What to print (BR-12): the forms or the list; all, the ticked ones or a serial range. */
function PrintDialog({
  data,
  ticked,
  yearId,
  marhalaId,
  onClose,
}: {
  data: BoardListResponse;
  /** The ticked candidates' serials. */
  ticked: number[];
  yearId: string;
  marhalaId: string;
  onClose: () => void;
}) {
  const t = useTranslations('exams.boards.print');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const count = data.candidates.length;
  // Everyone ticked prints as "all" (BR-20).
  const allTicked = count > 0 && ticked.length === count;
  const [kind, setKind] = useState<BoardPrintKind>('FORMS');
  const [pick, setPick] = useState<BoardPrintChoice['kind']>(
    ticked.length && !allTicked ? 'SELECTED' : 'ALL',
  );
  const [from, setFrom] = useState(localDigits('1', locale));
  const [to, setTo] = useState(localDigits(String(count), locale));
  const fromN = parseSerial(from);
  const toN = parseSerial(to);
  const rangeBad = pick === 'RANGE' && (fromN === null || toN === null);
  const choice: BoardPrintChoice =
    pick === 'SELECTED' && !allTicked
      ? { kind: 'SELECTED', serials: ticked }
      : pick === 'RANGE' && fromN !== null && toN !== null
        ? { kind: 'RANGE', from: fromN, to: toN }
        : { kind: 'ALL' };
  const radio = <T extends string>(
    name: string,
    value: T,
    current: T,
    onPick: (v: T) => void,
    label: string,
    disabled?: boolean,
  ) => (
    <label
      className={cn(
        'flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm',
        current === value && 'border-primary-ink bg-primary-soft',
        disabled && 'opacity-60',
      )}
    >
      <input
        type="radio"
        name={name}
        className="accent-primary size-4"
        checked={current === value}
        disabled={disabled}
        onChange={() => onPick(value)}
        data-testid={`print-${name}-${value.toLowerCase()}`}
      />
      {label}
    </label>
  );
  return (
    <ExamDialog
      onClose={onClose}
      title={t('title')}
      submitLabel={t('submit')}
      pending={rangeBad || (pick === 'SELECTED' && ticked.length === 0)}
      onSubmit={() => router.push(boardPrintHref({ yearId, marhalaId, kind, choice }))}
      testId="print-dialog"
      submitTestId="print-submit"
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('what')}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {radio('kind', 'FORMS', kind, setKind, t('forms'))}
          {radio('kind', 'LIST', kind, setKind, t('list'))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('which')}</legend>
        <div className="flex flex-col gap-2">
          {radio('pick', 'ALL', pick, setPick, t('all', { n: formatCount(count, locale) }))}
          {radio(
            'pick',
            'SELECTED',
            pick,
            setPick,
            t('selected', { n: formatCount(ticked.length, locale) }),
            ticked.length === 0,
          )}
          {radio('pick', 'RANGE', pick, setPick, t('range'))}
        </div>
        {pick === 'RANGE' && (
          <div className="grid grid-cols-2 gap-3">
            <TextField
              id="print-from"
              label={t('from')}
              value={from}
              onChange={setFrom}
              inputMode="numeric"
              error={fromN === null ? t('serialError') : null}
              data-testid="print-from"
            />
            <TextField
              id="print-to"
              label={t('to')}
              value={to}
              onChange={setTo}
              inputMode="numeric"
              error={toN === null ? t('serialError') : null}
              data-testid="print-to"
            />
          </div>
        )}
      </fieldset>
      {data.list.finalizedAt === null && (
        <Alert>
          <AlertDescription>{t('draftWarning')}</AlertDescription>
        </Alert>
      )}
      <p className="text-muted-foreground text-xs" data-testid="print-verify-note">
        {t('verifyNote')}
      </p>
    </ExamDialog>
  );
}
