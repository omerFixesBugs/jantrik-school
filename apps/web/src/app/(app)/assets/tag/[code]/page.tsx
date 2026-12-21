'use client';

import { formatIdentifier, normalizeAssetTag, type AssetTagLookup } from '@jantrik/shared';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import {
  AssetsNotice,
  BackLink,
  assetErrorCode,
  useAssetsError,
  useAssetsQuery,
} from '@/components/assets/kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import { idPart } from '@/lib/documents/ids';

/**
 * A scanned label (P2-6.4): the QR holds `/assets/tag/<code>`, which opens the asset with that tag
 * in the signed-in institute. The address carries no institute and no secret: someone of another
 * institute, or a tag nobody here has, gets "not found".
 */
export default function AssetTagPage() {
  return (
    <PageGate page="assets">
      <TagGate />
    </PageGate>
  );
}

function decoded(raw: string | undefined): string {
  try {
    return decodeURIComponent(raw ?? '');
  } catch {
    return '';
  }
}

function TagGate() {
  const t = useTranslations('assets.tag');
  const tc = useTranslations('assets.common');
  const code = normalizeAssetTag(decoded(useParams<{ code: string }>().code));
  return code ? (
    <TagLookup code={code} />
  ) : (
    <div className="flex flex-col gap-4">
      <BackLink href="/assets" label={tc('back')} />
      <AssetsNotice>{t('badTag')}</AssetsNotice>
    </div>
  );
}

function TagLookup({ code }: { code: string }) {
  const t = useTranslations('assets.tag');
  const tc = useTranslations('assets.common');
  const router = useRouter();
  const describe = useAssetsError();
  const q = useAssetsQuery<AssetTagLookup>(`/assets/tag/${code}`);
  const found = q.data?.id ?? null;
  useEffect(() => {
    if (found) router.replace(`/assets/${idPart(found)}`);
  }, [found, router]);
  if (q.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink href="/assets" label={tc('back')} />
        <AssetsNotice>
          <span data-testid="tag-not-found">
            {assetErrorCode(q.error) === 'ASSET_NOT_FOUND'
              ? t('notHere', { tag: formatIdentifier(code) })
              : describe(q.error)}
          </span>
        </AssetsNotice>
      </div>
    );
  }
  return <Skeleton className="h-96 rounded-xl" />;
}
