'use client';

import {
  PLATFORM_MODULES,
  SUPPORT_LIMITS,
  formatDate,
  type InstituteStatus,
  type PlatformTrialRequest,
  type TrialRequestStatus,
} from '@jantrik/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ToggleRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Field } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { InstituteStatusBadge } from '@/components/platform/institute-kit';
import { useSupportPlatformError } from '@/components/platform/support-kit';
import { FormDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { platformApi } from '@/lib/platform/platform-api';

const PAGE = 50;
const MODULES = new Set<string>(PLATFORM_MODULES);

/**
 * The trial-request inbox (P2-7b.8, P2-1.7): owners asking for a module they do not have, the
 * oldest first, with "switched since" flagged. Closing takes a note and switches nothing; the
 * module's switch stays on the institute page.
 */
export default function PlatformTrialRequestsPage() {
  const t = useTranslations('platformSupport.trial');
  const tSupport = useTranslations('platformSupport');
  const explain = useSupportPlatformError();
  const [status, setStatus] = useState<TrialRequestStatus>('OPEN');
  const [closing, setClosing] = useState<PlatformTrialRequest | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['platform-trial-requests', status],
    initialPageParam: null as { after: string; afterId: string } | null,
    queryFn: ({ pageParam }) =>
      platformApi<PlatformTrialRequest[]>(
        `/platform/trial-requests?status=${status}&limit=${PAGE}${
          pageParam
            ? `&after=${encodeURIComponent(pageParam.after)}&afterId=${pageParam.afterId}`
            : ''
        }`,
      ),
    getNextPageParam: (last) =>
      last.length === PAGE ? { after: last.at(-1)!.requestedAt, afterId: last.at(-1)!.id } : null,
  });
  const items = list.data?.pages.flat() ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-3xl">{t('text')}</p>
      </div>
      <SegmentedControl
        value={status}
        onChange={setStatus}
        label={t('title')}
        options={[
          { value: 'OPEN', label: t('open') },
          { value: 'CLOSED', label: t('closed') },
        ]}
        className="self-start"
        testId="trial-status"
      />
      {list.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(list.error)}</AlertDescription>
        </Alert>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="trial-request-list">
          {items.map((r) => (
            <Request key={r.id} request={r} onClose={() => setClosing(r)} />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button
          variant="outline"
          className="self-start"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {tSupport('loadMore')}
        </Button>
      )}
      {closing && <CloseDialog request={closing} onDone={() => setClosing(null)} />}
    </div>
  );
}

/** A module's name as the platform shows it. */
function useModuleName() {
  const tModules = useTranslations('platformInstitutes.modules');
  return (key: string) => (MODULES.has(key) ? tModules(key) : key);
}

function Request({ request: r, onClose }: { request: PlatformTrialRequest; onClose: () => void }) {
  const t = useTranslations('platformSupport.trial');
  const tSupport = useTranslations('platformSupport');
  const locale = useLocale() as Locale;
  const moduleName = useModuleName();
  const asker =
    (locale === 'bn' ? (r.requestedBy.nameBn ?? r.requestedBy.name) : r.requestedBy.name) ??
    tSupport('someone');
  return (
    <li
      className="bg-card flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 shadow-xs"
      data-testid="trial-request-row"
    >
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{moduleName(r.module)}</span>
          <Link
            href={`/platform/institutes/${r.institute.id}`}
            className="text-link font-medium break-words hover:underline"
          >
            {r.institute.name}
          </Link>
          <InstituteStatusBadge status={r.institute.status as InstituteStatus} />
        </p>
        <p className="text-muted-foreground text-sm">
          {t('askedBy', { name: asker, date: formatDate(r.requestedAt, locale, 'medium') })}
          {r.status === 'CLOSED' && (
            <> · {t('updated', { date: formatDate(r.updatedAt, locale, 'medium') })}</>
          )}
        </p>
        <p className="flex flex-wrap gap-1.5">
          {r.switchedSince && (
            <Badge variant="warning" data-testid="trial-switched-since">
              {t('switchedSince')}
            </Badge>
          )}
          {r.moduleOn && <Badge variant="success">{t('moduleOn')}</Badge>}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ButtonLink
          variant="outline"
          href={`/platform/institutes/${r.institute.id}#institute-modules-title`}
        >
          <ToggleRightIcon aria-hidden />
          {t('moduleSwitch')}
        </ButtonLink>
        {r.status === 'OPEN' && (
          <Button onClick={onClose} data-testid="trial-close">
            {t('close')}
          </Button>
        )}
      </div>
    </li>
  );
}

function CloseDialog({ request, onDone }: { request: PlatformTrialRequest; onDone: () => void }) {
  const t = useTranslations('platformSupport.trial');
  const explain = useSupportPlatformError();
  const moduleName = useModuleName();
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const length = [...note.trim()].length;
  const bad = length < SUPPORT_LIMITS.noteMin || length > SUPPORT_LIMITS.note;
  const close = useMutation({
    mutationFn: () =>
      platformApi<void>(`/platform/trial-requests/${request.id}/close`, {
        method: 'POST',
        json: { note: note.trim() },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform-trial-requests'] });
      toast.success(t('closedDone'));
      onDone();
    },
  });
  const error = checked && bad ? t('errorNote') : null;
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onDone()}
      title={t('closeTitle', {
        module: moduleName(request.module),
        institute: request.institute.name,
      })}
      description={t('closeText')}
      pending={close.isPending}
      submitLabel={t('closeConfirm')}
      onSubmit={() => {
        setChecked(true);
        if (!bad) close.mutate();
      }}
      testId="trial-close-dialog"
      noValidate
    >
      <Field id="trial-note" label={t('note')} hint={t('noteHint')} error={error} required>
        <textarea
          id="trial-note"
          dir="auto"
          rows={3}
          maxLength={SUPPORT_LIMITS.note}
          value={note}
          required
          onChange={(e) => setNote(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'trial-note-error' : 'trial-note-hint'}
          className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-20 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
        />
      </Field>
      {close.isError && (
        <Alert variant="destructive">
          <AlertDescription>{explain(close.error)}</AlertDescription>
        </Alert>
      )}
    </FormDialog>
  );
}
