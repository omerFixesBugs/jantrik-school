'use client';

import {
  formatCount,
  pickText,
  type WebsiteGalleryView,
  type WebsiteOwnPagesView,
  type WebsitePageSummary,
  type WebsitePeopleView,
  type WebsitePostView,
} from '@jantrik/shared';
import { ChevronRightIcon, EyeIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  NotPublicNotice,
  PartCard,
  useWebsiteError,
  useWebsiteQuery,
} from '@/components/website/kit';
import { PublishingCard } from '@/components/website/publishing-card';
import type { Locale } from '@/i18n/config';

/**
 * The website builder's overview (phase 2 item 8c, OWNER/ADMIN): its pages, people and own pages
 * (phase 2a), notices, gallery and settings, the preview, publishing (phase 2b: the OWNER's), and
 * in words that there is no public address yet (going public is phase 3).
 */
export default function WebsitePage() {
  return (
    <PageGate page="website">
      <Overview />
    </PageGate>
  );
}

function Overview() {
  const t = useTranslations('website.overview');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const pages = useWebsiteQuery<WebsitePageSummary[]>('/website/pages');
  const posts = useWebsiteQuery<WebsitePostView[]>('/website/posts');
  const gallery = useWebsiteQuery<WebsiteGalleryView>('/website/gallery');
  const people = useWebsiteQuery<WebsitePeopleView>('/website/people');
  const own = useWebsiteQuery<WebsiteOwnPagesView>('/website/own-pages');
  const count = (n: number | undefined) =>
    n === undefined ? '' : t('count', { count: formatCount(n, locale) });
  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground max-w-3xl">{t('intro')}</p>
      <NotPublicNotice />
      <div>
        <ButtonLink href="/website/preview" data-testid="website-open-preview">
          <EyeIcon aria-hidden />
          {t('openPreview')}
        </ButtonLink>
      </div>
      <PublishingCard />
      <SectionCard id="website-pages" title={t('pagesTitle')} hint={t('pagesHint')}>
        {pages.error ? (
          <p className="text-destructive text-sm" role="alert">
            {describe(pages.error)}
          </p>
        ) : !pages.data ? (
          <Skeleton className="h-60" />
        ) : (
          <ul className="divide-y">
            {pages.data.map((p) => (
              <li key={p.kind}>
                <Link
                  href={`/website/pages/${p.kind}`}
                  className="hover:bg-muted -mx-2 flex min-h-12 items-center justify-between gap-3 rounded-md px-2 py-2"
                  data-testid={`website-page-${p.kind}`}
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-medium break-words">
                      {pickText(p.title, locale).text}
                    </span>
                    <Pill tone={p.edited ? 'accent' : 'neutral'}>
                      {p.edited ? t('edited') : t('starter')}
                    </Pill>
                    {!p.inMenu && <Pill tone="warning">{t('hidden')}</Pill>}
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0 rtl:rotate-180"
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <PartCard
          href="/website/people"
          title={t('peopleTitle')}
          hint={t('peopleHint')}
          testId="website-people-card"
        >
          <span className="text-2xl font-semibold tabular-nums">
            {count(people.data?.people.length)}
          </span>
        </PartCard>
        <PartCard
          href="/website/own-pages"
          title={t('ownTitle')}
          hint={t('ownHint')}
          testId="website-own-pages-card"
        >
          <span className="text-2xl font-semibold tabular-nums">
            {count(own.data?.pages.length)}
          </span>
        </PartCard>
        <PartCard
          href="/website/posts"
          title={t('postsTitle')}
          hint={t('postsHint')}
          testId="website-posts-card"
        >
          <span className="text-2xl font-semibold tabular-nums">{count(posts.data?.length)}</span>
        </PartCard>
        <PartCard
          href="/website/gallery"
          title={t('galleryTitle')}
          hint={t('galleryHint')}
          testId="website-gallery-card"
        >
          <span className="text-2xl font-semibold tabular-nums">
            {count(gallery.data?.pictures.length)}
          </span>
        </PartCard>
        <PartCard
          href="/website/settings"
          title={t('settingsTitle')}
          hint={t('settingsHint')}
          testId="website-settings-card"
        />
      </div>
    </div>
  );
}
