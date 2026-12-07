'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  EXPORT_DAYS,
  formatCount,
  formatDate,
  formatTime,
  type InstituteExportLink,
  type InstituteExportList,
  type InstituteExportSummary,
} from '@jantrik/shared';
import { DownloadIcon, FileArchiveIcon, KeyRoundIcon, ShieldCheckIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { FormDialog, SetupPage } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { apiAddress } from '@/lib/api/api-url';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useMeContext } from '@/lib/hooks';

/*
 * Setup → Data export (institute exit X1, docs/exit.md): the owner's full copy of everything the
 * institute keeps in Jantrik, as one ZIP. The password again to start one, once a day; it is made
 * in the background; it can be downloaded for 7 days, each download through a one-time link.
 */

const PATH = '/institute/exports';

/** Failures that were not the institute's doing: a new export may start at once. */
const FREE_FAILURES = new Set(['STALE', 'KEY_ROTATED', 'FILE_LOST']);

const STATUS_VARIANT = {
  QUEUED: 'info',
  RUNNING: 'info',
  READY: 'success',
  FAILED: 'destructive',
  EXPIRED: 'secondary',
} as const;

export default function ExportPage() {
  const t = useTranslations('instituteExport');
  const { data: context } = useMeContext();
  return (
    <SetupPage tab="export">
      {!context ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : !context.roles.includes('OWNER') ? (
        <p className="text-muted-foreground" data-testid="export-owner-only">
          {t('ownerOnly')}
        </p>
      ) : (
        <Exports />
      )}
    </SetupPage>
  );
}

function Exports() {
  const t = useTranslations('instituteExport');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const key = ['institute-exports', session?.tenant?.id];
  const list = useQuery({
    queryKey: key,
    queryFn: () => client.api<InstituteExportList>(PATH),
    // While one is being made, look again every few seconds.
    refetchInterval: (q) =>
      q.state.data?.exports.some((e) => e.status === 'QUEUED' || e.status === 'RUNNING')
        ? 4000
        : false,
  });
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const passwordId = useId();

  const start = useMutation({
    mutationFn: () =>
      client.api<InstituteExportSummary>(PATH, { method: 'POST', json: { password } }),
    onSuccess: async () => {
      setPassword('');
      setProblem(null);
      toast.success(t('started'));
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === 'PASSWORD_WRONG') setProblem(t('passwordWrong'));
      else if (code === 'EXPORT_IN_PROGRESS') setProblem(t('blocked_IN_PROGRESS'));
      else if (code === 'EXPORT_DAILY_LIMIT') setProblem(t('blocked_DAILY_LIMIT'));
      else if (code === 'PASSWORD_NOT_SET') setProblem(t('blocked_PASSWORD_NOT_SET'));
      else setProblem(describe(error));
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  // A download asks the password again (review round 1 of #58), then a one-time link.
  const [downloading, setDownloading] = useState<string | null>(null);
  const [linkPassword, setLinkPassword] = useState('');
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const linkPasswordId = useId();
  const download = useMutation({
    mutationFn: async (id: string) => {
      const link = await client.api<InstituteExportLink>(`${PATH}/${id}/link`, {
        method: 'POST',
        json: { password: linkPassword },
      });
      // On this origin, under /api (plan C, C1): relative, for the probe and the navigation.
      const url = apiAddress(link.path);
      // Looked at first (HEAD spends nothing): a link that cannot be used never leaves the page
      // for the API's bare error.
      const probe = await fetch(url, { method: 'HEAD' }).catch(() => null);
      if (!probe?.ok) throw new Error(probe?.status === 410 ? 'UNREADABLE' : 'LINK');
      return url;
    },
    // A plain navigation: the browser saves the file itself, so a large one never sits in memory.
    onSuccess: (url) => {
      setDownloading(null);
      setLinkPassword('');
      setLinkProblem(null);
      window.location.assign(url);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      const code = error instanceof ApiError ? error.code : (error as Error).message;
      if (code === 'PASSWORD_WRONG') setLinkProblem(t('passwordWrong'));
      else if (code === 'UNREADABLE') setLinkProblem(t('unreadable'));
      else if (code === 'LINK') setLinkProblem(t('linkFailed'));
      else setLinkProblem(describe(error));
      if (code === 'UNREADABLE') void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password) start.mutate();
  };

  const when = (iso: string) => `${formatDate(iso, locale, 'medium')}, ${formatTime(iso, locale)}`;
  const size = (bytes: number) =>
    bytes < 1024 * 1024
      ? t('sizeKb', { n: formatCount(Math.max(1, Math.round(bytes / 1024)), locale) })
      : t('sizeMb', { n: formatCount(Math.round(bytes / 104_857.6) / 10, locale) });

  const blockedBy = list.data?.blockedBy ?? null;

  return (
    <div className="flex flex-col gap-5">
      <SectionCard
        id="export-start"
        title={t('title')}
        hint={t('hint', { days: formatCount(EXPORT_DAYS, locale) })}
      >
        <ul className="text-muted-foreground flex list-disc flex-col gap-1 ps-5 text-sm">
          <li>{t('what')}</li>
          <li>{t('excluded')}</li>
          <li>{t('keepSafe')}</li>
        </ul>
        {list.isPending ? (
          <Skeleton className="h-24" />
        ) : list.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{describe(list.error)}</AlertDescription>
          </Alert>
        ) : blockedBy === 'PASSWORD_NOT_SET' ? (
          <Alert data-testid="export-needs-password">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>{t('blocked_PASSWORD_NOT_SET')}</span>
              <ButtonLink size="sm" variant="outline" href="/account/password">
                <KeyRoundIcon aria-hidden />
                {t('setPassword')}
              </ButtonLink>
            </AlertDescription>
          </Alert>
        ) : (
          <form
            onSubmit={submit}
            className="flex max-w-md flex-col gap-3"
            data-testid="export-form"
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={passwordId}>{t('password')}</Label>
              <Input
                id={passwordId}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={blockedBy !== null || start.isPending}
                aria-describedby={`${passwordId}-hint`}
              />
              <p id={`${passwordId}-hint`} className="text-muted-foreground text-sm">
                {blockedBy ? t(`blocked_${blockedBy}`) : t('passwordHint')}
              </p>
            </div>
            {problem && (
              <Alert variant="destructive" data-testid="export-problem">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
            <div>
              <Button
                type="submit"
                disabled={blockedBy !== null || !password || start.isPending}
                data-testid="export-start-button"
              >
                <FileArchiveIcon aria-hidden />
                {start.isPending ? t('starting') : t('start')}
              </Button>
            </div>
          </form>
        )}
      </SectionCard>

      <SectionCard id="export-list" title={t('listTitle')} hint={t('listHint')}>
        {list.isPending ? (
          <Skeleton className="h-32" />
        ) : !list.data || list.data.exports.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('none')}</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" data-testid="export-rows">
            {list.data.exports.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3"
                data-testid="export-row"
                data-status={e.status}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{when(e.requestedAt)}</span>
                    <Badge variant={STATUS_VARIANT[e.status]}>{t(`status_${e.status}`)}</Badge>
                  </span>
                  <span className="text-muted-foreground text-sm break-words">
                    {e.requestedBy.kind === 'OWNER'
                      ? t('byOwner', { name: e.requestedBy.name ?? '—' })
                      : t('byPlatform', { reason: e.requestedBy.reason })}
                  </span>
                  {e.status === 'READY' && e.expiresAt && e.sizeBytes !== null && (
                    <span className="text-muted-foreground text-sm">
                      {t('readyFacts', {
                        size: size(e.sizeBytes),
                        until: when(e.expiresAt),
                        downloads: formatCount(e.downloadCount, locale),
                      })}
                    </span>
                  )}
                  {e.lastDownloadedAt && (
                    <span
                      className="text-muted-foreground text-sm"
                      data-testid="export-last-download"
                    >
                      {t('lastDownload', {
                        name: e.lastDownloadedBy?.name ?? '—',
                        when: when(e.lastDownloadedAt),
                      })}
                    </span>
                  )}
                  {e.status === 'FAILED' && (
                    <span className="text-destructive text-sm">
                      {e.failure && FREE_FAILURES.has(e.failure) ? t('failedFree') : t('failed')}
                    </span>
                  )}
                  {e.sha256 && e.status === 'READY' && (
                    <span className="text-muted-foreground flex min-w-0 items-start gap-1 text-xs">
                      <ShieldCheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      <span className="min-w-0">
                        {t('sha256')}{' '}
                        <code className="font-mono break-all" translate="no">
                          {e.sha256}
                        </code>
                      </span>
                    </span>
                  )}
                </span>
                {e.downloadable && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setLinkProblem(null);
                      setDownloading(e.id);
                    }}
                    disabled={download.isPending}
                    data-testid="export-download"
                  >
                    <DownloadIcon aria-hidden />
                    {t('download')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <FormDialog
        open={downloading !== null}
        onOpenChange={(open) => {
          // The password never stays behind in the page once the dialog is closed.
          if (!open) {
            setDownloading(null);
            setLinkPassword('');
            setLinkProblem(null);
          }
        }}
        title={t('downloadTitle')}
        description={t('downloadHint')}
        submitLabel={download.isPending ? t('downloading') : t('download')}
        pending={download.isPending}
        onSubmit={() => {
          if (downloading && linkPassword) download.mutate(downloading);
        }}
        testId="export-download-dialog"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={linkPasswordId}>{t('password')}</Label>
          <Input
            id={linkPasswordId}
            type="password"
            autoComplete="current-password"
            value={linkPassword}
            onChange={(e) => setLinkPassword(e.target.value)}
            required
          />
        </div>
        {linkProblem && (
          <Alert variant="destructive" data-testid="export-download-problem">
            <AlertDescription>{linkProblem}</AlertDescription>
          </Alert>
        )}
      </FormDialog>
    </div>
  );
}
