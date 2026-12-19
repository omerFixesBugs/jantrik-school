'use client';

import { useMutation } from '@tanstack/react-query';
import {
  LIBRARY_LIMITS,
  LIBRARY_SETTABLE_STATES,
  copyStateProblem,
  daysOverdue,
  formatCount,
  formatDate,
  stateChangeNeedsAdmin,
  toAsciiDigits,
  type LibraryCopyView,
  type LibrarySettableState,
  type LibraryTitleDetail,
} from '@jantrik/shared';
import { PencilIcon, PlusIcon, TagIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import {
  BackLink,
  DueText,
  LibraryNotice,
  MemberLink,
  StatePill,
  useLibraryAccess,
  useLibraryError,
  useLibraryQuery,
  useLibraryRefresh,
} from '@/components/library/kit';
import { TextArea, TitleFields } from '@/components/library/title-fields';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import {
  parseAccessionList,
  titleChanges,
  titleFormOf,
  titleProblems,
  type TitleForm,
} from '@/lib/library';
import { displayName } from '@/lib/names';

/**
 * One title (P2-4.3, P2-4.5): its details, its copies with their states (and, for the desk, who
 * has each one out), labels, more copies, a copy lost, damaged, withdrawn or back; OWNER/ADMIN edit.
 */
export default function TitlePage() {
  return (
    <PageGate page="library">
      <TitleGate />
    </PageGate>
  );
}

function TitleGate() {
  const t = useTranslations('library.title');
  const id = idParam(useParams<{ id: string }>().id);
  return id ? <TitleView id={id} /> : <LibraryNotice>{t('notFound')}</LibraryNotice>;
}

function TitleView({ id }: { id: string }) {
  const t = useTranslations('library.title');
  const tc = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const access = useLibraryAccess();
  const q = useLibraryQuery<LibraryTitleDetail>(`/library/titles/${idPart(id)}`);
  const [editOpen, setEditOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [copy, setCopy] = useState<LibraryCopyView | null>(null);

  if (q.isError) return <LibraryNotice>{describe(q.error)}</LibraryNotice>;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const b = q.data;
  const manage = access.data?.manage ?? false;
  const circulate = access.data?.circulate ?? false;
  const row = (label: string, value: string | null | undefined) =>
    value ? (
      <div className="flex flex-col">
        <dt className="text-muted-foreground text-sm">{label}</dt>
        <dd className="break-words whitespace-pre-wrap">{value}</dd>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library/catalogue" label={t('backToCatalogue')} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold break-words" data-testid="title-name">
            {b.title}
          </h2>
          {b.authors && <p className="text-muted-foreground break-words">{b.authors}</p>}
          <p className="text-sm" data-testid="title-counts">
            {t('counts', {
              available: formatCount(b.available, locale),
              copies: formatCount(b.copies, locale),
            })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {circulate && (
            <ButtonLink
              variant="outline"
              href={`/library/labels?titleId=${idPart(b.id)}`}
              data-testid="print-labels"
            >
              <TagIcon aria-hidden />
              {t('labels')}
            </ButtonLink>
          )}
          {circulate && (
            <Button variant="outline" onClick={() => setAddOpen(true)} data-testid="add-copies">
              <PlusIcon aria-hidden />
              {t('addCopies')}
            </Button>
          )}
          {manage && (
            <Button variant="outline" onClick={() => setEditOpen(true)} data-testid="edit-title">
              <PencilIcon aria-hidden />
              {t('edit')}
            </Button>
          )}
        </div>
      </div>

      <SectionCard id="title-about" title={t('details')}>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {row(t('publisher'), b.publisher)}
          {row(t('edition'), b.edition)}
          {row(t('year'), b.publishedYear === null ? null : String(b.publishedYear))}
          {row(t('isbn'), b.isbn)}
          {row(
            t('category'),
            b.category ? displayName(b.category.nameBn, b.category.nameEn, locale) : null,
          )}
          {row(t('language'), t(`languages.${b.language}`))}
          {row(t('shelf'), b.shelf)}
          {row(t('note'), b.note)}
        </dl>
      </SectionCard>

      <SectionCard id="title-copy-list" title={t('copyList')}>
        {b.copyList.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noCopies')}</p>
        ) : (
          <ul className="flex flex-col divide-y" data-testid="copy-list">
            {b.copyList.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
                data-testid="copy-row"
                data-accession={c.accessionNo}
              >
                <span className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium" data-testid="copy-accession">
                      {c.accessionNo}
                    </span>
                    <StatePill state={c.state} />
                  </span>
                  {c.loan && (
                    <span className="flex flex-wrap items-center gap-x-2 text-sm">
                      <MemberLink member={c.loan.member} />
                      <DueText
                        loan={{
                          dueOn: c.loan.dueOn,
                          daysOverdue: daysOverdue(c.loan.dueOn, b.today),
                        }}
                      />
                    </span>
                  )}
                  {c.stateNote && (
                    <span className="text-muted-foreground text-sm break-words">{c.stateNote}</span>
                  )}
                  {c.state !== 'AVAILABLE' && c.state !== 'ON_LOAN' && (
                    <span className="text-muted-foreground text-xs">
                      {tc('since', { date: formatDate(c.stateChangedAt, locale, 'medium') })}
                    </span>
                  )}
                </span>
                {circulate && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setCopy(c)}
                    data-testid="copy-state-change"
                  >
                    {t('changeState')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {manage && editOpen && <EditTitle title={b} onClose={() => setEditOpen(false)} />}
      {circulate && addOpen && <AddCopies title={b} onClose={() => setAddOpen(false)} />}
      {circulate && copy && <CopyState copy={copy} manage={manage} onClose={() => setCopy(null)} />}
    </div>
  );
}

function EditTitle({ title, onClose }: { title: LibraryTitleDetail; onClose: () => void }) {
  const t = useTranslations('library.title');
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const was = titleFormOf(title);
  const [v, setV] = useState<TitleForm>(was);
  const [touched, setTouched] = useState(false);
  const set = (key: keyof TitleForm) => (value: string) =>
    setV((old) => ({ ...old, [key]: value }));
  const save = useMutation({
    mutationFn: (changes: Record<string, unknown>) =>
      client.api<LibraryTitleDetail>(`/library/titles/${idPart(title.id)}`, {
        method: 'PATCH',
        json: { ...changes, updatedAt: title.updatedAt },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('saved'));
      onClose();
    },
    onError: (e) => {
      toast.error(describe(e));
      refresh();
    },
  });
  const problems = titleProblems(v);
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('edit')}
      submitLabel={t('save')}
      pending={save.isPending}
      testId="edit-title-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(problems).length > 0) return;
        const changes = titleChanges(was, v);
        if (!changes) onClose();
        else save.mutate(changes);
      }}
    >
      <TitleFields v={v} set={set} problems={touched ? problems : {}} />
    </FormDialog>
  );
}

function AddCopies({ title, onClose }: { title: LibraryTitleDetail; onClose: () => void }) {
  const t = useTranslations('library.title');
  const locale = useLocale() as Locale;
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const [mode, setMode] = useState<'auto' | 'typed'>('auto');
  const [count, setCount] = useState('1');
  const [typed, setTyped] = useState('');
  const [touched, setTouched] = useState(false);
  const add = useMutation({
    mutationFn: (body: { count: number } | { accessionNos: string[] }) =>
      client.api<LibraryTitleDetail>(`/library/titles/${idPart(title.id)}/copies`, {
        method: 'POST',
        json: body,
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('copiesAdded'));
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  const n = Number(toAsciiDigits(count.trim()));
  const list = parseAccessionList(typed);
  const max = formatCount(LIBRARY_LIMITS.copiesAtOnce, locale);
  const problem =
    mode === 'auto'
      ? Number.isInteger(n) && n >= 1 && n <= LIBRARY_LIMITS.copiesAtOnce
        ? null
        : t('countRange', { max })
      : list.bad.length
        ? t('badNumbers', { list: list.bad.join(', ') })
        : list.repeated.length
          ? t('repeatedNumbers', { list: list.repeated.join(', ') })
          : list.tooLong.length
            ? t('longNumbers', {
                list: list.tooLong.join(', '),
                max: formatCount(LIBRARY_LIMITS.typedAccessionNo, locale),
              })
            : list.numbers.length === 0
              ? t('typeNumbers')
              : list.numbers.length > LIBRARY_LIMITS.copiesAtOnce
                ? t('tooMany', { max })
                : null;
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('addCopies')}
      description={t('copiesHint')}
      submitLabel={t('add')}
      pending={add.isPending}
      testId="add-copies-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (problem) return;
        add.mutate(mode === 'auto' ? { count: n } : { accessionNos: list.numbers });
      }}
    >
      <SegmentedControl
        value={mode}
        onChange={setMode}
        label={t('copiesTitle')}
        options={[
          { value: 'auto', label: t('auto') },
          { value: 'typed', label: t('typed') },
        ]}
      />
      {mode === 'auto' ? (
        <TextField
          id="add-count"
          label={t('count')}
          value={count}
          onChange={setCount}
          inputMode="numeric"
          error={touched ? problem : null}
        />
      ) : (
        <TextArea
          id="add-typed"
          label={t('typedNumbers')}
          hint={t('typedHint')}
          value={typed}
          onChange={setTyped}
          maxLength={LIBRARY_LIMITS.copiesAtOnce * (LIBRARY_LIMITS.accessionNo + 2)}
          error={touched ? problem : null}
          rows={4}
          mono
        />
      )}
    </FormDialog>
  );
}

function CopyState({
  copy,
  manage,
  onClose,
}: {
  copy: LibraryCopyView;
  manage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('library.title');
  const tc = useTranslations('library.common');
  const describe = useLibraryError();
  const refresh = useLibraryRefresh();
  const { client } = useAuth();
  const allowed = LIBRARY_SETTABLE_STATES.filter(
    (s) =>
      copyStateProblem(copy.state, s) === null && (manage || !stateChangeNeedsAdmin(copy.state, s)),
  );
  const [state, setState] = useState<LibrarySettableState | ''>(allowed[0] ?? '');
  const [note, setNote] = useState('');
  const change = useMutation({
    mutationFn: () =>
      client.api<LibraryTitleDetail>(`/library/copies/${idPart(copy.id)}/state`, {
        method: 'POST',
        json: { state, note: note.trim() || null, updatedAt: copy.updatedAt },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('stateSaved'));
      onClose();
    },
    onError: (e) => {
      toast.error(describe(e));
      refresh();
    },
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('changeStateOf', { no: copy.accessionNo })}
      description={copy.state === 'ON_LOAN' ? t('lostCloses') : undefined}
      submitLabel={t('save')}
      pending={change.isPending}
      testId="copy-state-dialog"
      onSubmit={() => state && change.mutate()}
    >
      {allowed.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noStateChange')}</p>
      ) : (
        <>
          <SelectField
            id="copy-state"
            label={t('newState')}
            value={state}
            onChange={(v) => setState(v as LibrarySettableState)}
            options={allowed.map((s) => ({ value: s, label: tc(`state.${s}`) }))}
          />
          <TextArea
            id="copy-note"
            label={t('stateNote')}
            value={note}
            onChange={setNote}
            maxLength={LIBRARY_LIMITS.stateNote}
          />
        </>
      )}
    </FormDialog>
  );
}
