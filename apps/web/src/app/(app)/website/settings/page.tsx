'use client';

import { useMutation } from '@tanstack/react-query';
import {
  THEME_PRESETS,
  WEBSITE_LIMITS,
  WEBSITE_SOCIAL_NETWORKS,
  WEBSITE_TEMPLATES,
  pickText,
  isPlainText,
  safeHref,
  toAsciiDigits,
  websiteEmailOk,
  type ThemePreset,
  type WebsiteMenuEntry,
  type WebsiteOwnPagesView,
  type WebsitePageSummary,
  type WebsiteSettingsBody,
  type WebsiteSettingsView,
  type WebsiteSocialNetwork,
  type WebsiteTemplate,
} from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  BackLink,
  TextArea,
  useWebsiteError,
  useWebsiteQuery,
  useWebsiteRefresh,
  websiteErrorCode,
} from '@/components/website/kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { moveItem } from '@/lib/website/blocks';

/**
 * The website's settings (phase 2 item 8c): the template (P2-8c.16), the colours (P2-8c.15), the
 * contact details over the profile's, the map link and the social links (P2-8c.18), the search
 * description, and the menu: the fixed pages and the institute's own, ordered together (P2-8c.14,
 * P2-8c.25). One form, saved whole with its `updatedAt`.
 */
export default function WebsiteSettingsPage() {
  return (
    <PageGate page="website">
      <Settings />
    </PageGate>
  );
}

function Settings() {
  const tc = useTranslations('website.common');
  const describe = useWebsiteError();
  const settings = useWebsiteQuery<WebsiteSettingsView>('/website/settings');
  const pages = useWebsiteQuery<WebsitePageSummary[]>('/website/pages');
  const own = useWebsiteQuery<WebsiteOwnPagesView>('/website/own-pages');
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/website" label={tc('back')} />
      {settings.error ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(settings.error)}</AlertDescription>
        </Alert>
      ) : !settings.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <SettingsForm
          key={`${settings.data.updatedAt ?? 'new'} ${settings.data.menu.length}`}
          saved={settings.data}
          pages={pages.data ?? []}
          ownPages={own.data?.pages ?? []}
        />
      )}
    </div>
  );
}

interface Form {
  template: WebsiteTemplate;
  themePreset: ThemePreset | '';
  addressBn: string;
  addressEn: string;
  phone: string;
  email: string;
  mapUrl: string;
  social: Record<WebsiteSocialNetwork, string>;
  searchDescriptionBn: string;
  searchDescriptionEn: string;
  menu: WebsiteMenuEntry[];
}

function toForm(s: WebsiteSettingsView): Form {
  const social = Object.fromEntries(WEBSITE_SOCIAL_NETWORKS.map((n) => [n, ''])) as Record<
    WebsiteSocialNetwork,
    string
  >;
  for (const l of s.social) social[l.network] = l.url;
  return {
    template: s.template,
    themePreset: s.themePreset ?? '',
    addressBn: s.addressBn ?? '',
    addressEn: s.addressEn ?? '',
    phone: s.phone ?? '',
    email: s.email ?? '',
    mapUrl: s.mapUrl ?? '',
    social,
    searchDescriptionBn: s.searchDescriptionBn ?? '',
    searchDescriptionEn: s.searchDescriptionEn ?? '',
    menu: s.menu,
  };
}

function toBody(f: Form, updatedAt: string | null): WebsiteSettingsBody {
  return {
    template: f.template,
    themePreset: f.themePreset || null,
    addressBn: f.addressBn || null,
    addressEn: f.addressEn || null,
    phone: f.phone || null,
    email: f.email || null,
    mapUrl: f.mapUrl.trim() || null,
    social: WEBSITE_SOCIAL_NETWORKS.filter((n) => f.social[n].trim()).map((network) => ({
      network,
      url: f.social[network].trim(),
    })),
    searchDescriptionBn: f.searchDescriptionBn || null,
    searchDescriptionEn: f.searchDescriptionEn || null,
    menu: f.menu,
    updatedAt,
  };
}

/*
 * The settings schema's rules for what the form marks, without zod in the browser (the API
 * checks again and answers 400).
 */
const phoneOk = (v: string | null | undefined) =>
  !v ||
  /^\+?\d{5,15}$/.test(
    toAsciiDigits(v)
      .trim()
      .replace(/[\s\-().]/g, ''),
  );
const emailOk = (v: string | null | undefined) => !v?.trim() || websiteEmailOk(v.trim());
const textsOk = (f: Form) =>
  [f.addressBn, f.addressEn].every((v) => isPlainText(v.replace(/\r\n?/g, '\n'), true)) &&
  [f.searchDescriptionBn, f.searchDescriptionEn].every((v) => isPlainText(v, false));

function SettingsForm({
  saved,
  pages,
  ownPages,
}: {
  saved: WebsiteSettingsView;
  pages: WebsitePageSummary[];
  ownPages: WebsiteOwnPagesView['pages'];
}) {
  const t = useTranslations('website.settings');
  const tc = useTranslations('website.common');
  const te = useTranslations('website.errors');
  const locale = useLocale() as Locale;
  const describe = useWebsiteError();
  const refresh = useWebsiteRefresh();
  const { client } = useAuth();
  const [form, setForm] = useState<Form>(() => toForm(saved));
  const [tried, setTried] = useState(false);
  const [stale, setStale] = useState(false);
  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((old) => ({ ...old, [key]: value }));
  const body = toBody(form, saved.updatedAt);
  const problem = {
    phone: phoneOk(body.phone) ? null : t('phoneProblem'),
    email: emailOk(body.email) ? null : t('emailProblem'),
    mapUrl: body.mapUrl && !safeHref(body.mapUrl) ? t('urlProblem') : null,
    social: Object.fromEntries(
      WEBSITE_SOCIAL_NETWORKS.map((n) => {
        const v = form.social[n].trim();
        const ok = !v || (safeHref(v) !== null && v.startsWith('https://'));
        return [n, ok ? null : t('httpsProblem')];
      }),
    ) as Record<WebsiteSocialNetwork, string | null>,
  };
  const save = useMutation({
    mutationFn: () =>
      client.api<WebsiteSettingsView>('/website/settings', { method: 'PUT', json: body }),
    onSuccess: () => {
      toast.success(t('saved'));
      refresh();
    },
    onError: (e) => {
      if (websiteErrorCode(e) === 'STALE') setStale(true);
      toast.error(describe(e));
    },
  });
  const profile = (value: string | null) =>
    value ? t('fromProfile', { value }) : t('profileEmpty');
  const pageName = (m: WebsiteMenuEntry) => {
    if (m.ownPageId) {
      const own = ownPages.find((x) => x.id === m.ownPageId);
      return own ? `${pickText(own.title, locale).text} (/p/${own.path})` : t('ownPage');
    }
    const p = pages.find((x) => x.kind === m.kind);
    return p
      ? pickText(p.title, locale).text
      : tc(`kinds.${m.kind as Exclude<typeof m.kind, 'OWN'>}`);
  };
  /** A menu entry's key: the fixed page's kind, or the own page's path (its id until known). */
  const entryKey = (m: WebsiteMenuEntry) =>
    m.ownPageId ? `p-${ownPages.find((x) => x.id === m.ownPageId)?.path ?? m.ownPageId}` : m.kind;
  const home = pages.find((p) => p.kind === 'HOME');
  const shown = (key: 'phone' | 'email' | 'mapUrl') => (tried ? problem[key] : null);
  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        const ok =
          textsOk(form) &&
          !problem.phone &&
          !problem.email &&
          !problem.mapUrl &&
          Object.values(problem.social).every((x) => x === null);
        if (!ok) {
          toast.error(te('checkForm'));
          return;
        }
        save.mutate();
      }}
    >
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
      <SectionCard id="website-template" title={t('templateTitle')} hint={t('templateHint')}>
        <SelectField
          id="website-template-field"
          label={t('template')}
          value={form.template}
          onChange={(v) => set('template', v as WebsiteTemplate)}
          options={WEBSITE_TEMPLATES.map((x) => ({ value: x, label: t(`templates.${x}`) }))}
          className="max-w-md"
        />
      </SectionCard>
      <SectionCard id="website-colours" title={t('colourTitle')} hint={t('colourHint')}>
        <SelectField
          id="website-colour-field"
          label={t('colour')}
          value={form.themePreset}
          onChange={(v) => set('themePreset', v as ThemePreset | '')}
          options={[
            { value: '', label: t('colourOwn') },
            ...THEME_PRESETS.map((p) => ({ value: p, label: t(`presets.${p}`) })),
          ]}
          className="max-w-md"
        />
      </SectionCard>
      <SectionCard id="website-contact" title={t('contactTitle')} hint={t('contactHint')}>
        <div className="grid gap-3 md:grid-cols-2">
          <TextArea
            id="website-address-bn"
            label={t('addressBn')}
            hint={profile(saved.profile.addressBn)}
            value={form.addressBn}
            onChange={(v) => set('addressBn', v)}
            maxLength={WEBSITE_LIMITS.address}
            rows={2}
            lang="bn"
          />
          <TextArea
            id="website-address-en"
            label={t('addressEn')}
            hint={profile(saved.profile.addressEn)}
            value={form.addressEn}
            onChange={(v) => set('addressEn', v)}
            maxLength={WEBSITE_LIMITS.address}
            rows={2}
            lang="en"
          />
          <TextField
            id="website-phone"
            label={t('phone')}
            hint={profile(saved.profile.phone)}
            value={form.phone}
            onChange={(v) => set('phone', v)}
            maxLength={WEBSITE_LIMITS.phone}
            error={shown('phone')}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            dir="ltr"
          />
          <TextField
            id="website-email"
            label={t('email')}
            hint={profile(saved.profile.email)}
            value={form.email}
            onChange={(v) => set('email', v)}
            maxLength={WEBSITE_LIMITS.email}
            error={shown('email')}
            type="email"
            inputMode="email"
            autoComplete="off"
            dir="ltr"
          />
          <TextField
            id="website-map"
            label={t('mapUrl')}
            hint={t('mapHint')}
            value={form.mapUrl}
            onChange={(v) => set('mapUrl', v)}
            maxLength={WEBSITE_LIMITS.url}
            error={shown('mapUrl')}
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder="https://"
            dir="ltr"
            className="md:col-span-2"
          />
        </div>
      </SectionCard>
      <SectionCard id="website-social" title={t('socialTitle')} hint={t('socialHint')}>
        <div className="grid gap-3 md:grid-cols-2">
          {WEBSITE_SOCIAL_NETWORKS.map((n) => (
            <TextField
              key={n}
              id={`website-social-${n}`}
              label={t(`networks.${n}`)}
              value={form.social[n]}
              onChange={(v) => set('social', { ...form.social, [n]: v })}
              maxLength={WEBSITE_LIMITS.url}
              error={tried ? problem.social[n] : null}
              type="url"
              inputMode="url"
              autoComplete="off"
              placeholder="https://"
              dir="ltr"
            />
          ))}
        </div>
      </SectionCard>
      <SectionCard id="website-search" title={t('searchTitle')} hint={t('searchHint')}>
        <div className="grid gap-3 md:grid-cols-2">
          <TextArea
            id="website-search-bn"
            label={t('searchBn')}
            value={form.searchDescriptionBn}
            onChange={(v) => set('searchDescriptionBn', v.replace(/\s*\n\s*/g, ' '))}
            maxLength={WEBSITE_LIMITS.searchDescription}
            rows={2}
            lang="bn"
          />
          <TextArea
            id="website-search-en"
            label={t('searchEn')}
            value={form.searchDescriptionEn}
            onChange={(v) => set('searchDescriptionEn', v.replace(/\s*\n\s*/g, ' '))}
            maxLength={WEBSITE_LIMITS.searchDescription}
            rows={2}
            lang="en"
          />
        </div>
      </SectionCard>
      <SectionCard id="website-menu" title={t('menuTitle')} hint={t('menuHint')}>
        <ol className="divide-y" data-testid="website-menu">
          <li className="text-muted-foreground flex min-h-12 items-center py-2">
            {home ? pickText(home.title, locale).text : tc('kinds.HOME')}
          </li>
          {form.menu.map((m, i) => (
            <li
              key={m.ownPageId ?? m.kind}
              className="flex flex-wrap items-center justify-between gap-3 py-2"
              data-testid={`website-menu-${entryKey(m)}`}
            >
              <ToggleField
                id={`website-menu-${entryKey(m)}-shown`}
                checked={m.inMenu}
                onChange={(inMenu) =>
                  set(
                    'menu',
                    form.menu.map((x, j) => (j === i ? { ...x, inMenu } : x)),
                  )
                }
                label={pageName(m)}
                hint={t('inMenu')}
              />
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('moveUp', { page: pageName(m) })}
                  disabled={i === 0}
                  onClick={() => set('menu', moveItem(form.menu, i, -1))}
                >
                  <ArrowUpIcon aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('moveDown', { page: pageName(m) })}
                  disabled={i === form.menu.length - 1}
                  onClick={() => set('menu', moveItem(form.menu, i, 1))}
                >
                  <ArrowDownIcon aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ol>
      </SectionCard>
      <div className="bg-background/95 sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-t px-1 py-3">
        <Button type="submit" disabled={save.isPending} data-testid="website-settings-save">
          {tc('save')}
        </Button>
      </div>
    </form>
  );
}
