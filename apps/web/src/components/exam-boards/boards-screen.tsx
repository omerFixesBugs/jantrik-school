'use client';

import {
  BOARD_ADDRESS_MAX,
  BOARD_NAME_MAX,
  BOARD_SHORT_NAME_MAX,
  formatCount,
  toAsciiDigits,
  type BoardExamYearValue,
  type BoardExamYearView,
  type ExamBoardMarhalaView,
  type ExamBoardsResponse,
  type ExamBoardView,
  type SetupClassLevel,
} from '@jantrik/shared';
import {
  CalendarPlusIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  LandmarkIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  PowerOffIcon,
  Trash2Icon,
} from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ExamsTabs, LoadError } from '@/components/exams/kit';
import { localDigits } from '@/components/fees/setup/kit';
import { InactiveBadge, SelectField, TextField, useFieldErrors } from '@/components/form-kit';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { ConfirmDialog, FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useBoardMutation, useBoardQuery } from '@/lib/exam-boards/api';
import { displayName } from '@/lib/names';
import { Arabic, BoardLogo, useExamYearText } from './kit';

// Exams → বোর্ড নিবন্ধন (build program item 7, docs/plans/board-registration.md): the institute's
// boards (Befaq and others) with their names in three scripts, logo and Ilhaq number (BR-2), their
// marhalas (BR-3) and exam years (BR-4). OWNER/ADMIN.

type Editing =
  | { kind: 'board'; board: ExamBoardView | null }
  | { kind: 'marhala'; board: ExamBoardView; marhala: ExamBoardMarhalaView | null }
  | { kind: 'year'; board: ExamBoardView; year: BoardExamYearView | null }
  | { kind: 'delete'; title: string; path: string };

export function BoardsScreen() {
  const t = useTranslations('exams.boards');
  const q = useBoardQuery<ExamBoardsResponse>('/exam-boards');
  const classes = useBoardQuery<SetupClassLevel[]>('/setup/class-levels');
  const [editing, setEditing] = useState<Editing | null>(null);
  const close = () => setEditing(null);
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <ExamsTabs />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground max-w-2xl text-sm">{t('intro')}</p>
        </div>
        <Button onClick={() => setEditing({ kind: 'board', board: null })} data-testid="board-add">
          <PlusIcon aria-hidden />
          {t('board.add')}
        </Button>
      </div>
      {q.isPending ? (
        <Skeleton className="h-56" />
      ) : q.isError ? (
        <LoadError error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.boards.length === 0 ? (
        <div
          className="bg-card rounded-card shadow-card flex flex-col items-center gap-3 border px-6 py-12 text-center"
          data-testid="boards-empty"
        >
          <span className="bg-primary-soft text-primary-ink flex size-12 items-center justify-center rounded-2xl">
            <LandmarkIcon aria-hidden className="size-6" />
          </span>
          <p className="text-muted-foreground max-w-md">{t('empty')}</p>
          <Button onClick={() => setEditing({ kind: 'board', board: null })}>
            <PlusIcon aria-hidden />
            {t('board.add')}
          </Button>
        </div>
      ) : (
        <ul className="flex flex-col gap-4" data-testid="boards">
          {q.data.boards.map((b) => (
            <BoardCard key={b.id} board={b} classes={classes.data ?? []} onEdit={setEditing} />
          ))}
        </ul>
      )}
      {editing?.kind === 'board' && <BoardDialog board={editing.board} onClose={close} />}
      {editing?.kind === 'marhala' && (
        <MarhalaDialog
          board={editing.board}
          marhala={editing.marhala}
          classes={(classes.data ?? []).filter(
            (c) => c.isActive || c.id === editing.marhala?.classLevelId,
          )}
          onClose={close}
        />
      )}
      {editing?.kind === 'year' && (
        <YearDialog
          board={editing.board}
          year={editing.year}
          proposed={q.data?.proposedYear ?? null}
          onClose={close}
        />
      )}
      {editing?.kind === 'delete' && (
        <DeleteDialog title={editing.title} path={editing.path} onClose={close} />
      )}
    </div>
  );
}

/** A small row menu (⋮). */
function RowMenu({ name, children }: { name: string; children: ReactNode }) {
  const tSetup = useTranslations('setup');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={tSetup('rowActions', { name })}>
            <EllipsisVerticalIcon aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function BoardCard({
  board,
  classes,
  onEdit,
}: {
  board: ExamBoardView;
  classes: SetupClassLevel[];
  onEdit: (e: Editing) => void;
}) {
  const t = useTranslations('exams.boards');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const yearText = useExamYearText();
  const name = displayName(board.nameBn, board.nameEn, locale);
  const { client } = useAuth();
  const toggle = useBoardMutation(
    ({ path, isActive }: { path: string; isActive: boolean }) =>
      client.api(path, { method: 'PATCH', json: { isActive } }),
    { success: tSetup('saved') },
  );
  const className = (id: string | null) => {
    const c = id ? classes.find((x) => x.id === id) : undefined;
    return c ? displayName(c.nameBn, c.nameEn, locale) : null;
  };
  const address =
    locale === 'bn' ? (board.addressBn ?? board.addressEn) : (board.addressEn ?? board.addressBn);
  return (
    <li
      className="bg-card rounded-card shadow-card flex min-w-0 flex-col gap-4 border p-(--panel-p)"
      data-testid="board-card"
    >
      <div className="flex items-start gap-3">
        <BoardLogo board={board} className="size-12 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold break-words" data-testid="board-name">
              {name}
            </h3>
            {board.shortName && (
              <span className="text-muted-foreground text-sm">({board.shortName})</span>
            )}
            <InactiveBadge active={board.isActive} />
          </div>
          <Arabic value={board.nameAr} className="text-muted-foreground text-sm" />
          {address && <p className="text-muted-foreground text-sm break-words">{address}</p>}
          <Arabic value={board.addressAr} className="text-muted-foreground text-sm" />
          <p className="text-sm">
            <span className="text-muted-foreground">{t('board.ilhaqNo')}: </span>
            <span className="font-medium" data-testid="board-ilhaq">
              {board.ilhaqNo ?? t('none')}
            </span>
          </p>
        </div>
        <RowMenu name={name}>
          <DropdownMenuItem onClick={() => onEdit({ kind: 'board', board })}>
            <PencilIcon aria-hidden />
            {tSetup('edit')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              toggle.mutate({ path: `/exam-boards/${board.id}`, isActive: !board.isActive })
            }
          >
            {board.isActive ? <PowerOffIcon aria-hidden /> : <PowerIcon aria-hidden />}
            {board.isActive ? tSetup('deactivate') : tSetup('activate')}
          </DropdownMenuItem>
          {board.years.length === 0 && (
            <DropdownMenuItem
              variant="destructive"
              onClick={() =>
                onEdit({
                  kind: 'delete',
                  title: tSetup('deleteTitle', { name }),
                  path: `/exam-boards/${board.id}`,
                })
              }
            >
              <Trash2Icon aria-hidden />
              {tSetup('delete')}
            </DropdownMenuItem>
          )}
        </RowMenu>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="flex min-w-0 flex-col gap-2" aria-label={t('marhala.title')}>
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-medium">{t('marhala.title')}</h4>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onEdit({ kind: 'marhala', board, marhala: null })}
              data-testid="marhala-add"
            >
              <PlusIcon aria-hidden />
              {t('marhala.add')}
            </Button>
          </div>
          {board.marhalas.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('marhala.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border">
              {board.marhalas.map((m) => {
                const mName = displayName(m.nameBn, m.nameEn, locale);
                const usual = className(m.classLevelId);
                return (
                  <li
                    key={m.id}
                    className="flex items-center gap-2 px-3 py-2"
                    data-testid="marhala-row"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="break-words">{mName}</span>
                        <Arabic value={m.nameAr} className="text-muted-foreground text-sm" />
                        <InactiveBadge active={m.isActive} />
                      </span>
                      {usual && (
                        <span className="text-muted-foreground text-xs">
                          {t('marhala.usualClass', { name: usual })}
                        </span>
                      )}
                    </span>
                    <RowMenu name={mName}>
                      <DropdownMenuItem
                        onClick={() => onEdit({ kind: 'marhala', board, marhala: m })}
                      >
                        <PencilIcon aria-hidden />
                        {tSetup('edit')}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() =>
                          toggle.mutate({
                            path: `/exam-boards/marhalas/${m.id}`,
                            isActive: !m.isActive,
                          })
                        }
                      >
                        {m.isActive ? <PowerOffIcon aria-hidden /> : <PowerIcon aria-hidden />}
                        {m.isActive ? tSetup('deactivate') : tSetup('activate')}
                      </DropdownMenuItem>
                      {m.listCount === 0 && (
                        <DropdownMenuItem
                          variant="destructive"
                          onClick={() =>
                            onEdit({
                              kind: 'delete',
                              title: tSetup('deleteTitle', { name: mName }),
                              path: `/exam-boards/marhalas/${m.id}`,
                            })
                          }
                        >
                          <Trash2Icon aria-hidden />
                          {tSetup('delete')}
                        </DropdownMenuItem>
                      )}
                    </RowMenu>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="flex min-w-0 flex-col gap-2" aria-label={t('year.title')}>
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-medium">{t('year.title')}</h4>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onEdit({ kind: 'year', board, year: null })}
              disabled={board.marhalas.length === 0}
              data-testid="year-add"
            >
              <CalendarPlusIcon aria-hidden />
              {t('year.add')}
            </Button>
          </div>
          {board.years.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {board.marhalas.length === 0 ? t('year.needMarhala') : t('year.empty')}
            </p>
          ) : (
            <ul className="flex flex-col divide-y rounded-lg border">
              {board.years.map((y) => (
                <li key={y.id} className="flex items-center gap-2 pe-2" data-testid="year-row">
                  <Link
                    href={`/exams/boards/years/${y.id}`}
                    className="hover:bg-muted flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-s-lg px-3 py-2"
                    data-testid="year-link"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{yearText(y)}</span>
                      <span className="text-muted-foreground text-xs">
                        {t('candidates', {
                          count: y.candidateCount,
                          n: formatCount(y.candidateCount, locale),
                        })}
                      </span>
                    </span>
                    <ChevronRightIcon aria-hidden className="size-4 rtl:rotate-180" />
                  </Link>
                  <RowMenu name={yearText(y)}>
                    <DropdownMenuItem onClick={() => onEdit({ kind: 'year', board, year: y })}>
                      <PencilIcon aria-hidden />
                      {tSetup('edit')}
                    </DropdownMenuItem>
                    {y.candidateCount === 0 && (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() =>
                          onEdit({
                            kind: 'delete',
                            title: tSetup('deleteTitle', { name: yearText(y) }),
                            path: `/exam-boards/years/${y.id}`,
                          })
                        }
                      >
                        <Trash2Icon aria-hidden />
                        {tSetup('delete')}
                      </DropdownMenuItem>
                    )}
                  </RowMenu>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </li>
  );
}

/** Empty text → null (clears the field). */
const orNull = (v: string) => (v.trim() === '' ? null : v);
const sortValue = (v: string) => Number(toAsciiDigits(v)) || 0;

function BoardDialog({ board, onClose }: { board: ExamBoardView | null; onClose: () => void }) {
  const t = useTranslations('exams.boards.board');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const fieldErrors = useFieldErrors();
  const [f, setF] = useState({
    nameBn: board?.nameBn ?? '',
    nameEn: board?.nameEn ?? '',
    nameAr: board?.nameAr ?? '',
    shortName: board?.shortName ?? '',
    addressBn: board?.addressBn ?? '',
    addressEn: board?.addressEn ?? '',
    addressAr: board?.addressAr ?? '',
    ilhaqNo: board?.ilhaqNo ?? '',
    sortOrder: localDigits(String(board?.sortOrder ?? 0), locale),
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = useBoardMutation(
    () => {
      const json = {
        nameBn: f.nameBn,
        nameEn: orNull(f.nameEn),
        nameAr: f.nameAr,
        shortName: orNull(f.shortName),
        addressBn: orNull(f.addressBn),
        addressEn: orNull(f.addressEn),
        addressAr: orNull(f.addressAr),
        ilhaqNo: orNull(f.ilhaqNo),
        sortOrder: sortValue(f.sortOrder),
      };
      return board
        ? client.api(`/exam-boards/${board.id}`, { method: 'PATCH', json })
        : client.api('/exam-boards', { method: 'POST', json });
    },
    { success: tSetup('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={board ? t('editTitle') : t('addTitle')}
      description={t('hint')}
      submitLabel={tSetup('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="board-dialog"
    >
      <TextField
        id="board-name-bn"
        label={t('nameBn')}
        value={f.nameBn}
        onChange={set('nameBn')}
        required
        maxLength={BOARD_NAME_MAX}
        lang="bn"
        error={errors['nameBn']}
      />
      <TextField
        id="board-name-ar"
        label={t('nameAr')}
        value={f.nameAr}
        onChange={set('nameAr')}
        maxLength={BOARD_NAME_MAX}
        lang="ar"
        dir="rtl"
        error={errors['nameAr']}
      />
      <TextField
        id="board-name-en"
        label={t('nameEn')}
        value={f.nameEn}
        onChange={set('nameEn')}
        maxLength={BOARD_NAME_MAX}
        lang="en"
        error={errors['nameEn']}
      />
      <TextField
        id="board-short-name"
        label={tSetup('shortName')}
        value={f.shortName}
        onChange={set('shortName')}
        maxLength={BOARD_SHORT_NAME_MAX}
        error={errors['shortName']}
      />
      <TextField
        id="board-address-bn"
        label={tSetup('addressBn')}
        value={f.addressBn}
        onChange={set('addressBn')}
        maxLength={BOARD_ADDRESS_MAX}
        lang="bn"
        error={errors['addressBn']}
      />
      <TextField
        id="board-address-ar"
        label={t('addressAr')}
        value={f.addressAr}
        onChange={set('addressAr')}
        maxLength={BOARD_ADDRESS_MAX}
        lang="ar"
        dir="rtl"
        error={errors['addressAr']}
      />
      <TextField
        id="board-address-en"
        label={tSetup('addressEn')}
        value={f.addressEn}
        onChange={set('addressEn')}
        maxLength={BOARD_ADDRESS_MAX}
        lang="en"
        error={errors['addressEn']}
      />
      <TextField
        id="board-ilhaq"
        label={t('ilhaqNo')}
        hint={t('ilhaqHint')}
        value={f.ilhaqNo}
        onChange={set('ilhaqNo')}
        maxLength={30}
        autoComplete="off"
        error={errors['ilhaqNo']}
        data-testid="board-ilhaq-input"
      />
      <TextField
        id="board-sort"
        label={tSetup('sortOrder')}
        value={f.sortOrder}
        onChange={set('sortOrder')}
        inputMode="numeric"
        className="sm:max-w-40"
        error={errors['sortOrder']}
      />
      {board ? (
        <LogoField board={board} />
      ) : (
        <p className="text-muted-foreground text-sm">{t('logoLater')}</p>
      )}
    </FormDialog>
  );
}

/** The board's logo through the image pipeline (BR-16): upload, replace, remove. */
function LogoField({ board }: { board: ExamBoardView }) {
  const t = useTranslations('exams.boards.board');
  const tSetup = useTranslations('setup');
  const tErrors = useTranslations('errors');
  const { client } = useAuth();
  const upload = useBoardMutation(
    (file: File) =>
      client.api(`/exam-boards/${board.id}/logo`, { method: 'PUT', body: imageForm(file) }),
    { success: tSetup('imageSaved') },
  );
  const remove = useBoardMutation(
    () => client.api(`/exam-boards/${board.id}/logo`, { method: 'DELETE' }),
    { success: tSetup('imageRemoved') },
  );
  const pending = upload.isPending || remove.isPending;
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="board-logo">
      <span className="text-sm font-medium">{t('logo')}</span>
      <div className="bg-canvas flex h-24 items-center justify-center rounded-md border">
        {board.logoFileId ? (
          <BoardLogo board={board} className="max-h-20 max-w-full" />
        ) : (
          <span className="text-muted-foreground text-sm">{tSetup('imageNone')}</span>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <ChooseImageButton
          size="sm"
          disabled={pending}
          onChoose={(file) => upload.mutate(file)}
          onTooLarge={() => toast.error(tErrors('fileTooLarge'))}
          opaque={false}
          testId="board-logo-choose"
        >
          {board.logoFileId ? tSetup('imageReplace') : tSetup('imageUpload')}
        </ChooseImageButton>
        {board.logoFileId && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => remove.mutate(undefined)}
          >
            <Trash2Icon aria-hidden />
            {tSetup('imageRemove')}
          </Button>
        )}
      </div>
    </div>
  );
}

function MarhalaDialog({
  board,
  marhala,
  classes,
  onClose,
}: {
  board: ExamBoardView;
  marhala: ExamBoardMarhalaView | null;
  classes: SetupClassLevel[];
  onClose: () => void;
}) {
  const t = useTranslations('exams.boards.marhala');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const fieldErrors = useFieldErrors();
  const [nameBn, setNameBn] = useState(marhala?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(marhala?.nameEn ?? '');
  const [nameAr, setNameAr] = useState(marhala?.nameAr ?? '');
  const [classLevelId, setClassLevelId] = useState(marhala?.classLevelId ?? '');
  const [sortOrder, setSortOrder] = useState(
    localDigits(String(marhala?.sortOrder ?? board.marhalas.length + 1), locale),
  );
  const save = useBoardMutation(
    () => {
      const json = {
        nameBn,
        nameEn: orNull(nameEn),
        nameAr,
        classLevelId: classLevelId || null,
        sortOrder: sortValue(sortOrder),
      };
      return marhala
        ? client.api(`/exam-boards/marhalas/${marhala.id}`, { method: 'PATCH', json })
        : client.api(`/exam-boards/${board.id}/marhalas`, { method: 'POST', json });
    },
    { success: tSetup('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        marhala
          ? t('editTitle')
          : t('addTitle', { board: displayName(board.nameBn, board.nameEn, locale) })
      }
      submitLabel={tSetup('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="marhala-dialog"
    >
      <TextField
        id="marhala-name-bn"
        label={tSetup('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        required
        maxLength={BOARD_NAME_MAX}
        lang="bn"
        error={errors['nameBn']}
      />
      <TextField
        id="marhala-name-ar"
        label={tSetup('nameAr')}
        hint={tSetup('nameArHint')}
        value={nameAr}
        onChange={setNameAr}
        maxLength={BOARD_NAME_MAX}
        lang="ar"
        dir="rtl"
        error={errors['nameAr']}
      />
      <TextField
        id="marhala-name-en"
        label={tSetup('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        maxLength={BOARD_NAME_MAX}
        lang="en"
        error={errors['nameEn']}
      />
      <SelectField
        id="marhala-class"
        label={t('usualClassLabel')}
        hint={t('usualClassHint')}
        value={classLevelId}
        onChange={setClassLevelId}
        placeholder={t('noClass')}
        options={classes.map((c) => ({
          value: c.id,
          label: displayName(c.nameBn, c.nameEn, locale),
        }))}
        error={errors['classLevelId']}
      />
      <TextField
        id="marhala-sort"
        label={tSetup('sortOrder')}
        value={sortOrder}
        onChange={setSortOrder}
        inputMode="numeric"
        className="sm:max-w-40"
        error={errors['sortOrder']}
      />
    </FormDialog>
  );
}

function YearDialog({
  board,
  year,
  proposed,
  onClose,
}: {
  board: ExamBoardView;
  year: BoardExamYearView | null;
  proposed: BoardExamYearValue | null;
  onClose: () => void;
}) {
  const t = useTranslations('exams.boards.year');
  const tSetup = useTranslations('setup');
  const locale = useLocale() as Locale;
  const yearText = useExamYearText();
  const { client } = useAuth();
  const fieldErrors = useFieldErrors();
  const start = year ?? proposed;
  const [hijri, setHijri] = useState(start ? localDigits(String(start.hijriYear), locale) : '');
  const [gregorian, setGregorian] = useState(
    start ? localDigits(String(start.gregorianYear), locale) : '',
  );
  const h = Number(toAsciiDigits(hijri));
  const g = Number(toAsciiDigits(gregorian));
  const save = useBoardMutation(
    () => {
      const json = { hijriYear: hijri, gregorianYear: gregorian };
      return year
        ? client.api(`/exam-boards/years/${year.id}`, { method: 'PATCH', json })
        : client.api(`/exam-boards/${board.id}/years`, { method: 'POST', json });
    },
    { success: tSetup('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        year
          ? t('editTitle')
          : t('addTitle', { board: displayName(board.nameBn, board.nameEn, locale) })
      }
      description={t('hint')}
      submitLabel={tSetup('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="year-dialog"
    >
      <div className="grid grid-cols-2 gap-3">
        <TextField
          id="year-hijri"
          label={t('hijri')}
          value={hijri}
          onChange={setHijri}
          required
          inputMode="numeric"
          maxLength={4}
          error={errors['hijriYear']}
        />
        <TextField
          id="year-gregorian"
          label={t('gregorian')}
          value={gregorian}
          onChange={setGregorian}
          required
          inputMode="numeric"
          maxLength={4}
          error={errors['gregorianYear']}
        />
      </div>
      {Number.isInteger(h) && Number.isInteger(g) && h >= 1400 && g >= 2000 && (
        <p className="text-sm" data-testid="year-preview">
          {yearText({ hijriYear: h, gregorianYear: g })}
        </p>
      )}
    </FormDialog>
  );
}

function DeleteDialog({
  title,
  path,
  onClose,
}: {
  title: string;
  path: string;
  onClose: () => void;
}) {
  const tSetup = useTranslations('setup');
  const { client } = useAuth();
  const remove = useBoardMutation(() => client.api(path, { method: 'DELETE' }), {
    success: tSetup('deleted'),
    onSuccess: onClose,
  });
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      confirmLabel={tSetup('delete')}
      pending={remove.isPending}
      onConfirm={() => remove.mutate(undefined)}
    />
  );
}
