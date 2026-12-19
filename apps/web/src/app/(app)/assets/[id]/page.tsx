'use client';

import { useMutation } from '@tanstack/react-query';
import {
  ASSET_LIMITS,
  ASSET_STAFF_KINDS,
  ASSET_WRITTEN_KINDS,
  addDays,
  formatCount,
  formatDate,
  formatIdentifier,
  type AssetChangeView,
  type AssetDetail,
  type AssetLogEntryView,
  type AssetWrittenKind,
  type IsoDate,
} from '@jantrik/shared';
import { MessageSquarePlusIcon, PencilIcon, QrCodeIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { AssetFields } from '@/components/assets/asset-fields';
import { CloseProblem } from '@/components/assets/close-problem';
import {
  AssetsNotice,
  BackLink,
  ConditionPill,
  ProblemsPill,
  ServicePill,
  StatusPill,
  TextArea,
  assetErrorCode,
  useAssetsAccess,
  useAssetsError,
  useAssetsQuery,
  useAssetsRefresh,
} from '@/components/assets/kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import {
  assetEdits,
  assetFormOf,
  assetProblems,
  labelsHref,
  named,
  personName,
  type AssetForm,
} from '@/lib/assets';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

/**
 * One asset (P2-6.3, P2-6.6): its details, open problems and log. Every staff member adds a note
 * or reports a problem; OWNER/ADMIN edit (a change of location, condition, status or custodian
 * goes into the log), write inspections, service and repairs, close problems and print the label.
 */
export default function AssetPage() {
  return (
    <PageGate page="assets">
      <AssetGate />
    </PageGate>
  );
}

function AssetGate() {
  const t = useTranslations('assets.asset');
  // A malformed address is "not found", never a thrown error.
  const id = idParam(useParams<{ id: string }>().id);
  return id ? <AssetView id={id} /> : <AssetsNotice>{t('notFound')}</AssetsNotice>;
}

function AssetView({ id }: { id: string }) {
  const t = useTranslations('assets.asset');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const access = useAssetsAccess();
  const q = useAssetsQuery<AssetDetail>(`/assets/${idPart(id)}`);
  const [editOpen, setEditOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [closing, setClosing] = useState<AssetLogEntryView | null>(null);

  if (q.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink href="/assets" label={tc('back')} />
        <AssetsNotice>{describe(q.error)}</AssetsNotice>
      </div>
    );
  }
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const a = q.data;
  const manage = access.data?.manage ?? false;
  const row = (label: string, value: ReactNode) =>
    value ? (
      <div className="flex flex-col">
        <dt className="text-muted-foreground text-sm">{label}</dt>
        <dd className="break-words whitespace-pre-wrap">{value}</dd>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/assets" label={tc('back')} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-muted-foreground font-mono text-sm" data-testid="asset-tag">
            {formatIdentifier(a.tagCode)}
          </p>
          <h2 className="text-xl font-semibold break-words" data-testid="asset-name">
            {a.name}
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <ConditionPill condition={a.condition} />
            <StatusPill status={a.status} />
            <ServicePill on={a.nextServiceOn} today={a.today} />
            <ProblemsPill count={a.openProblems} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setLogOpen(true)} data-testid="add-log">
            <MessageSquarePlusIcon aria-hidden />
            {t('addLog')}
          </Button>
          {manage && (
            <ButtonLink variant="outline" href={labelsHref([a.id])} data-testid="asset-label">
              <QrCodeIcon aria-hidden />
              {t('label')}
            </ButtonLink>
          )}
          {manage && (
            <Button variant="outline" onClick={() => setEditOpen(true)} data-testid="edit-asset">
              <PencilIcon aria-hidden />
              {t('edit')}
            </Button>
          )}
        </div>
      </div>

      <SectionCard id="asset-about" title={t('details')}>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {row(t('category'), named(a.category, locale) || tc('none'))}
          {row(
            t('location'),
            a.location ? (
              <Link
                href={`/assets/locations/${idPart(a.location.id)}`}
                className="text-link hover:underline"
                data-testid="asset-location"
              >
                {named(a.location, locale)}
              </Link>
            ) : (
              tc('none')
            ),
          )}
          {row(t('custodian'), personName(a.custodian, locale) || tc('none'))}
          {row(t('brandModel'), a.brandModel)}
          {row(t('serialNo'), a.serialNo ? formatIdentifier(a.serialNo) : null)}
          {row(t('acquiredOn'), a.acquiredOn ? formatDate(a.acquiredOn, locale, 'medium') : null)}
          {row(
            t('nextServiceOn'),
            a.nextServiceOn ? formatDate(a.nextServiceOn, locale, 'medium') : null,
          )}
          {row(t('note'), a.note)}
          {row(
            t('added'),
            t('addedBy', {
              name: personName(a.createdBy, locale),
              date: formatDate(a.createdAt, locale, 'medium'),
            }),
          )}
        </dl>
      </SectionCard>

      {a.problems.length > 0 && (
        <SectionCard
          id="asset-open-problems"
          title={t('openProblems')}
          hint={
            a.openProblems > a.problems.length
              ? t('problemsCut', {
                  shown: formatCount(a.problems.length, locale),
                  total: formatCount(a.openProblems, locale),
                })
              : undefined
          }
        >
          <ul className="flex flex-col divide-y">
            {a.problems.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-start justify-between gap-3 py-3"
                data-testid="open-problem"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="break-words whitespace-pre-wrap">{e.note}</span>
                  <span className="text-muted-foreground text-sm">
                    {t('reported', {
                      name: personName(e.by, locale),
                      date: formatDate(e.happenedOn, locale, 'medium'),
                    })}
                  </span>
                </span>
                {manage && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setClosing(e)}
                    data-testid="close-problem"
                  >
                    {t('closeProblem')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <SectionCard
        id="asset-log"
        title={t('log')}
        hint={
          a.logTotal > a.log.length
            ? t('logCut', {
                shown: formatCount(a.log.length, locale),
                total: formatCount(a.logTotal, locale),
              })
            : undefined
        }
      >
        {a.log.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noLog')}</p>
        ) : (
          <ol className="flex flex-col divide-y" data-testid="asset-log-list">
            {a.log.map((e) => (
              <LogEntry key={e.id} entry={e} />
            ))}
          </ol>
        )}
      </SectionCard>

      {manage && editOpen && <EditAsset asset={a} onClose={() => setEditOpen(false)} />}
      {logOpen && <AddLog asset={a} manage={manage} onClose={() => setLogOpen(false)} />}
      {manage && closing && <CloseProblem problem={closing} onClose={() => setClosing(null)} />}
    </div>
  );
}

function LogEntry({ entry: e }: { entry: AssetLogEntryView }) {
  const t = useTranslations('assets.asset');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  return (
    <li className="flex flex-col gap-1 py-3" data-testid="log-entry" data-kind={e.kind}>
      <span className="flex flex-wrap items-center gap-2">
        <Pill
          tone={
            e.kind === 'PROBLEM' ? 'destructive' : e.kind === 'RESOLVED' ? 'success' : 'neutral'
          }
        >
          {tc(`kind.${e.kind}`)}
        </Pill>
        <span className="text-sm">{formatDate(e.happenedOn, locale, 'medium')}</span>
        <span className="text-muted-foreground text-sm">{personName(e.by, locale)}</span>
      </span>
      {e.changes?.map((c) => (
        <span key={c.field} className="text-sm" data-testid="log-change" data-field={c.field}>
          <ChangeLine change={c} />
        </span>
      ))}
      {e.note && <span className="break-words whitespace-pre-wrap">{e.note}</span>}
      {e.kind === 'PROBLEM' && e.closedAt && (
        <span className="text-muted-foreground text-sm">
          {t('closedBy', {
            name: personName(e.closedBy, locale),
            date: formatDate(e.closedAt, locale, 'medium'),
          })}
        </span>
      )}
    </li>
  );
}

/** "Location: Room 1 → Room 2". */
function ChangeLine({ change: c }: { change: AssetChangeView }) {
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const none = tc('none');
  const [from, to] =
    c.field === 'location'
      ? [named(c.from, locale) || none, named(c.to, locale) || none]
      : c.field === 'custodian'
        ? [personName(c.from, locale) || none, personName(c.to, locale) || none]
        : c.field === 'condition'
          ? [tc(`condition.${c.from}`), tc(`condition.${c.to}`)]
          : [tc(`status.${c.from}`), tc(`status.${c.to}`)];
  return <>{tc('change', { field: tc(`field.${c.field}`), from, to })}</>;
}

function EditAsset({ asset, onClose }: { asset: AssetDetail; onClose: () => void }) {
  const t = useTranslations('assets.asset');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  // The copy the dialog opened on: its `updatedAt` goes back with the edit, so a change made
  // meanwhile by someone else is 409 STALE, never overwritten.
  const [base] = useState(asset);
  const [was] = useState(() => assetFormOf(base));
  const [v, setV] = useState<AssetForm>(was);
  const [touched, setTouched] = useState(false);
  const set = (key: keyof AssetForm) => (value: string) =>
    setV((old) => ({ ...old, [key]: value }));
  const save = useMutation({
    mutationFn: (changes: Record<string, unknown>) =>
      client.api<AssetDetail>(`/assets/${idPart(base.id)}`, {
        method: 'PATCH',
        json: { ...changes, updatedAt: base.updatedAt },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('saved'));
      onClose();
    },
    onError: (e) => {
      toast.error(describe(e));
      refresh();
      if (assetErrorCode(e) === 'STALE') onClose();
    },
  });
  const problems = assetProblems(v, base.today);
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('editTitle', { tag: formatIdentifier(base.tagCode) })}
      submitLabel={t('save')}
      pending={save.isPending}
      testId="edit-asset-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(problems).length > 0) return;
        const changes = assetEdits(was, v);
        if (!changes) onClose();
        else save.mutate(changes);
      }}
    >
      <AssetFields
        v={v}
        set={set}
        problems={touched ? problems : {}}
        today={base.today}
        custodian={
          base.custodian
            ? { id: base.custodian.id, label: personName(base.custodian, locale) }
            : null
        }
      />
    </FormDialog>
  );
}

function AddLog({
  asset,
  manage,
  onClose,
}: {
  asset: AssetDetail;
  manage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('assets.asset');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  const kinds = manage ? ASSET_WRITTEN_KINDS : ASSET_STAFF_KINDS;
  const today: IsoDate = asset.today;
  const earliest = addDays(today, -ASSET_LIMITS.backdateDays);
  const [kind, setKind] = useState<AssetWrittenKind>('NOTE');
  const [on, setOn] = useState<string>(today);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const add = useMutation({
    mutationFn: () =>
      client.api<AssetDetail>(`/assets/${idPart(asset.id)}/log`, {
        method: 'POST',
        json: { kind, happenedOn: on || today, note: note.trim() },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('logSaved'));
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  const dayProblem =
    on && (on > today || on < earliest)
      ? t('dayRange', { days: formatCount(ASSET_LIMITS.backdateDays, locale) })
      : null;
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('addLog')}
      description={manage ? undefined : t('staffKinds')}
      submitLabel={t('save')}
      pending={add.isPending}
      testId="add-log-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (!note.trim() || dayProblem) return;
        add.mutate();
      }}
    >
      <SelectField
        id="log-kind"
        label={t('kind')}
        value={kind}
        onChange={(v) => setKind(v as AssetWrittenKind)}
        options={kinds.map((k) => ({ value: k, label: tc(`kind.${k}`) }))}
      />
      <TextField
        id="log-day"
        type="date"
        label={t('day')}
        value={on}
        onChange={setOn}
        min={earliest}
        max={today}
        error={touched ? dayProblem : null}
      />
      <TextArea
        id="log-note"
        label={kind === 'PROBLEM' ? t('problemNote') : t('note')}
        value={note}
        onChange={setNote}
        maxLength={ASSET_LIMITS.logNote}
        error={touched && !note.trim() ? t('required') : null}
        required
        autoFocus
      />
    </FormDialog>
  );
}
