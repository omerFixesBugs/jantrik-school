'use client';

import { useMutation } from '@tanstack/react-query';
import { ASSET_LIMITS, formatCount, normalizeAssetTag, type AssetCreated } from '@jantrik/shared';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, TextField } from '@/components/form-kit';
import { ActionBar } from '@/components/form-layout';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { AssetFields } from '@/components/assets/asset-fields';
import {
  AssetsNotice,
  useAssetsAccess,
  useAssetsError,
  useAssetsRefresh,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import {
  EMPTY_ASSET_FORM,
  assetBody,
  assetProblems,
  labelsHref,
  typedCount,
  type AssetForm,
} from '@/lib/assets';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

/**
 * New assets (OWNER/ADMIN, P2-6.3, P2-6.5): the details once and how many alike, each with its own
 * tag from the counter (their labels open next), or one asset with the tag of a label already on it.
 */
export default function NewAssetPage() {
  return (
    <PageGate page="assets">
      <NewAsset />
    </PageGate>
  );
}

function NewAsset() {
  const t = useTranslations('assets.form');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const describe = useAssetsError();
  const refresh = useAssetsRefresh();
  const { client } = useAuth();
  const access = useAssetsAccess();
  const [v, setV] = useState<AssetForm>(EMPTY_ASSET_FORM);
  const [mode, setMode] = useState<'auto' | 'typed'>('auto');
  const [count, setCount] = useState('1');
  const [tag, setTag] = useState('');
  const [touched, setTouched] = useState(false);
  const set = (key: keyof AssetForm) => (value: string) =>
    setV((old) => ({ ...old, [key]: value }));

  const create = useMutation({
    mutationFn: (extra: { count: number } | { tagCode: string }) =>
      client.api<AssetCreated>('/assets', { method: 'POST', json: { ...assetBody(v), ...extra } }),
    onSuccess: (made) => {
      refresh();
      toast.success(
        t('created', { count: made.assets.length, shown: formatCount(made.assets.length, locale) }),
      );
      const first = made.assets[0];
      if (made.assets.length === 1 && first) router.push(`/assets/${idPart(first.id)}`);
      else router.push(labelsHref(made.assets.map((a) => a.id)));
    },
    onError: (e) => toast.error(describe(e)),
  });

  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.manage) return <AssetsNotice>{t('adminOnly')}</AssetsNotice>;

  const problems = assetProblems(v, access.data.today);
  const n = typedCount(count);
  const typed = normalizeAssetTag(tag);
  const extraProblem =
    mode === 'auto'
      ? n !== null && n >= 1 && n <= ASSET_LIMITS.atOnce
        ? null
        : t('countRange', { max: formatCount(ASSET_LIMITS.atOnce, locale) })
      : typed === null
        ? t('tagRule')
        : null;
  const shown = touched ? problems : {};

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (Object.keys(problems).length > 0 || extraProblem) return;
        create.mutate(mode === 'auto' ? { count: n! } : { tagCode: typed! });
      }}
    >
      <SectionCard id="asset-details" title={t('newTitle')} hint={t('newHint')}>
        <AssetFields v={v} set={set} problems={shown} today={access.data.today} autoFocus />
      </SectionCard>
      <SectionCard id="asset-tags" title={t('tagsTitle')} hint={t('tagsHint')}>
        <SegmentedControl
          value={mode}
          onChange={setMode}
          label={t('tagsTitle')}
          options={[
            { value: 'auto', label: t('auto') },
            { value: 'typed', label: t('typed') },
          ]}
          testId="asset-tag-mode"
        />
        {mode === 'auto' ? (
          <TextField
            id="asset-count"
            label={t('count')}
            hint={t('countHint', { max: formatCount(ASSET_LIMITS.atOnce, locale) })}
            value={count}
            onChange={setCount}
            inputMode="numeric"
            error={touched ? extraProblem : null}
            className="max-w-48"
          />
        ) : (
          <TextField
            id="asset-typed-tag"
            label={t('tagCode')}
            hint={t('tagHint')}
            value={tag}
            onChange={setTag}
            error={touched ? extraProblem : null}
            maxLength={ASSET_LIMITS.tagCode + 4}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className="max-w-64 font-mono"
          />
        )}
      </SectionCard>
      <ActionBar>
        <ButtonLink variant="outline" href="/assets">
          {t('cancel')}
        </ButtonLink>
        <Button type="submit" disabled={create.isPending} data-testid="save-asset">
          {t('save')}
        </Button>
      </ActionBar>
    </form>
  );
}
