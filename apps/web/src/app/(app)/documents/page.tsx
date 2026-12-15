'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  documentDataFor,
  formatCount,
  pageSize,
  type DocumentKind,
  type DocumentPresetItem,
  type DocumentTemplateItem,
} from '@jantrik/shared';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  PlusIcon,
  PrinterIcon,
  StarIcon,
  BookCheckIcon,
  FilesIcon,
  InboxIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { DocumentSide } from '@/components/documents/document-side';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { KIND_ORDER, PX_PER_MM, documentKeys, useDocumentError } from '@/lib/documents/api';
import { sampleCommon, samplePerson } from '@/lib/documents/sample-data';
import { useMeContext } from '@/lib/hooks';

/** Width of a preset's preview on its card, in CSS pixels. */
const PREVIEW_PX = 240;

/**
 * Documents (sprint 1 P8): the institute's templates by kind (main design, archive), the ready
 * designs for its type to start from, and the way to print ID cards. The designer arrives with
 * P8b; admit cards and marksheets show only with the exams module (the API leaves them out).
 */
export default function DocumentsPage() {
  const t = useTranslations('documents.home');
  const tc = useTranslations('documents.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { data: context } = useMeContext();
  const tenantId = session?.tenant?.id;
  const queryClient = useQueryClient();
  const explain = useDocumentError();
  const [archived, setArchived] = useState(false);

  const templates = useQuery({
    queryKey: documentKeys.templates(tenantId, 'all', archived),
    queryFn: () =>
      client.api<DocumentTemplateItem[]>(`/documents/templates?archived=${String(archived)}`),
  });
  const presets = useQuery({
    queryKey: documentKeys.presets(tenantId),
    queryFn: () => client.api<DocumentPresetItem[]>('/documents/presets'),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: documentKeys.all(tenantId) });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'default' | 'archive' | 'restore' }) =>
      client.api(`/documents/templates/${id}/${action}`, { method: 'POST' }),
    onSuccess: (_, { action }) => {
      toast.success(
        action === 'default'
          ? t('madeDefault')
          : action === 'archive'
            ? t('archivedDone')
            : t('restored'),
      );
      void refresh();
    },
    onError: (e) => toast.error(explain(e)),
  });
  const add = useMutation({
    mutationFn: (presetKey: string) =>
      client.api<DocumentTemplateItem>('/documents/templates', {
        method: 'POST',
        json: { presetKey },
      }),
    onSuccess: () => {
      toast.success(t('added'));
      setArchived(false);
      void refresh();
    },
    onError: (e) => toast.error(explain(e)),
  });

  const byKind = useMemo(() => {
    const groups = new Map<DocumentKind, DocumentTemplateItem[]>();
    for (const tpl of templates.data ?? []) {
      groups.set(tpl.kind, [...(groups.get(tpl.kind) ?? []), tpl]);
    }
    return KIND_ORDER.flatMap((k) => (groups.has(k) ? [[k, groups.get(k)!] as const] : []));
  }, [templates.data]);

  const name = (p: { nameBn: string; nameEn: string }) => (locale === 'bn' ? p.nameBn : p.nameEn);
  const meta = (x: {
    page: DocumentTemplateItem['page'];
    orientation: DocumentTemplateItem['orientation'];
    locale: Locale;
  }) =>
    [tc(`page.${x.page}`), tc(`orientation.${x.orientation}`), tc(`language.${x.locale}`)].join(
      ' · ',
    );

  return (
    <PageGate page="documents">
      <div className="flex flex-col gap-(--section-gap)">
        <SectionCard
          id="documents-templates"
          title={t('templates')}
          hint={t('templatesHint')}
          actions={
            <>
              <ButtonLink href="/documents/id-cards" data-testid="documents-print-id-cards">
                <PrinterIcon aria-hidden />
                {t('printIdCards')}
              </ButtonLink>
              <ButtonLink
                href="/documents/register"
                variant="outline"
                data-testid="documents-register-link"
              >
                <BookCheckIcon aria-hidden />
                {t('register')}
              </ButtonLink>
              <ButtonLink
                href="/documents/testimonials/batch"
                variant="outline"
                data-testid="documents-batch-testimonials"
              >
                <FilesIcon aria-hidden />
                {t('batchTestimonials')}
              </ButtonLink>
              <ButtonLink
                href="/documents/requests"
                variant="outline"
                data-testid="documents-requests-link"
              >
                <InboxIcon aria-hidden />
                {t('requests')}
              </ButtonLink>
              <Button
                variant="outline"
                onClick={() => setArchived((a) => !a)}
                aria-pressed={archived}
                data-testid="documents-archived-toggle"
              >
                <ArchiveIcon aria-hidden />
                {archived ? t('showLive') : t('showArchived')}
              </Button>
            </>
          }
        >
          {templates.isPending ? (
            <Skeleton className="h-24" />
          ) : templates.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{tc('loadError')}</AlertDescription>
            </Alert>
          ) : byKind.length === 0 ? (
            <div className="text-muted-foreground py-4 text-center">
              <p>{archived ? t('archivedEmpty') : t('empty')}</p>
              {!archived && <p className="text-sm">{t('emptyHint')}</p>}
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {byKind.map(([kind, list]) => (
                <div key={kind} className="flex flex-col gap-2">
                  <h4 className="text-muted-foreground text-sm font-semibold">
                    {tc(`kind.${kind}`)}
                  </h4>
                  <ul className="divide-y rounded-xl border" data-testid={`documents-kind-${kind}`}>
                    {list.map((tpl) => (
                      <li
                        key={tpl.id}
                        className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3"
                        data-testid="document-template-row"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="flex flex-wrap items-center gap-2 font-medium break-words">
                            {tpl.name}
                            {tpl.isDefault && (
                              <Badge variant="soft" data-testid="document-default">
                                <StarIcon aria-hidden />
                                {t('default')}
                              </Badge>
                            )}
                            {tpl.archived && <Badge variant="outline">{t('archived')}</Badge>}
                          </span>
                          <span className="text-muted-foreground text-sm">
                            {meta(tpl)} ·{' '}
                            {t('version', { version: formatCount(tpl.version, locale) })}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {!tpl.archived && !tpl.isDefault && (
                            <Button
                              variant="outline"
                              disabled={act.isPending}
                              onClick={() => act.mutate({ id: tpl.id, action: 'default' })}
                              data-testid="document-make-default"
                            >
                              <StarIcon aria-hidden />
                              {t('makeDefault')}
                            </Button>
                          )}
                          {tpl.archived ? (
                            <Button
                              variant="outline"
                              disabled={act.isPending}
                              onClick={() => act.mutate({ id: tpl.id, action: 'restore' })}
                            >
                              <ArchiveRestoreIcon aria-hidden />
                              {t('restore')}
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              disabled={act.isPending}
                              onClick={() => act.mutate({ id: tpl.id, action: 'archive' })}
                              data-testid="document-archive"
                            >
                              <ArchiveIcon aria-hidden />
                              {t('archive')}
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard id="documents-presets" title={t('presets')} hint={t('presetsHint')}>
          <p className="text-muted-foreground text-sm">{t('designerSoon')}</p>
          {presets.isPending ? (
            <Skeleton className="h-48" />
          ) : presets.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{tc('loadError')}</AlertDescription>
            </Alert>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="document-presets">
              {presets.data.map((p) => (
                <li
                  key={p.key}
                  className="bg-card flex flex-col gap-3 rounded-xl border p-3"
                  data-testid={`document-preset-${p.key}`}
                >
                  <PresetPreview
                    preset={p}
                    instituteName={context?.tenant.name ?? ''}
                    labels={context?.labels}
                    label={t('previewOf', { name: name(p) })}
                  />
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium break-words">{name(p)}</span>
                    <span className="text-muted-foreground text-sm">
                      {tc(`kind.${p.kind}`)} · {meta(p)} · {p.back ? t('twoSides') : t('oneSide')}
                    </span>
                    {(p.kind === 'TC' || p.kind === 'TESTIMONIAL') && (
                      <span className="text-warning text-sm">{t('draftWording')}</span>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    className="mt-auto self-start"
                    disabled={add.isPending}
                    onClick={() => add.mutate(p.key)}
                    data-testid="document-use-preset"
                  >
                    <PlusIcon aria-hidden />
                    {t('usePreset')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </PageGate>
  );
}

/** The preset's front drawn with a sample student, scaled to the card (decorative). */
function PresetPreview({
  preset,
  instituteName,
  labels,
  label,
}: {
  preset: DocumentPresetItem;
  instituteName: string;
  labels: Record<string, { bn: string; en: string }> | undefined;
  label: string;
}) {
  const size = pageSize(preset.page, preset.orientation);
  const zoom = PREVIEW_PX / ((size.w / 10) * PX_PER_MM);
  const data = useMemo(
    () => documentDataFor(sampleCommon(instituteName, labels), samplePerson()),
    [instituteName, labels],
  );
  return (
    <div
      role="img"
      aria-label={label}
      className="bg-muted flex justify-center overflow-hidden rounded-lg p-3"
    >
      <div aria-hidden="true" className="shadow-sm" style={{ zoom }}>
        <DocumentSide
          kind={preset.kind}
          layout={preset.front}
          page={preset.page}
          orientation={preset.orientation}
          data={data}
          locale={preset.locale}
          images={{}}
        />
      </div>
    </div>
  );
}
