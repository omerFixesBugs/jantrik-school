'use client';

import {
  accentOverrideVars,
  formatCount,
  formatDate,
  isHex,
  themeSlug,
  websitePageForPath,
  type WebsitePublishedView,
  type WebsiteSnapshot,
  type WebsiteSnapshotPicture,
} from '@jantrik/shared';
import { PencilIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { createContext, Suspense, useContext, type CSSProperties, type ReactNode } from 'react';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BackLink, useWebsiteError, useWebsiteQuery } from '@/components/website/kit';
import { SiteView, type SiteLang, type SiteParts } from '@/components/website/site/site-view';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuthedImage } from '@/lib/authed-image';
import { idPart } from '@/lib/documents/ids';
import { useTheme } from '@/lib/theme';
import { previewVersion, type PreviewVersion } from '@/lib/website/publishing';

/**
 * The website as it will look (phase 2 item 8c), behind the login: the draft's snapshot drawn by
 * the site renderer, at 390 px or the full width, in Bangla or English (`?view=phone`,
 * `?lang=en`), or the latest published version (`?version=published`, phase 2b) by the same
 * renderer. Its links stay in the preview; its colours are the site's (P2-8c.15), in the app's
 * own light or dark. Nothing here is public (phase 3).
 */
export default function WebsitePreviewPage() {
  return (
    <PageGate page="website">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <Preview />
      </Suspense>
    </PageGate>
  );
}

type View = 'wide' | 'phone';

const query = (lang: SiteLang, view: View, version: PreviewVersion) => {
  const p = new URLSearchParams();
  if (lang === 'en') p.set('lang', 'en');
  if (view === 'phone') p.set('view', 'phone');
  if (version === 'published') p.set('version', 'published');
  const s = p.toString();
  return s ? `?${s}` : '';
};

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

function Preview() {
  const t = useTranslations('website.preview');
  const tc = useTranslations('website.common');
  const locale = useLocale() as Locale;
  const params = useParams<{ path?: string[] }>();
  const search = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const { mode } = useTheme();
  const describe = useWebsiteError();
  const version = previewVersion(search.get('version'));
  const draft = useWebsiteQuery<WebsiteSnapshot>(version === 'draft' ? '/website/preview' : null);
  const published = useWebsiteQuery<WebsitePublishedView>(
    version === 'published' ? '/website/publications/latest' : null,
  );
  const site = version === 'draft' ? draft : published;
  const data = version === 'draft' ? draft.data : published.data?.snapshot;
  // Never published: said in words, not as an error.
  const never =
    version === 'published' &&
    published.error instanceof ApiError &&
    published.error.status === 404;
  const path = (params.path ?? []).map(decode);
  const lang: SiteLang = search.get('lang') === 'en' ? 'en' : 'bn';
  const view: View = search.get('view') === 'phone' ? 'phone' : 'wide';
  const at = websitePageForPath(path);
  // The draft's page shown (not a notice), for "edit this page": a fixed page by its kind, an own
  // page by its id.
  const shown =
    version === 'draft' && at && !at.postId
      ? data?.pages.find((p) => p.path === at.path)
      : undefined;
  const editHref = !shown
    ? null
    : shown.kind === 'OWN'
      ? shown.id && `/website/own-pages/${idPart(shown.id)}`
      : `/website/pages/${shown.kind}`;
  const go = (l: SiteLang, v: View, ver: PreviewVersion) =>
    router.replace(`${pathname}${query(l, v, ver)}`, { scroll: false });
  const parts: SiteParts = {
    href: (p) => `/website/preview${p ? `/${p}` : ''}${query(lang, view, version)}`,
    otherLanguageHref: `${pathname}${query(lang === 'bn' ? 'en' : 'bn', view, version)}`,
    Link,
    Picture: PreviewPicture,
    Logo: PreviewLogo,
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink href="/website" label={tc('back')} />
        {editHref && (
          <ButtonLink variant="outline" href={editHref} data-testid="website-preview-edit">
            <PencilIcon aria-hidden />
            {t('edit')}
          </ButtonLink>
        )}
      </div>
      <Alert data-testid="website-not-public">
        <AlertDescription>
          {version === 'draft' || !published.data
            ? t('notice')
            : t(published.data.offline ? 'offlineNotice' : 'publishedNotice', {
                seq: formatCount(published.data.seq, locale),
                date: formatDate(published.data.at, locale),
              })}
        </AlertDescription>
      </Alert>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl
          value={version}
          onChange={(ver) => go(lang, view, ver)}
          options={[
            { value: 'draft', label: t('draft') },
            { value: 'published', label: t('published') },
          ]}
          label={t('version')}
          testId="website-preview-version"
        />
        <SegmentedControl
          value={view}
          onChange={(v) => go(lang, v, version)}
          options={[
            { value: 'phone', label: t('phone') },
            { value: 'wide', label: t('desktop') },
          ]}
          label={t('view')}
          testId="website-preview-view"
        />
        <SegmentedControl
          value={lang}
          onChange={(l) => go(l, view, version)}
          options={[
            { value: 'bn', label: 'বাংলা' },
            { value: 'en', label: 'English' },
          ]}
          label={t('language')}
          testId="website-preview-lang"
        />
      </div>
      {never ? (
        <Alert data-testid="website-never-published">
          <AlertDescription>{t('neverPublished')}</AlertDescription>
        </Alert>
      ) : site.error ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(site.error)}</AlertDescription>
        </Alert>
      ) : !data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div
          className={view === 'phone' ? 'mx-auto w-full max-w-[390px]' : 'w-full'}
          data-testid="website-frame"
          data-view={view}
          data-version={version}
        >
          <SiteTheme site={data} mode={mode}>
            <LogoContext.Provider value={data.institute.logo?.id ?? null}>
              <SiteView site={data} path={path} lang={lang} parts={parts} />
            </LogoContext.Provider>
          </SiteTheme>
        </div>
      )}
    </div>
  );
}

/**
 * The site's colours inside the app (P2-8c.15): its preset's variables on this box (the theme's
 * rules match any element carrying data-theme and data-mode), and the institute's accent over
 * them, each variable a #rrggbb value (as accentCss lets through), never a stylesheet.
 */
function SiteTheme({
  site,
  mode,
  children,
}: {
  site: WebsiteSnapshot;
  mode: 'light' | 'dark';
  children: ReactNode;
}) {
  const { preset, accent } = site.theme;
  const vars = accent && isHex(accent) ? accentOverrideVars(accent, preset) : null;
  const style: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars?.[mode] ?? {})) {
    if (/^[a-z0-9-]+$/.test(k) && /^#[0-9a-f]{6}$/.test(v)) style[`--${k}`] = v;
  }
  return (
    <div
      data-theme={themeSlug(preset)}
      data-mode={mode}
      style={style as CSSProperties}
      className="overflow-hidden rounded-xl border shadow-sm"
    >
      {children}
    </div>
  );
}

const LogoContext = createContext<string | null>(null);

function PreviewLogo({ className }: { className?: string }) {
  const version = useContext(LogoContext);
  const url = useAuthedImage(version ? '/institute/profile/logo' : null, version);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className={className} />
  ) : (
    <span aria-hidden className={className} />
  );
}

/** A gallery picture through the OWNER/ADMIN image route (P2-8c.20); its box holds its shape. */
function PreviewPicture({
  picture,
  alt,
  className,
}: {
  picture: WebsiteSnapshotPicture;
  alt: string;
  className?: string;
}) {
  const url = useAuthedImage(`/website/gallery/${idPart(picture.id)}/image`, picture.fileId);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={alt}
      width={picture.width}
      height={picture.height}
      loading="lazy"
      decoding="async"
      className={className}
    />
  ) : (
    // Until it comes: a box of its shape (a row's pictures keep the row's own shape).
    <div
      role="img"
      aria-label={alt}
      className={className}
      style={
        className?.includes('aspect-')
          ? undefined
          : { aspectRatio: `${picture.width} / ${picture.height}` }
      }
    />
  );
}
