'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatTaka, type BazarEntryView, type BazarPhotoView } from '@jantrik/shared';
import { CameraIcon, ChevronLeftIcon, CircleXIcon, RotateCwIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  MemoThumb,
  memoPath,
  useBazarDate,
  useBazarError,
  useBazarLabels,
} from '@/components/boarding/bazar-kit';
import { BoardingTabs, FormError, useBoardingRoles } from '@/components/boarding/kit';
import { LoadError, StatusPill } from '@/components/fees/counter/kit';
import { ReasonDialog } from '@/components/fees/counter/reason-dialog';
import { SectionCard } from '@/components/form-kit';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useAuthedImage } from '@/lib/authed-image';
import { bazarKeys, bazarPersonName, canAddPhoto } from '@/lib/bazar';
import { randomId } from '@/lib/uuid';

export default function BazarEntryPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Entry />
      </div>
    </PageGate>
  );
}

/**
 * One bazar expense (build program item 8): what, how much, who, its memo photos; a photo added,
 * or the entry voided with a reason, by whoever may (BZ-9: OWNER/ADMIN inside the window, the
 * accountant who wrote it on that day). Nothing is edited or deleted.
 */
function Entry() {
  const t = useTranslations('boarding.bazar.entry');
  const tCommon = useTranslations('boarding.bazar.common');
  const tForm = useTranslations('boarding.bazar.form');
  const locale = useLocale() as Locale;
  const { id } = useParams<{ id: string }>();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = useBazarError();
  const labels = useBazarLabels();
  const dateText = useBazarDate();
  const { manages } = useBoardingRoles();
  const entry = useQuery({
    queryKey: bazarKeys.entry(session?.tenant?.id, id),
    queryFn: () => client.api<BazarEntryView>(`/boarding/bazar/entries/${id}`),
  });
  const [voiding, setVoiding] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  // The chosen photo and its request id, kept until it is stored (a retry sends it once).
  const pending = useRef<{ file: File; requestId: string } | null>(null);
  const [failed, setFailed] = useState(false);

  if (entry.isPending) return <Skeleton className="h-96 w-full max-w-xl" />;
  if (entry.isError) {
    const missing = entry.error instanceof ApiError && entry.error.status === 404;
    return (
      <LoadError
        message={
          missing ? tCommon('notFound') : `${tCommon('loadFailed')} ${describe(entry.error)}`
        }
        onRetry={missing ? undefined : () => void entry.refetch()}
      />
    );
  }
  const e = entry.data;
  const voided = e.status === 'VOID';

  const send = async () => {
    const photo = pending.current;
    if (!photo) return;
    setUploading(true);
    setPhotoError(null);
    setFailed(false);
    try {
      const view = await client.api<BazarEntryView>(
        `/boarding/bazar/entries/${e.id}/photos?requestId=${photo.requestId}`,
        { method: 'POST', body: imageForm(photo.file) },
      );
      pending.current = null;
      queryClient.setQueryData(bazarKeys.entry(session?.tenant?.id, e.id), view);
      await queryClient.invalidateQueries({ queryKey: ['boarding', 'bazar'] });
      toast.success(t('photoAdded'));
    } catch (err) {
      if (err instanceof NetworkError) setFailed(true);
      else pending.current = null;
      setPhotoError(describe(err));
    } finally {
      setUploading(false);
    }
  };

  const voidEntry = async (reason: string) => {
    const view = await client.api<BazarEntryView>(`/boarding/bazar/entries/${e.id}/void`, {
      method: 'POST',
      json: { reason },
    });
    queryClient.setQueryData(bazarKeys.entry(session?.tenant?.id, e.id), view);
    await queryClient.invalidateQueries({ queryKey: ['boarding', 'bazar'] });
    setVoiding(false);
    toast.success(t('voidDone'));
  };

  return (
    <div className="flex max-w-xl flex-col gap-(--gap)" data-testid="bazar-entry-page">
      <Link
        href={`/boarding/bazar?date=${e.spentOn}`}
        className="text-muted-foreground hover:text-foreground inline-flex min-h-11 w-fit items-center gap-1 text-sm"
      >
        <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
        {tCommon('back')}
      </Link>

      <SectionCard
        id="bazar-entry"
        title={t('title')}
        actions={
          voided ? (
            <StatusPill kind="void">{tCommon('voided')}</StatusPill>
          ) : e.canChange ? (
            <Button
              variant="outline"
              className="text-destructive min-h-11"
              onClick={() => setVoiding(true)}
              data-testid="bazar-void"
            >
              <CircleXIcon aria-hidden />
              {t('void')}
            </Button>
          ) : null
        }
      >
        <p className="flex flex-wrap items-baseline justify-between gap-3">
          <span className={voided ? 'line-through' : undefined}>{e.items}</span>
          <span className="text-2xl font-semibold tabular-nums" data-testid="bazar-entry-amount">
            {formatTaka(e.amountPaisa, locale)}
          </span>
        </p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <Row term={t('spentOn')}>{dateText(e.spentOn)}</Row>
          <Row term={tForm('category')}>{labels.category(e.category)}</Row>
          <Row term={tForm('method')}>
            {labels.method(e.method)}
            {e.reference && <span className="ms-2 font-mono">{e.reference}</span>}
          </Row>
          <Row term={tForm('buyer')}>{bazarPersonName(e.buyer, locale)}</Row>
          {e.shopName && <Row term={tForm('shop')}>{e.shopName}</Row>}
          {e.note && <Row term={tForm('note')}>{e.note}</Row>}
          <Row term={t('recordedBy')}>
            {t('recordedAt', {
              name: bazarPersonName(e.recordedBy, locale),
              date: dateText(e.recordedOn),
            })}
          </Row>
        </dl>
        {e.void && (
          <div
            className="border-destructive/40 bg-destructive/5 flex flex-col gap-1 rounded-md border p-3 text-sm"
            data-testid="bazar-void-note"
          >
            <span className="font-medium">
              {t('voidedBy', {
                name: bazarPersonName(e.void.by, locale),
                date: dateText(e.void.at),
              })}
            </span>
            <span className="break-words">{t('voidReason', { reason: e.void.reason })}</span>
          </div>
        )}
        {!voided && !e.canChange && (
          <p className="text-muted-foreground text-sm">
            {manages ? t('closed') : t('closedAccountant')}
          </p>
        )}
      </SectionCard>

      <SectionCard id="bazar-memos" title={tForm('photos')}>
        {e.photos.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noPhotos')}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="bazar-memos-list">
            {e.photos.map((p) => (
              <li key={p.id}>
                <MemoLink entryId={e.id} photo={p} label={tForm('photoAlt', { n: p.position })} />
              </li>
            ))}
          </ul>
        )}
        {canAddPhoto(e) && (
          <div className="flex flex-wrap gap-2">
            <ChooseImageButton
              opaque
              capture="environment"
              onChoose={(file) => {
                pending.current = { file, requestId: randomId() };
                void send();
              }}
              onTooLarge={() => toast.error(tForm('tooLarge'))}
              disabled={uploading}
              testId="bazar-add-photo"
            >
              <CameraIcon aria-hidden />
              {t('addPhoto')}
            </ChooseImageButton>
            <ChooseImageButton
              opaque
              onChoose={(file) => {
                pending.current = { file, requestId: randomId() };
                void send();
              }}
              onTooLarge={() => toast.error(tForm('tooLarge'))}
              disabled={uploading}
            >
              {tForm('choosePhoto')}
            </ChooseImageButton>
            {failed && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void send()}
                disabled={uploading}
                className="min-h-11"
              >
                <RotateCwIcon aria-hidden />
                {tForm('retryPhotos')}
              </Button>
            )}
          </div>
        )}
        <FormError error={photoError} />
      </SectionCard>

      <ReasonDialog
        open={voiding}
        onOpenChange={setVoiding}
        title={t('voidTitle')}
        description={t('voidHint')}
        confirmLabel={t('voidConfirm')}
        onConfirm={voidEntry}
        errorText={describe}
        testId="bazar-void-dialog"
        reasonTestId="bazar-void-reason"
        confirmTestId="bazar-void-confirm"
      />
    </div>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** A memo's thumbnail, opening the full photo (its object URL) in a new tab. */
function MemoLink({
  entryId,
  photo,
  label,
}: {
  entryId: string;
  photo: BazarPhotoView;
  label: string;
}) {
  const t = useTranslations('boarding.bazar.entry');
  const url = useAuthedImage(memoPath(entryId, photo.id), photo.fileId);
  const thumb = (
    <MemoThumb entryId={entryId} photo={photo} alt={label} className="aspect-[3/4] w-full" />
  );
  return url ? (
    <a href={url} target="_blank" rel="noopener" aria-label={`${label}: ${t('openPhoto')}`}>
      {thumb}
    </a>
  ) : (
    thumb
  );
}
