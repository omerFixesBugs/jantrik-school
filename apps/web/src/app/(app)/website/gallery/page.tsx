'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  formatCount,
  pickText,
  type BiText,
  type WebsiteGalleryView,
  type WebsitePictureView,
} from '@jantrik/shared';
import { PencilIcon, ShieldAlertIcon, Trash2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, TextField } from '@/components/form-kit';
import { ChooseImageButton, imageForm } from '@/components/image-upload';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog, FormDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Thumb } from '@/components/website/block-editor';
import {
  BackLink,
  BiField,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
  websiteErrorCode,
} from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useImageErrorMessage } from '@/lib/authed-image';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { albumsOf, pictureNumbers } from '@/lib/website/blocks';

/**
 * The website's pictures (phase 2 item 8c, P2-8c.12): in albums, with captions, each a
 * WEBSITE_IMAGE file (WebP or JPEG within 1600 px and 250 KB), at most 300. Children's pictures
 * need their guardians' consent: the page says so above everything else (P2-8c.3). Deleting a
 * published picture says it leaves the published site at once (phase 2b, P2-8c.32).
 */
export default function WebsiteGalleryPage() {
  return (
    <PageGate page="website">
      <Gallery />
    </PageGate>
  );
}

function Gallery() {
  const t = useTranslations('website.gallery');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const imageError = useImageErrorMessage();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const gallery = useWebsiteQuery<WebsiteGalleryView>('/website/gallery');
  const [album, setAlbum] = useState<BiText>({ bn: '', en: '' });
  const [editing, setEditing] = useState<WebsitePictureView | null>(null);
  const [deleting, setDeleting] = useState<WebsitePictureView | null>(null);
  const pictures = gallery.data?.pictures ?? [];
  const max = gallery.data?.max ?? WEBSITE_LIMITS.pictures;
  // In the live publication: deleting it takes it off the published site at once (P2-8c.32).
  const deletingPublished = deleting !== null && gallery.data?.published.includes(deleting.id);
  const numbers = pictureNumbers(pictures);
  const upload = useMutation({
    mutationFn: (file: File) => {
      const q = new URLSearchParams({ albumBn: album.bn.trim() });
      if (album.en.trim()) q.set('albumEn', album.en.trim());
      return client.api<WebsitePictureView>(`/website/gallery?${q}`, {
        method: 'POST',
        body: imageForm(file),
      });
    },
    onSuccess: () => {
      toast.success(t('uploaded'));
      refresh();
    },
    onError: (e) =>
      toast.error(websiteErrorCode(e) === 'PICTURES_FULL' ? describe(e) : imageError(e)),
  });
  const remove = useMutation({
    mutationFn: (p: WebsitePictureView) =>
      client.api<void>(`/website/gallery/${idPart(p.id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('deleted'));
      setDeleting(null);
      refresh();
    },
    onError: (e) => toast.error(describe(e)),
  });
  const name = (p: WebsitePictureView) =>
    pickText(p.caption, locale).text.trim() ||
    t('picture', { album: pickText(p.album, locale).text, n: numbers.get(p.id) ?? 1 });
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      <Alert data-testid="website-consent">
        <ShieldAlertIcon aria-hidden />
        <AlertTitle>{t('consentTitle')}</AlertTitle>
        <AlertDescription>{t('consent')}</AlertDescription>
      </Alert>
      <SectionCard id="website-upload" title={t('uploadTitle')} hint={t('uploadHint')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            id="website-album-bn"
            label={t('albumBn')}
            hint={t('albumHint')}
            value={album.bn}
            onChange={(bn) => {
              const known = pictures.find((p) => p.album.bn === bn.trim());
              setAlbum({ bn, en: known ? known.album.en : album.en });
            }}
            maxLength={WEBSITE_LIMITS.album}
            list="website-albums"
            autoComplete="off"
            lang="bn"
          />
          <TextField
            id="website-album-en"
            label={t('albumEn')}
            value={album.en}
            onChange={(en) => setAlbum({ ...album, en })}
            maxLength={WEBSITE_LIMITS.album}
            autoComplete="off"
            lang="en"
          />
          <datalist id="website-albums">
            {albumsOf(pictures).map((a) => (
              <option key={a} value={a} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <ChooseImageButton
            opaque
            onChoose={(f) => upload.mutate(f)}
            onTooLarge={() => toast.error(imageError(new ApiError(413, undefined, 'Too large')))}
            disabled={upload.isPending || !album.bn.trim() || pictures.length >= max}
            testId="website-upload"
          >
            {t('choose')}
          </ChooseImageButton>
          {!album.bn.trim() && (
            <span className="text-muted-foreground text-sm">{t('needAlbum')}</span>
          )}
        </div>
      </SectionCard>
      <SectionCard
        id="website-pictures"
        title={t('count', {
          count: formatCount(pictures.length, locale),
          max: formatCount(max, locale),
        })}
        hint={tc('englishHint')}
      >
        {gallery.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(gallery.error)}
          </p>
        ) : !gallery.data ? (
          <Skeleton className="h-40" />
        ) : pictures.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('empty')}</p>
        ) : (
          <div className="flex flex-col gap-5">
            {albumsOf(pictures).map((a) => {
              const list = pictures.filter((p) => p.album.bn === a);
              return (
                <section key={a} className="flex flex-col gap-2">
                  <h4 className="font-semibold break-words">
                    {pickText(list[0]!.album, locale).text}
                  </h4>
                  <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                    {list.map((p) => (
                      <li key={p.id} className="flex flex-col gap-1" data-testid="website-picture">
                        <Thumb picture={p} className="aspect-[4/3] h-auto w-full" />
                        <span className="line-clamp-2 text-sm break-words">{name(p)}</span>
                        <div className="flex gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${tc('edit')}: ${name(p)}`}
                            onClick={() => setEditing(p)}
                          >
                            <PencilIcon aria-hidden />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${tc('delete')}: ${name(p)}`}
                            onClick={() => setDeleting(p)}
                          >
                            <Trash2Icon aria-hidden />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </SectionCard>
      {editing && (
        <PictureDialog key={editing.updatedAt} picture={editing} onClose={() => setEditing(null)} />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('deleteTitle')}
        body={deletingPublished ? `${t('deleteBody')} ${t('deletePublished')}` : t('deleteBody')}
        confirmLabel={tc('delete')}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </div>
  );
}

function PictureDialog({ picture, onClose }: { picture: WebsitePictureView; onClose: () => void }) {
  const t = useTranslations('website.gallery');
  const tc = useTranslations('website.common');
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const [album, setAlbum] = useState<BiText>(picture.album);
  const [caption, setCaption] = useState<BiText>(picture.caption);
  const [order, setOrder] = useState(String(picture.sortOrder));
  const [tried, setTried] = useState(false);
  const input = {
    album,
    caption,
    sortOrder: Number.parseInt(order, 10),
    updatedAt: picture.updatedAt,
  };
  const orderOk =
    Number.isInteger(input.sortOrder) && input.sortOrder >= 0 && input.sortOrder <= 10_000;
  const valid = /\S/u.test(album.bn) && orderOk;
  const save = useMutation({
    mutationFn: () =>
      client.api<WebsitePictureView>(`/website/gallery/${idPart(picture.id)}`, {
        method: 'PATCH',
        json: input,
      }),
    onSuccess: () => {
      toast.success(t('saved'));
      refresh();
      onClose();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('editTitle')}
      submitLabel={tc('save')}
      pending={save.isPending}
      noValidate
      testId="website-picture-dialog"
      onSubmit={() => {
        setTried(true);
        if (valid) save.mutate();
      }}
    >
      <Thumb picture={picture} className="aspect-[4/3] h-auto w-full max-w-sm" />
      <BiField
        id="website-picture-album"
        label={t('album')}
        value={album}
        onChange={setAlbum}
        maxLength={WEBSITE_LIMITS.album}
        error={tried && !valid && !album.bn.trim() ? t('needAlbum') : null}
      />
      <BiField
        id="website-picture-caption"
        label={t('caption')}
        value={caption}
        onChange={setCaption}
        maxLength={WEBSITE_LIMITS.caption}
      />
      <TextField
        id="website-picture-order"
        label={t('order')}
        hint={t('orderHint')}
        value={order}
        onChange={setOrder}
        type="number"
        inputMode="numeric"
        min={0}
        max={10_000}
        className="w-40"
        error={tried && !orderOk ? t('orderProblem') : null}
      />
    </FormDialog>
  );
}
