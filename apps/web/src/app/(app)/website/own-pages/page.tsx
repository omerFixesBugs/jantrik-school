'use client';

import { useMutation } from '@tanstack/react-query';
import {
  WEBSITE_LIMITS,
  formatCount,
  isWebsiteOwnPagePath,
  pickText,
  type BiText,
  type CreateWebsiteOwnPageBody,
  type WebsiteOwnPageSummary,
  type WebsiteOwnPagesView,
  type WebsiteOwnPageView,
} from '@jantrik/shared';
import { ChevronRightIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog, FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  BackLink,
  BiField,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
} from '@/components/website/kit';
import { PathField, ownPagePath, ownPageTitleOk } from '@/components/website/own-page-fields';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';

/**
 * The institute's own pages (phase 2a, P2-8c.21, .24–.26): at most 10, each at /p/<path> with a
 * name and the same blocks as the fixed pages. A new page starts out of the menu; the settings'
 * menu shows it.
 */
export default function WebsiteOwnPagesPage() {
  return (
    <PageGate page="website">
      <OwnPages />
    </PageGate>
  );
}

function OwnPages() {
  const t = useTranslations('website.ownPages');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const own = useWebsiteQuery<WebsiteOwnPagesView>('/website/own-pages');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<WebsiteOwnPageSummary | null>(null);
  const pages = own.data?.pages ?? [];
  const max = own.data?.max ?? WEBSITE_LIMITS.ownPages;
  const remove = useMutation({
    mutationFn: (p: WebsiteOwnPageSummary) =>
      client.api<void>(`/website/own-pages/${idPart(p.id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('deleted'));
      setDeleting(null);
      refresh();
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      <div>
        <Button
          onClick={() => setCreating(true)}
          disabled={!own.data || pages.length >= max}
          data-testid="website-own-new"
        >
          <PlusIcon aria-hidden />
          {t('new')}
        </Button>
      </div>
      <SectionCard
        id="website-own-pages"
        title={t('count', {
          count: formatCount(pages.length, locale),
          max: formatCount(max, locale),
        })}
        hint={t('hint')}
      >
        {own.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(own.error)}
          </p>
        ) : !own.data ? (
          <Skeleton className="h-40" />
        ) : pages.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('empty')}</p>
        ) : (
          <ul className="divide-y">
            {pages.map((p) => {
              const title = pickText(p.title, locale).text;
              return (
                <li key={p.id} className="flex items-center gap-2" data-testid="website-own-page">
                  <Link
                    href={`/website/own-pages/${idPart(p.id)}`}
                    className="hover:bg-muted -mx-2 flex min-h-12 min-w-0 flex-1 items-center justify-between gap-3 rounded-md px-2 py-2"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium break-words">{title}</span>
                        {!p.inMenu && <Pill tone="warning">{t('hidden')}</Pill>}
                      </span>
                      <span className="text-muted-foreground text-sm break-all" dir="ltr">
                        /p/{p.path}
                      </span>
                    </span>
                    <ChevronRightIcon
                      aria-hidden
                      className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
                    />
                  </Link>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`${tc('delete')}: ${title}`}
                    onClick={() => setDeleting(p)}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <Link href="/website/settings" className="text-link w-fit text-sm underline">
          {t('openMenu')}
        </Link>
      </SectionCard>
      {creating && <NewPageDialog onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('deleteTitle')}
        body={t('deleteBody')}
        confirmLabel={tc('delete')}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </div>
  );
}

function NewPageDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('website.ownPages');
  const te = useTranslations('website.editor');
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const router = useRouter();
  const { client } = useAuth();
  const [path, setPath] = useState('');
  const [title, setTitle] = useState<BiText>({ bn: '', en: '' });
  const [tried, setTried] = useState(false);
  const pathOk = isWebsiteOwnPagePath(ownPagePath(path));
  const titleOk = ownPageTitleOk(title);
  const create = useMutation({
    mutationFn: () => {
      const body: CreateWebsiteOwnPageBody = {
        path: ownPagePath(path),
        title: { bn: title.bn.trim(), en: title.en.trim() },
      };
      return client.api<WebsiteOwnPageView>('/website/own-pages', { method: 'POST', json: body });
    },
    onSuccess: (page) => {
      toast.success(t('created'));
      refresh();
      router.push(`/website/own-pages/${idPart(page.id)}`);
    },
    onError: (e) => toast.error(describe(e)),
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('newTitle')}
      submitLabel={t('create')}
      pending={create.isPending}
      noValidate
      testId="website-own-dialog"
      onSubmit={() => {
        setTried(true);
        if (pathOk && titleOk) create.mutate();
      }}
    >
      <PathField value={path} onChange={setPath} error={tried && !pathOk} />
      <BiField
        id="website-own-title"
        label={t('title')}
        value={title}
        onChange={setTitle}
        maxLength={WEBSITE_LIMITS.pageTitle}
        error={tried && !titleOk ? te('titleProblem', { max: WEBSITE_LIMITS.pageTitle }) : null}
      />
    </FormDialog>
  );
}
