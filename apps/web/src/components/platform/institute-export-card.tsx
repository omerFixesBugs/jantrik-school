'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, formatDate, type PlatformInstituteExport } from '@jantrik/shared';
import { FileArchiveIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Field, SectionCard } from '@/components/form-kit';
import { usePlatformError } from '@/components/platform/institute-kit';
import { FormDialog } from '@/components/setup/setup-kit';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { platformApi } from '@/lib/platform/platform-api';

const textareaClass =
  'min-h-24 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive dark:bg-input/30';

/**
 * The institute's full data export from the platform side (institute exit X1, docs/exit.md):
 * started only on the owner's written request (its reference is the reason), and delivered to
 * the owner's own settings page. The platform sees the status and size, never the file.
 */
export function InstituteExportCard({ tenantId }: { tenantId: string }) {
  const t = useTranslations('platformInstitutes');
  const locale = useLocale() as Locale;
  const explain = usePlatformError();
  const queryClient = useQueryClient();
  const key = ['platform-institute-exports', tenantId];
  const exportsQ = useQuery({
    queryKey: key,
    queryFn: () =>
      platformApi<PlatformInstituteExport[]>(`/platform/institutes/${tenantId}/exports`),
  });
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const request = useMutation({
    mutationFn: (why: string) =>
      platformApi<PlatformInstituteExport[]>(`/platform/institutes/${tenantId}/exports`, {
        method: 'POST',
        json: { reason: why },
      }),
    onSuccess: (list) => {
      queryClient.setQueryData(key, list);
      toast.success(t('exportRequested'));
      setOpen(false);
      setReason('');
    },
    onError: (e) => toast.error(explain(e)),
  });
  const submit = () => {
    const ok = reason.trim().length >= 3;
    setInvalid(!ok);
    if (ok) request.mutate(reason.trim());
  };
  const last = exportsQ.data?.[0];
  return (
    <SectionCard
      id="institute-export"
      title={t('exportTitle')}
      hint={t('exportHint')}
      actions={
        <Button variant="outline" onClick={() => setOpen(true)} data-testid="request-export">
          <FileArchiveIcon aria-hidden />
          {t('exportRequest')}
        </Button>
      }
    >
      {exportsQ.isPending ? (
        <Skeleton className="h-10" />
      ) : !last ? (
        <p className="text-muted-foreground text-sm">{t('exportNone')}</p>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="export-last">
          <Badge
            variant={
              last.status === 'READY'
                ? 'success'
                : last.status === 'FAILED'
                  ? 'destructive'
                  : 'info'
            }
          >
            {t(`exportStatus_${last.status}`)}
          </Badge>
          <span>
            {t('exportLast', {
              date: formatDate(new Date(last.requestedAt), locale, 'medium'),
              who: last.byPlatform ? t('exportByPlatform') : t('exportByOwner'),
              downloads: formatCount(last.downloadCount, locale),
            })}
          </span>
        </p>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={t('exportRequestTitle')}
        description={t('exportRequestHint')}
        submitLabel={t('exportRequest')}
        pending={request.isPending}
        onSubmit={submit}
        testId="export-dialog"
      >
        <Field
          id="export-reason"
          label={t('exportReason')}
          hint={t('exportReasonHint')}
          error={invalid ? t('errorReason') : null}
          required
        >
          <textarea
            id="export-reason"
            className={textareaClass}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={invalid || undefined}
            data-testid="export-reason"
          />
        </Field>
      </FormDialog>
    </SectionCard>
  );
}
