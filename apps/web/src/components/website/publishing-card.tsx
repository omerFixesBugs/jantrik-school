'use client';

import { useMutation } from '@tanstack/react-query';
import {
  formatCount,
  formatDate,
  formatTime,
  type WebsitePublicationBy,
  type WebsitePublicationsPage,
  type WebsitePublishingView,
} from '@jantrik/shared';
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  EyeIcon,
  PencilLineIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
  websiteErrorCode,
} from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { onDemand } from '@/lib/on-demand';
import { cn } from '@/lib/utils';
import {
  canTakeOffline,
  megabytes,
  offersTakeOffline,
  publishBlock,
  publishingSummary,
  sizeLevel,
} from '@/lib/website/publishing';

const STATE_TONE: Record<WebsitePublishingView['state'], PillTone> = {
  NEVER: 'neutral',
  PUBLISHED: 'success',
  OFFLINE: 'warning',
};
const STATE_ICON = {
  NEVER: CircleDashedIcon,
  PUBLISHED: CircleCheckIcon,
  OFFLINE: CirclePauseIcon,
} as const;

// The two confirms (the setup kit's dialog, with Radix Dialog) are their own part, loaded with
// plain import() on the first tap and ahead of it on pointer or focus (lib/on-demand.ts), so the
// overview stays light. If it cannot load, a toast says so and the next tap tries again.
const confirmPart = onDemand(() =>
  import('@/components/setup/setup-kit').then((m) => m.ConfirmDialog),
);

type Act =
  | { what: 'publish'; expectedSeq: number; expectedDraftHash: string }
  | { what: 'offline'; expectedSeq: number };

/**
 * The website's publishing (phase 2b, P2-8c.28 to .33) on the overview: the state in words, "the
 * draft has changes not yet published", the draft's size against 4 MB, Publish and Take offline
 * (the OWNER only, each with a confirm), the last few publications. An ADMIN sees the same and
 * "only the owner can publish", with no buttons. Publishing makes nothing public: the overview's
 * notice above says there is no public address yet.
 */
export function PublishingCard() {
  const t = useTranslations('website.publishing');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const { data: me } = useMeContext();
  const isOwner = me?.roles.includes('OWNER') ?? false;
  const view = useWebsiteQuery<WebsitePublishingView>('/website/publishing');
  const history = useWebsiteQuery<WebsitePublicationsPage>('/website/publications?pageSize=5');
  const [confirm, setConfirm] = useState<'publish' | 'offline' | null>(null);
  const act = useMutation({
    // Publish sends the draft's hash this page shows: an edit made since is 409 STALE, never
    // published unseen (P2-8c.28).
    mutationFn: ({ what, ...json }: Act) =>
      client.api<WebsitePublishingView>(
        what === 'publish' ? '/website/publish' : '/website/unpublish',
        { method: 'POST', json },
      ),
    onSuccess: (_, { what }) => {
      toast.success(t(what === 'publish' ? 'publishedToast' : 'offlineToast'));
      setConfirm(null);
      refresh();
    },
    onError: (e) => {
      toast.error(websiteErrorCode(e) === 'STALE' ? t('stale') : describe(e));
      setConfirm(null);
      refresh();
    },
  });
  const ask = (what: 'publish' | 'offline') =>
    void confirmPart.load().then(
      () => setConfirm(what),
      () => toast.error(t('confirmFailed')),
    );
  const Confirm = confirmPart.value;

  const who = (by: WebsitePublicationBy | null) =>
    by ? displayUserName(by, locale) : t('someone');
  const when = (at: string) => ({ date: formatDate(at, locale), time: formatTime(at, locale) });

  if (view.error) {
    return (
      <SectionCard id="website-publishing" title={t('title')} hint={t('hint')}>
        <p className="text-destructive text-sm" role="alert">
          {describe(view.error)}
        </p>
      </SectionCard>
    );
  }
  // Until the roles are known, no buttons and no "only the owner" (an owner never sees it flash).
  if (!view.data || !me) {
    return (
      <SectionCard id="website-publishing" title={t('title')} hint={t('hint')}>
        <Skeleton className="h-40" />
      </SectionCard>
    );
  }
  const v = view.data;
  const summary = publishingSummary(v);
  const block = publishBlock(v, isOwner);
  const size = sizeLevel(v.draftBytes, v.maxBytes);
  const Icon = STATE_ICON[v.state];
  const body =
    v.state === 'PUBLISHED' && v.published
      ? t('publishedBody', {
          seq: formatCount(v.published.seq, locale),
          name: who(v.published.by),
          ...when(v.published.at),
        })
      : v.state === 'OFFLINE' && v.offline
        ? t('offlineBody', { name: who(v.offline.by), ...when(v.offline.at) })
        : t('neverBody');
  const blockText =
    block === 'nothing'
      ? t('nothing')
      : block === 'todayFull'
        ? t('todayFull', { max: formatCount(v.maxPerDay, locale) })
        : null;

  return (
    <SectionCard id="website-publishing" title={t('title')} hint={t('hint')}>
      <div
        className="flex flex-col gap-2"
        data-testid="website-publishing-state"
        data-state={v.state}
      >
        <span className="w-fit" data-testid="website-publishing-pill">
          <Pill tone={STATE_TONE[v.state]}>
            <Icon aria-hidden className="size-3.5" />
            {t(`states.${v.state}`)}
          </Pill>
        </span>
        <p className="text-sm">{body}</p>
        {summary.changed && (
          <p
            className="text-info flex items-start gap-1.5 text-sm font-medium"
            data-testid="website-draft-changed"
          >
            <PencilLineIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {t('changed')}
          </p>
        )}
        {v.state === 'OFFLINE' && v.published && (
          <p className="text-muted-foreground text-sm">
            {t('lastPublished', {
              seq: formatCount(v.published.seq, locale),
              date: formatDate(v.published.at, locale),
            })}
          </p>
        )}
        {v.state === 'PUBLISHED' && !summary.changed && (
          <p className="text-muted-foreground text-sm" data-testid="website-draft-same">
            {t('upToDate')}
          </p>
        )}
        <p
          className={cn(
            'text-sm',
            size === 'over'
              ? 'text-destructive'
              : size === 'near'
                ? 'text-warning'
                : 'text-muted-foreground',
          )}
          role={size === 'over' ? 'alert' : undefined}
          data-testid="website-publish-size"
        >
          {t('size', {
            size: formatCount(megabytes(v.draftBytes), locale),
            max: formatCount(megabytes(v.maxBytes), locale),
          })}
          {size === 'over' ? ` ${t('sizeOver')}` : size === 'near' ? ` ${t('sizeNear')}` : ''}
        </p>
      </div>

      {isOwner ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={() => ask('publish')}
              onPointerEnter={confirmPart.preload}
              onFocus={confirmPart.preload}
              disabled={block !== null || act.isPending}
              data-testid="website-publish"
            >
              {t('publish')}
            </Button>
            {offersTakeOffline(v, isOwner) && (
              <Button
                variant="outline"
                onClick={() => ask('offline')}
                onPointerEnter={confirmPart.preload}
                onFocus={confirmPart.preload}
                disabled={!canTakeOffline(v, isOwner) || act.isPending}
                data-testid="website-take-offline"
              >
                {t('takeOffline')}
              </Button>
            )}
            {v.published && (
              <ButtonLink variant="ghost" href="/website/preview?version=published">
                <EyeIcon aria-hidden />
                {t('seePublished')}
              </ButtonLink>
            )}
          </div>
          {blockText && <p className="text-muted-foreground text-sm">{blockText}</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-muted-foreground text-sm" data-testid="website-owner-only">
            {t('ownerOnly')}
          </p>
          {v.published && (
            <div>
              <ButtonLink variant="ghost" href="/website/preview?version=published">
                <EyeIcon aria-hidden />
                {t('seePublished')}
              </ButtonLink>
            </div>
          )}
        </div>
      )}

      {history.data && history.data.items.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-sm font-semibold">{t('historyTitle')}</h4>
          <ul className="divide-y" data-testid="website-publications">
            {history.data.items.map((e) => (
              <li key={e.seq} className="flex flex-col gap-0.5 py-2 text-sm">
                <span className="font-medium">
                  {e.action === 'PUBLISH'
                    ? t('entryPUBLISH', { seq: formatCount(e.seq, locale) })
                    : t('entryOFFLINE')}
                </span>
                <span className="text-muted-foreground">
                  {t('entryMeta', { name: who(e.by), ...when(e.at) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {Confirm && (
        <>
          <Confirm
            open={confirm === 'publish'}
            onOpenChange={(open) => !open && setConfirm(null)}
            title={t('publishTitle')}
            body={t('publishBody')}
            confirmLabel={t('publish')}
            destructive={false}
            pending={act.isPending}
            onConfirm={() =>
              act.mutate({
                what: 'publish',
                expectedSeq: v.latestSeq,
                expectedDraftHash: v.draftHash,
              })
            }
          />
          <Confirm
            open={confirm === 'offline'}
            onOpenChange={(open) => !open && setConfirm(null)}
            title={t('offlineTitle')}
            body={t('offlineConfirmBody')}
            confirmLabel={t('takeOffline')}
            pending={act.isPending}
            onConfirm={() => act.mutate({ what: 'offline', expectedSeq: v.latestSeq })}
          />
        </>
      )}
    </SectionCard>
  );
}
