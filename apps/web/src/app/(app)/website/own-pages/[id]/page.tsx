'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  formatCount,
  isWebsiteOwnPagePath,
  pickText,
  type BiText,
  type UpdateWebsiteOwnPageBody,
  type WebsiteGalleryView,
  type WebsiteOwnPageView,
} from '@jantrik/shared';
import { EyeIcon, Trash2Icon } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BlockList } from '@/components/website/block-editor';
import {
  BackLink,
  BiField,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
  websiteErrorCode,
} from '@/components/website/kit';
import { PathField, ownPagePath, ownPageTitleOk } from '@/components/website/own-page-fields';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { cn } from '@/lib/utils';
import {
  blockProblems,
  draftBlocks,
  kilobytes,
  pageSize,
  pageTooBigError,
  problemsFromError,
  toDraft,
  type DraftBlock,
} from '@/lib/website/blocks';

/**
 * One of the institute's own pages (phase 2a, P2-8c.21, .26): its address under /p/, its name
 * and its blocks, the same editor as the fixed pages. A save sends the page's `updatedAt`;
 * someone else's save in between is 409 STALE (reload).
 */
export default function WebsiteOwnPageEditor() {
  return (
    <PageGate page="website">
      <Editor />
    </PageGate>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Editor() {
  const t = useTranslations('website.editor');
  const to = useTranslations('website.ownPages');
  const params = useParams<{ id: string }>();
  const id = UUID.test(params.id) ? params.id : null;
  const page = useWebsiteQuery<WebsiteOwnPageView>(id ? `/website/own-pages/${idPart(id)}` : null);
  const gallery = useWebsiteQuery<WebsiteGalleryView>('/website/gallery');
  const describe = useWebsiteError();
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website/own-pages" label={to('back')} />
      {!id ? (
        <Alert>
          <AlertDescription>{t('notFoundPage')}</AlertDescription>
        </Alert>
      ) : page.error ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(page.error)}</AlertDescription>
        </Alert>
      ) : !page.data || !gallery.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <PageForm key={page.data.updatedAt} saved={page.data} gallery={gallery.data} />
      )}
    </div>
  );
}

function PageForm({ saved, gallery }: { saved: WebsiteOwnPageView; gallery: WebsiteGalleryView }) {
  const t = useTranslations('website.editor');
  const to = useTranslations('website.ownPages');
  const tc = useTranslations('website.common');
  const te = useTranslations('website.errors');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const router = useRouter();
  const { client } = useAuth();
  const [path, setPath] = useState(saved.path);
  const [title, setTitle] = useState<BiText>(saved.title);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() => toDraft(saved.blocks));
  const [tried, setTried] = useState(false);
  const [stale, setStale] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [refused, setRefused] = useState<Set<number>>(new Set());
  const body: UpdateWebsiteOwnPageBody = {
    path: ownPagePath(path),
    title,
    blocks: draftBlocks(blocks),
    updatedAt: saved.updatedAt,
  };
  const dirty =
    JSON.stringify([body.path, title, body.blocks]) !==
    JSON.stringify([saved.path, saved.title, saved.blocks]);
  const pictureIds = new Set(gallery.pictures.map((p) => p.id));
  const problems = new Set([
    ...(tried ? blockProblems(draftBlocks(blocks), pictureIds) : []),
    ...refused,
  ]);
  const size = pageSize(draftBlocks(blocks));
  const pathOk = isWebsiteOwnPagePath(ownPagePath(path));
  const titleOk = ownPageTitleOk(title);
  const save = useMutation({
    mutationFn: () =>
      client.api<WebsiteOwnPageView>(`/website/own-pages/${idPart(saved.id)}`, {
        method: 'PATCH',
        json: body,
      }),
    onSuccess: () => {
      toast.success(tc('saved'));
      refresh();
    },
    onError: (e) => {
      if (websiteErrorCode(e) === 'STALE') setStale(true);
      setRefused(problemsFromError(e));
      toast.error(pageTooBigError(e) ? t('pageTooBig') : describe(e));
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      client.api<void>(`/website/own-pages/${idPart(saved.id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(to('deleted'));
      refresh();
      router.push('/website/own-pages');
    },
    onError: (e) => toast.error(describe(e)),
  });
  const submit = () => {
    setTried(true);
    setRefused(new Set());
    if (size.over) {
      toast.error(t('pageTooBig'));
      return;
    }
    if (!pathOk || !titleOk || blockProblems(draftBlocks(blocks), pictureIds).size > 0) {
      toast.error(te('checkForm'));
      return;
    }
    save.mutate();
  };
  return (
    <>
      <form
        className="flex flex-col gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold break-words">
              {pickText(saved.title, locale).text}
            </h2>
            {!saved.inMenu && <Pill tone="warning">{to('hidden')}</Pill>}
          </div>
          <ButtonLink
            variant="outline"
            href={`/website/preview/p/${saved.path}`}
            data-testid="website-page-preview"
          >
            <EyeIcon aria-hidden />
            {tc('preview')}
          </ButtonLink>
        </div>
        {stale && (
          <Alert variant="destructive" data-testid="website-stale">
            <AlertDescription className="flex flex-col items-start gap-2">
              {te('STALE')}
              <Button type="button" size="sm" variant="outline" onClick={refresh}>
                {tc('reload')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <SectionCard id="website-own-address" title={to('pathSection')} hint={tc('englishHint')}>
          <PathField value={path} onChange={setPath} error={tried && !pathOk} />
          <BiField
            id="website-page-title-field"
            label={to('title')}
            value={title}
            onChange={setTitle}
            maxLength={WEBSITE_LIMITS.pageTitle}
            error={tried && !titleOk ? t('titleProblem', { max: WEBSITE_LIMITS.pageTitle }) : null}
          />
        </SectionCard>
        <SectionCard id="website-page-blocks" title={t('blocksTitle')} hint={t('blocksHint')}>
          <BlockList
            blocks={blocks}
            onChange={setBlocks}
            pictures={gallery.pictures}
            problems={problems}
          />
          <p
            className={cn(
              'text-sm',
              size.over ? 'text-destructive' : size.near ? 'text-warning' : 'text-muted-foreground',
            )}
            role={size.over ? 'alert' : undefined}
            data-testid="website-page-size"
          >
            {t('pageSize', {
              kb: formatCount(kilobytes(size.bytes), locale),
              max: formatCount(kilobytes(size.max), locale),
            })}
            {size.over ? ` ${t('pageTooBig')}` : size.near ? ` ${t('pageNear')}` : ''}
          </p>
        </SectionCard>
        <div className="bg-background/95 sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-t px-1 py-3">
          <Button type="submit" disabled={save.isPending} data-testid="website-page-save">
            {tc('save')}
          </Button>
          {dirty && (
            <span className="text-muted-foreground text-sm" data-testid="website-unsaved">
              {t('unsaved')}
            </span>
          )}
          <Button
            type="button"
            variant="ghost"
            className="text-destructive ms-auto"
            onClick={() => setDeleting(true)}
            data-testid="website-own-delete"
          >
            <Trash2Icon aria-hidden />
            {to('delete')}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={to('deleteTitle')}
        body={to('deleteBody')}
        confirmLabel={tc('delete')}
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}
