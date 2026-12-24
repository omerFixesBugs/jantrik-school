'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  WEBSITE_PAGE_PATHS,
  formatCount,
  isPlainText,
  isWebsitePageKind,
  pickText,
  type BiText,
  type WebsiteGalleryView,
  type WebsitePageKind,
  type WebsitePageView,
} from '@jantrik/shared';
import { EyeIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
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
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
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
 * One page of the website (phase 2 item 8c): its name and its blocks, bn and en side by side. A
 * save sends the page's `updatedAt`; someone else's save in between is 409 STALE (reload).
 */
export default function WebsitePageEditor() {
  return (
    <PageGate page="website">
      <Editor />
    </PageGate>
  );
}

function Editor() {
  const t = useTranslations('website.editor');
  const tc = useTranslations('website.common');
  const params = useParams<{ kind: string }>();
  const kind = isWebsitePageKind(params.kind) ? params.kind : null;
  const page = useWebsiteQuery<WebsitePageView>(kind ? `/website/pages/${kind}` : null);
  const gallery = useWebsiteQuery<WebsiteGalleryView>('/website/gallery');
  const describe = useWebsiteError();
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      {!kind ? (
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
        <PageForm key={page.data.updatedAt} kind={kind} saved={page.data} gallery={gallery.data} />
      )}
    </div>
  );
}

function PageForm({
  kind,
  saved,
  gallery,
}: {
  kind: WebsitePageKind;
  saved: WebsitePageView;
  gallery: WebsiteGalleryView;
}) {
  const t = useTranslations('website.editor');
  const tc = useTranslations('website.common');
  const te = useTranslations('website.errors');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const [title, setTitle] = useState<BiText>(saved.title);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() => toDraft(saved.blocks));
  const [tried, setTried] = useState(false);
  const [stale, setStale] = useState(false);
  const [refused, setRefused] = useState<Set<number>>(new Set());
  const body = { title, blocks: draftBlocks(blocks), updatedAt: saved.updatedAt };
  const dirty =
    JSON.stringify([title, body.blocks]) !== JSON.stringify([saved.title, saved.blocks]);
  const pictureIds = new Set(gallery.pictures.map((p) => p.id));
  const problems = new Set([...(tried ? blockProblems(body.blocks, pictureIds) : []), ...refused]);
  // The page's size as one types, against its budget under the API's body limit (P8-x6).
  const size = pageSize(body.blocks);
  const titleOk =
    title.bn.trim().length > 0 &&
    [...title.bn.trim()].length <= WEBSITE_LIMITS.pageTitle &&
    [...title.en.trim()].length <= WEBSITE_LIMITS.pageTitle &&
    isPlainText(title.bn, false) &&
    isPlainText(title.en, false);
  const save = useMutation({
    mutationFn: () =>
      client.api<WebsitePageView>(`/website/pages/${kind}`, { method: 'PATCH', json: body }),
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
  const submit = () => {
    setTried(true);
    setRefused(new Set());
    if (size.over) {
      toast.error(t('pageTooBig'));
      return;
    }
    if (!titleOk || blockProblems(body.blocks, pictureIds).size > 0) {
      toast.error(te('checkForm'));
      return;
    }
    save.mutate();
  };
  const path = WEBSITE_PAGE_PATHS[kind];
  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold break-words">{pickText(title, locale).text}</h2>
        <ButtonLink
          variant="outline"
          href={`/website/preview${path ? `/${path}` : ''}`}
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
      <SectionCard id="website-page-title" title={t('titleSection')} hint={tc('englishHint')}>
        <BiField
          id="website-page-title-field"
          label={t('pageTitle')}
          value={title}
          onChange={setTitle}
          maxLength={WEBSITE_LIMITS.pageTitle}
          error={tried && !titleOk ? t('titleProblem', { max: WEBSITE_LIMITS.pageTitle }) : null}
        />
      </SectionCard>
      <SectionCard id="website-page-blocks" title={t('blocksTitle')} hint={t('blocksHint')}>
        {kind === 'ADMISSION' && (
          <p className="bg-muted rounded-md p-3 text-sm">{t('admissionNote')}</p>
        )}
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
      </div>
    </form>
  );
}
