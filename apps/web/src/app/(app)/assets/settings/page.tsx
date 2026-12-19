'use client';

import { useMutation } from '@tanstack/react-query';
import {
  ASSET_LIMITS,
  formatDate,
  formatIdentifier,
  toAsciiDigits,
  type AssetListNameView,
  type AssetSettingsView,
} from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { InactiveBadge, SectionCard, TextField, ToggleField } from '@/components/form-kit';
import {
  AssetsNotice,
  BackLink,
  assetErrorCode,
  useAssetCategories,
  useAssetLocations,
  useAssetsAccess,
  useAssetsError,
  useAssetsQuery,
  useAssetsRefresh,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { displayName } from '@/lib/names';

/**
 * The register's settings (OWNER/ADMIN, P2-6.3, P2-6.4): the tag prefix for new assets, and the
 * categories and locations (added, renamed, ordered, turned off; never deleted).
 */
export default function AssetSettingsPage() {
  return (
    <PageGate page="assets">
      <SettingsGate />
    </PageGate>
  );
}

function SettingsGate() {
  const t = useTranslations('assets.settings');
  const tc = useTranslations('assets.common');
  const access = useAssetsAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.manage) return <AssetsNotice>{t('adminOnly')}</AssetsNotice>;
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/assets" label={tc('back')} />
      <Prefix />
      <NameList kind="location" />
      <NameList kind="category" />
    </div>
  );
}

function Prefix() {
  const q = useAssetsQuery<AssetSettingsView>('/assets/settings');
  if (!q.data) return <Skeleton className="h-40 rounded-xl" />;
  return <PrefixForm key={q.data.updatedAt ?? 'defaults'} saved={q.data} />;
}

function PrefixForm({ saved }: { saved: AssetSettingsView }) {
  const t = useTranslations('assets.settings');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  const [prefix, setPrefix] = useState(saved.tagPrefix);
  const [touched, setTouched] = useState(false);
  const value = toAsciiDigits(prefix.trim()).toUpperCase();
  const problem = /^[A-Z0-9]{0,8}$/.test(value) ? null : t('prefixRule');
  const save = useMutation({
    mutationFn: () =>
      client.api<AssetSettingsView>('/assets/settings', {
        method: 'PUT',
        json: { tagPrefix: value },
      }),
    onSuccess: () => {
      refresh();
      toast.success(t('saved'));
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <SectionCard
      id="assets-prefix"
      title={t('prefixTitle')}
      hint={
        saved.updatedAt
          ? t('savedOn', { date: formatDate(saved.updatedAt, locale, 'medium') })
          : t('prefixDefault')
      }
    >
      <form
        className="flex flex-wrap items-end gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!problem) save.mutate();
        }}
      >
        <TextField
          id="assets-tag-prefix"
          label={t('prefix')}
          hint={t('prefixHint', { next: formatIdentifier(saved.nextTagCode) })}
          value={prefix}
          onChange={setPrefix}
          maxLength={ASSET_LIMITS.tagPrefix}
          autoCapitalize="characters"
          autoComplete="off"
          error={touched ? problem : null}
          className="max-w-64 font-mono"
        />
        <Button type="submit" disabled={save.isPending} data-testid="save-prefix">
          {t('save')}
        </Button>
      </form>
    </SectionCard>
  );
}

type Kind = 'category' | 'location';
const PATH: Record<Kind, string> = {
  category: '/assets/categories',
  location: '/assets/locations',
};

function NameList({ kind }: { kind: Kind }) {
  const t = useTranslations('assets.settings');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  const categories = useAssetCategories();
  const locations = useAssetLocations();
  const q = kind === 'category' ? categories : locations;
  const max = kind === 'category' ? ASSET_LIMITS.categories : ASSET_LIMITS.locations;
  const [editing, setEditing] = useState<AssetListNameView | 'new' | null>(null);
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      client.api<AssetListNameView[]>(`${PATH[kind]}/order`, { method: 'PUT', json: { ids } }),
    onSuccess: refresh,
    onError: (e) => {
      toast.error(describe(e));
      refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (c: AssetListNameView) =>
      client.api<AssetListNameView[]>(
        kind === 'category'
          ? `/assets/categories/${idPart(c.id)}`
          : `/assets/locations/${idPart(c.id)}`,
        { method: 'PATCH', json: { isActive: !c.isActive, updatedAt: c.updatedAt } },
      ),
    onSuccess: refresh,
    onError: (e) => {
      toast.error(describe(e));
      refresh();
    },
  });
  const list = q.data ?? [];
  const move = (i: number, by: number) => {
    const ids = list.map((c) => c.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    order.mutate(ids);
  };
  return (
    <SectionCard
      id={`assets-${kind}-list`}
      title={t(`${kind}.title`)}
      hint={t(`${kind}.hint`)}
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => setEditing('new')}
          disabled={list.length >= max}
          data-testid={`new-${kind}`}
        >
          <PlusIcon aria-hidden />
          {t(`${kind}.new`)}
        </Button>
      }
    >
      {!q.data ? (
        <Skeleton className="h-40" />
      ) : list.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t(`${kind}.empty`)}</p>
      ) : (
        <ul className="flex flex-col divide-y" data-testid={`${kind}-list`}>
          {list.map((c, i) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="flex items-center gap-2">
                <span className={c.isActive ? '' : 'text-muted-foreground'}>
                  {displayName(c.nameBn, c.nameEn, locale)}
                </span>
                <InactiveBadge active={c.isActive} />
              </span>
              <span className="flex flex-wrap items-center gap-1">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => move(i, -1)}
                  disabled={i === 0 || order.isPending}
                  aria-label={t('moveUp')}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => move(i, 1)}
                  disabled={i === list.length - 1 || order.isPending}
                  aria-label={t('moveDown')}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setEditing(c)}
                  aria-label={t('rename')}
                >
                  <PencilIcon aria-hidden />
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => toggle.mutate(c)}
                  disabled={toggle.isPending}
                >
                  {c.isActive ? t('turnOff') : t('turnOn')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <NameDialog
          kind={kind}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </SectionCard>
  );
}

function NameDialog({
  kind,
  item,
  onClose,
}: {
  kind: Kind;
  item: AssetListNameView | null;
  onClose: () => void;
}) {
  const t = useTranslations('assets.settings');
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  // The copy the dialog opened on: only what changed goes back, with its `updatedAt`.
  const [base] = useState(item);
  const [nameBn, setNameBn] = useState(base?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(base?.nameEn ?? '');
  const [active, setActive] = useState(base?.isActive ?? true);
  const [touched, setTouched] = useState(false);
  const changes = (): Record<string, unknown> | null => {
    if (!base) return null;
    const out: Record<string, unknown> = {};
    if (nameBn.trim() !== base.nameBn) out['nameBn'] = nameBn.trim();
    if ((nameEn.trim() || null) !== base.nameEn) out['nameEn'] = nameEn.trim() || null;
    if (active !== base.isActive) out['isActive'] = active;
    return Object.keys(out).length ? out : null;
  };
  const save = useMutation({
    mutationFn: () => {
      if (!base) {
        return client.api(PATH[kind], {
          method: 'POST',
          json: { nameBn: nameBn.trim(), nameEn: nameEn.trim() || null },
        });
      }
      return client.api(
        kind === 'category'
          ? `/assets/categories/${idPart(base.id)}`
          : `/assets/locations/${idPart(base.id)}`,
        { method: 'PATCH', json: { ...changes(), updatedAt: base.updatedAt } },
      );
    },
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (e) => {
      toast.error(describe(e));
      if (assetErrorCode(e) === 'STALE') {
        refresh();
        onClose();
      }
    },
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={base ? t('rename') : t(`${kind}.new`)}
      submitLabel={t('save')}
      pending={save.isPending}
      testId={`${kind}-dialog`}
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (!nameBn.trim()) return;
        if (base && !changes()) onClose();
        else save.mutate();
      }}
    >
      <TextField
        id={`${kind}-name-bn`}
        label={t('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        maxLength={ASSET_LIMITS.listName}
        error={touched && !nameBn.trim() ? t('required') : null}
        required
        autoFocus
      />
      <TextField
        id={`${kind}-name-en`}
        label={t('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        maxLength={ASSET_LIMITS.listName}
      />
      {base && (
        <ToggleField
          id={`${kind}-active`}
          checked={active}
          onChange={setActive}
          label={t('active')}
        />
      )}
    </FormDialog>
  );
}
