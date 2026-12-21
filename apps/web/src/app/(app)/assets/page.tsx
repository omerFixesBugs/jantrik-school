'use client';

import {
  ASSET_CONDITIONS,
  ASSET_LIMITS,
  ASSET_STATUSES,
  formatCount,
  formatIdentifier,
  type AssetList,
} from '@jantrik/shared';
import {
  AlarmClockIcon,
  ChartPieIcon,
  DownloadIcon,
  PlusIcon,
  QrCodeIcon,
  Settings2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useEffect, useState } from 'react';
import { SelectField, TextField } from '@/components/form-kit';
import {
  AssetsNotice,
  ConditionPill,
  ProblemsPill,
  ServicePill,
  StatusPill,
  useAssetCategories,
  useAssetCustodians,
  useAssetLocations,
  useAssetsAccess,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { assetQuery, labelsHref, named, personName } from '@/lib/assets';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useDebounced } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { useUrlParams } from '@/lib/view-state';

/**
 * The register (P2-6.7): every staff member finds an asset by tag, name or serial number (a
 * scanned label's tag too) and filters by category, location, condition, status and custodian, kept in the
 * address; OWNER/ADMIN add assets, print labels and take the CSV.
 */
export default function AssetsPage() {
  return (
    <PageGate page="assets">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <Register />
      </Suspense>
    </PageGate>
  );
}

function Register() {
  const t = useTranslations('assets.list');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const describe = useAssetsError();
  const { client } = useAuth();
  const access = useAssetsAccess();
  const categories = useAssetCategories();
  const locations = useAssetLocations();
  const staff = useAssetCustodians();
  const start = assetQuery(useSearchParams());
  const { set } = useUrlParams();
  const [q, setQ] = useState(start.get('q') ?? '');
  const [filters, setFilters] = useState({
    categoryId: start.get('categoryId') ?? '',
    locationId: start.get('locationId') ?? '',
    condition: start.get('condition') ?? '',
    status: start.get('status') ?? '',
    custodianUserId: start.get('custodianUserId') ?? '',
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const [csvError, setCsvError] = useState(false);
  const term = useDebounced(q.trim(), 300);
  useEffect(() => set({ q: term || null }), [term, set]);
  const filter = (key: keyof typeof filters) => (value: string) => {
    setFilters((old) => ({ ...old, [key]: value }));
    set({ [key]: value || null });
    setChosen([]);
  };
  const query = assetQuery(new URLSearchParams({ ...filters, q: term }));
  const list = useAssetsQuery<AssetList>(`/assets?${query}`);
  const manage = access.data?.manage ?? false;
  const filtered = query.toString() !== '';
  const items = list.data?.items ?? [];
  const toggle = (id: string) =>
    setChosen((old) =>
      old.includes(id) ? old.filter((x) => x !== id) : [...old, id].slice(0, ASSET_LIMITS.ids),
    );

  async function downloadCsv() {
    setCsvError(false);
    try {
      const p = new URLSearchParams(query);
      p.set('locale', locale);
      const blob = await client.download(`/assets/export.csv?${p}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'assets.csv';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setCsvError(true);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex flex-wrap gap-2" aria-label={t('more')}>
          <ButtonLink variant="outline" href="/assets/summary" data-testid="assets-summary">
            <ChartPieIcon aria-hidden />
            {t('summary')}
          </ButtonLink>
          <ButtonLink variant="outline" href="/assets/problems" data-testid="assets-problems">
            <TriangleAlertIcon aria-hidden />
            {t('problems')}
          </ButtonLink>
          <ButtonLink variant="outline" href="/assets/service">
            <AlarmClockIcon aria-hidden />
            {t('service')}
          </ButtonLink>
          {manage && (
            <ButtonLink variant="outline" href="/assets/settings" data-testid="assets-settings">
              <Settings2Icon aria-hidden />
              {t('settings')}
            </ButtonLink>
          )}
        </nav>
        {manage && (
          <ButtonLink href="/assets/new" data-testid="new-asset">
            <PlusIcon aria-hidden />
            {t('newAsset')}
          </ButtonLink>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <TextField
          id="assets-q"
          label={t('search')}
          hint={t('searchHint')}
          value={q}
          onChange={(v) => {
            setQ(v);
            setChosen([]);
          }}
          type="search"
          inputMode="search"
          autoComplete="off"
          className="min-w-56 flex-1"
        />
        <SelectField
          id="assets-category"
          label={t('category')}
          value={filters.categoryId}
          onChange={filter('categoryId')}
          placeholder={t('all')}
          options={(categories.data ?? []).map((c) => ({
            value: c.id,
            label: displayName(c.nameBn, c.nameEn, locale),
          }))}
        />
        <SelectField
          id="assets-location"
          label={t('location')}
          value={filters.locationId}
          onChange={filter('locationId')}
          placeholder={t('all')}
          options={(locations.data ?? []).map((l) => ({
            value: l.id,
            label: displayName(l.nameBn, l.nameEn, locale),
          }))}
        />
        <SelectField
          id="assets-condition"
          label={t('condition')}
          value={filters.condition}
          onChange={filter('condition')}
          placeholder={t('all')}
          options={ASSET_CONDITIONS.map((c) => ({ value: c, label: tc(`condition.${c}`) }))}
        />
        <SelectField
          id="assets-status"
          label={t('status')}
          value={filters.status}
          onChange={filter('status')}
          placeholder={t('all')}
          options={ASSET_STATUSES.map((s) => ({ value: s, label: tc(`status.${s}`) }))}
        />
        <SelectField
          id="assets-custodian"
          label={t('custodian')}
          value={filters.custodianUserId}
          onChange={filter('custodianUserId')}
          placeholder={t('all')}
          options={(staff.data ?? []).map((p) => ({
            value: p.userId,
            label: (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || '—',
          }))}
        />
      </div>

      {list.data && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm" data-testid="assets-total">
            {list.data.truncated
              ? t('cut', {
                  shown: formatCount(items.length, locale),
                  total: formatCount(list.data.total, locale),
                })
              : t('count', { count: list.data.total, shown: formatCount(list.data.total, locale) })}
          </p>
          {manage && items.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <ButtonLink
                variant="outline"
                href={
                  chosen.length
                    ? labelsHref(chosen)
                    : filtered
                      ? `/assets/labels?${query}`
                      : '/assets/labels'
                }
                data-testid="assets-labels"
              >
                <QrCodeIcon aria-hidden />
                {chosen.length
                  ? t('labelsChosen', { count: formatCount(chosen.length, locale) })
                  : t('labels')}
              </ButtonLink>
              <Button variant="outline" onClick={() => void downloadCsv()} data-testid="assets-csv">
                <DownloadIcon aria-hidden />
                {t('csv')}
              </Button>
            </div>
          )}
        </div>
      )}
      {csvError && <AssetsNotice>{t('csvFailed')}</AssetsNotice>}
      {manage && list.data && list.data.total > ASSET_LIMITS.csvRows && (
        <p className="text-muted-foreground text-sm">
          {t('csvCut', { max: formatCount(ASSET_LIMITS.csvRows, locale) })}
        </p>
      )}

      {list.isError ? (
        <AssetsNotice>{describe(list.error)}</AssetsNotice>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {filtered ? t('noMatch') : manage ? t('emptyAdmin') : t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="asset-list">
          {items.map((a) => (
            <li
              key={a.id}
              className="bg-card flex items-start gap-3 rounded-xl border p-3 shadow-xs"
              data-testid="asset-row"
              data-tag={a.tagCode}
            >
              {manage && (
                <input
                  type="checkbox"
                  className="accent-primary mt-1 size-5 shrink-0"
                  checked={chosen.includes(a.id)}
                  onChange={() => toggle(a.id)}
                  aria-label={t('choose', { tag: formatIdentifier(a.tagCode) })}
                />
              )}
              <Link
                href={`/assets/${idPart(a.id)}`}
                className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-2 hover:underline-offset-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-sm font-medium" data-testid="asset-tag">
                      {formatIdentifier(a.tagCode)}
                    </span>
                    <span className="font-medium break-words">{a.name}</span>
                  </span>
                  <span className="text-muted-foreground text-sm break-words">
                    {[
                      named(a.category, locale),
                      named(a.location, locale),
                      personName(a.custodian, locale),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <ConditionPill condition={a.condition} />
                  <StatusPill status={a.status} />
                  <ServicePill on={a.nextServiceOn} today={list.data.today} />
                  <ProblemsPill count={a.openProblems} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
