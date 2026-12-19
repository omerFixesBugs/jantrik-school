'use client';

import {
  ASSET_CONDITIONS,
  ASSET_LIMITS,
  ASSET_STATUSES,
  formatDate,
  type AssetListNameView,
  type AssetStaffOption,
  type IsoDate,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { SelectField, TextField } from '@/components/form-kit';
import { FormGrid } from '@/components/form-layout';
import {
  TextArea,
  useAssetCategories,
  useAssetCustodians,
  useAssetLocations,
} from '@/components/assets/kit';
import type { Locale } from '@/i18n/config';
import type { AssetForm, AssetFormProblem } from '@/lib/assets';
import { displayName } from '@/lib/names';

/**
 * A list's items to choose from: the ones turned on, and the one chosen now even when it was
 * turned off since (an edit never loses it), marked so.
 */
function listOptions(
  items: AssetListNameView[] | undefined,
  chosen: string,
  locale: Locale,
  off: string,
): { value: string; label: string }[] {
  return (items ?? [])
    .filter((i) => i.isActive || i.id === chosen)
    .map((i) => ({
      value: i.id,
      label: `${displayName(i.nameBn, i.nameEn, locale)}${i.isActive ? '' : ` (${off})`}`,
    }));
}

function staffOptions(
  staff: AssetStaffOption[] | undefined,
  chosen: { id: string; label: string } | null,
  locale: Locale,
): { value: string; label: string }[] {
  const out = (staff ?? []).map((s) => ({
    value: s.userId,
    label: (locale === 'bn' ? (s.nameBn ?? s.name) : s.name) || '—',
  }));
  // A custodian who has left stays shown on the edit (the API refuses them as a new choice).
  if (chosen && !out.some((o) => o.value === chosen.id))
    out.unshift({ value: chosen.id, label: chosen.label });
  return out;
}

/** The asset's fields (P2-6.3), for a new asset and its edit. `problems` from assetProblems. */
export function AssetFields({
  v,
  set,
  problems,
  today,
  custodian,
  autoFocus,
}: {
  v: AssetForm;
  set: (key: keyof AssetForm) => (value: string) => void;
  problems: Partial<Record<keyof AssetForm, AssetFormProblem>>;
  today: IsoDate;
  /** The custodian saved now (the edit), shown even if they left. */
  custodian?: { id: string; label: string } | null;
  autoFocus?: boolean;
}) {
  const t = useTranslations('assets.form');
  const tc = useTranslations('assets.common');
  const locale = useLocale() as Locale;
  const categories = useAssetCategories();
  const locations = useAssetLocations();
  const staff = useAssetCustodians();
  const L = ASSET_LIMITS;
  const day = (on: string) => formatDate(on, locale, 'medium');
  const problem = (key: keyof AssetForm) =>
    problems[key]
      ? t(`problem.${problems[key]}`, {
          from: day(problems[key] === 'acquiredRange' ? L.acquiredFrom : L.serviceFrom),
          to: day(L.serviceTo),
        })
      : null;
  return (
    <FormGrid>
      <TextField
        id="asset-name"
        label={t('name')}
        hint={t('nameHint')}
        value={v.name}
        onChange={set('name')}
        error={problem('name')}
        maxLength={L.name}
        required
        autoFocus={autoFocus}
        className="md:col-span-2"
      />
      <SelectField
        id="asset-category"
        label={t('category')}
        value={v.categoryId}
        onChange={set('categoryId')}
        placeholder={t('noCategory')}
        options={listOptions(categories.data, v.categoryId, locale, tc('off'))}
      />
      <SelectField
        id="asset-location"
        label={t('location')}
        value={v.locationId}
        onChange={set('locationId')}
        placeholder={t('noLocation')}
        options={listOptions(locations.data, v.locationId, locale, tc('off'))}
      />
      <SelectField
        id="asset-condition"
        label={t('condition')}
        value={v.condition}
        onChange={set('condition')}
        options={ASSET_CONDITIONS.map((c) => ({ value: c, label: tc(`condition.${c}`) }))}
      />
      <SelectField
        id="asset-status"
        label={t('status')}
        value={v.status}
        onChange={set('status')}
        options={ASSET_STATUSES.map((s) => ({ value: s, label: tc(`status.${s}`) }))}
      />
      <SelectField
        id="asset-custodian"
        label={t('custodian')}
        hint={t('custodianHint')}
        value={v.custodianUserId}
        onChange={set('custodianUserId')}
        placeholder={t('noCustodian')}
        options={staffOptions(staff.data, custodian ?? null, locale)}
      />
      <TextField
        id="asset-brand"
        label={t('brandModel')}
        value={v.brandModel}
        onChange={set('brandModel')}
        maxLength={L.brandModel}
      />
      <TextField
        id="asset-serial"
        label={t('serialNo')}
        hint={t('serialHint')}
        value={v.serialNo}
        onChange={set('serialNo')}
        error={problem('serialNo')}
        maxLength={L.serialNo}
        autoCapitalize="characters"
        spellCheck={false}
        className="font-mono"
      />
      <TextField
        id="asset-acquired"
        type="date"
        label={t('acquiredOn')}
        value={v.acquiredOn}
        onChange={set('acquiredOn')}
        error={problem('acquiredOn')}
        min={L.acquiredFrom}
        max={today}
      />
      <TextField
        id="asset-next-service"
        type="date"
        label={t('nextServiceOn')}
        hint={t('nextServiceHint')}
        value={v.nextServiceOn}
        onChange={set('nextServiceOn')}
        error={problem('nextServiceOn')}
        min={L.serviceFrom}
        max={L.serviceTo}
      />
      <TextArea
        id="asset-note"
        label={t('note')}
        value={v.note}
        onChange={set('note')}
        maxLength={L.note}
        className="md:col-span-2 xl:col-span-3"
      />
    </FormGrid>
  );
}
