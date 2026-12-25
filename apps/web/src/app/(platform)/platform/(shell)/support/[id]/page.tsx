'use client';

import {
  SUPPORT_LIMITS,
  SUPPORT_REPLY_STATUSES,
  SUPPORT_STATUSES,
  formatCount,
  formatDate,
  formatTime,
  type InstituteStatus,
  type PlatformSupportMessage,
  type PlatformSupportTicketDetail,
  type SupportReplyStatus,
  type SupportStatus,
} from '@jantrik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, Building2Icon, ImageIcon, LifeBuoyIcon, SendIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { Field, SectionCard, SelectField } from '@/components/form-kit';
import { InstituteStatusBadge } from '@/components/platform/institute-kit';
import { TicketStatusBadge, useSupportPlatformError } from '@/components/platform/support-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { ApiError } from '@/lib/api/errors';
import { idPart } from '@/lib/documents/ids';
import { platformApi, platformBlob } from '@/lib/platform/platform-api';
import { cn } from '@/lib/utils';

/**
 * One ticket for Jantrik (P2-7b): the institute and its status, the thread, a reply with the
 * status after it (WAITING, or RESOLVED), and a status change (CLOSED is final). A message's
 * screenshots open one at a time on request (each view is audited, so none loads by itself);
 * Jantrik's replies are text only.
 */
export default function PlatformSupportTicketPage() {
  const t = useTranslations('platformSupport');
  // A malformed address is "not found", never a thrown error.
  const id = idParam(useParams<{ id: string }>().id);
  return id ? (
    <Ticket key={id} id={id} />
  ) : (
    <div className="flex flex-col gap-4">
      <BackLink />
      <Alert variant="destructive">
        <AlertDescription>{t('notFound')}</AlertDescription>
      </Alert>
    </div>
  );
}

function BackLink() {
  const t = useTranslations('platformSupport');
  return (
    <Link
      href="/platform/support"
      className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1.5 text-sm"
    >
      <ArrowLeftIcon aria-hidden className="size-4" />
      {t('back')}
    </Link>
  );
}

const at = (iso: string, locale: Locale) => ({
  date: formatDate(iso, locale, 'medium'),
  time: formatTime(iso, locale),
});

function Ticket({ id }: { id: string }) {
  const t = useTranslations('platformSupport');
  const locale = useLocale() as Locale;
  const explain = useSupportPlatformError();
  const queryClient = useQueryClient();
  const key = ['platform-support', 'ticket', id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => platformApi<PlatformSupportTicketDetail>(`/platform/support/tickets/${id}`),
  });
  const [body, setBody] = useState('');
  const [after, setAfter] = useState<SupportReplyStatus>('WAITING');
  const [checked, setChecked] = useState(false);
  const [status, setStatus] = useState<SupportStatus | ''>('');

  const done = (detail: PlatformSupportTicketDetail, message: string) => {
    queryClient.setQueryData(key, detail);
    // The list and the nav's count change too.
    void queryClient.invalidateQueries({
      queryKey: ['platform-support'],
      predicate: (x) => x.queryKey[1] !== 'ticket',
    });
    toast.success(message);
  };
  // The institute wrote since this page loaded (409 STALE): read the ticket again; the admin
  // decides on what is there now. The reply's text stays in the box.
  const reloadIfStale = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'STALE') {
      void queryClient.invalidateQueries({ queryKey: ['platform-support'] });
    }
  };
  // A status change and a RESOLVED reply name the ticket as this page shows it (`updatedAt`).
  const reply = useMutation({
    mutationFn: () =>
      platformApi<PlatformSupportTicketDetail>(`/platform/support/tickets/${id}/messages`, {
        method: 'POST',
        json: { body: body.trim(), status: after, updatedAt: q.data?.updatedAt },
      }),
    onSuccess: (detail) => {
      setBody('');
      setChecked(false);
      done(detail, t('sent'));
    },
    onError: reloadIfStale,
  });
  const change = useMutation({
    mutationFn: (next: SupportStatus) =>
      platformApi<PlatformSupportTicketDetail>(`/platform/support/tickets/${id}/status`, {
        method: 'POST',
        json: { status: next, updatedAt: q.data?.updatedAt },
      }),
    onSuccess: (detail) => {
      setStatus('');
      done(detail, t('statusSaved'));
    },
    onError: (e) => {
      reloadIfStale(e);
      toast.error(explain(e));
    },
  });

  if (q.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (q.isError) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        <Alert variant="destructive">
          <AlertDescription>{explain(q.error)}</AlertDescription>
        </Alert>
      </div>
    );
  }
  const d = q.data;
  const closed = d.status === 'CLOSED';
  const opener =
    (locale === 'bn' ? (d.openedBy?.nameBn ?? d.openedBy?.name) : d.openedBy?.name) ?? t('someone');
  const bodyError = checked && body.trim() === '' ? t('errorBody') : null;
  const send = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (body.trim() === '') return;
    reply.mutate();
  };

  return (
    <div className="flex flex-col gap-5" data-testid="platform-ticket">
      <div className="flex flex-col gap-2">
        <BackLink />
        <p className="text-muted-foreground text-sm tabular-nums">
          {t('ticket', { number: formatCount(d.number, locale) })}
          {' · '}
          {t(`categories.${d.category}`)}
        </p>
        <h1 className="font-heading text-2xl font-semibold break-words">{d.subject}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <TicketStatusBadge status={d.status} />
          <span className="text-muted-foreground text-sm">
            {t('openedBy', { name: opener, date: formatDate(d.createdAt, locale, 'medium') })}
          </span>
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <SectionCard
            id="platform-thread"
            title={t('ticket', { number: formatCount(d.number, locale) })}
            hint={
              d.messageCount > d.messages.length
                ? t('messagesCut', {
                    shown: formatCount(d.messages.length, locale),
                    total: formatCount(d.messageCount, locale),
                  })
                : undefined
            }
          >
            <ol className="flex flex-col gap-3" data-testid="platform-messages">
              {d.messages.map((m) => (
                <Message key={m.id} ticketId={d.id} message={m} />
              ))}
            </ol>
          </SectionCard>
          {closed ? (
            <Alert>
              <AlertDescription>
                {t('closedNote', {
                  date: d.closedAt ? formatDate(d.closedAt, locale, 'medium') : '—',
                })}
              </AlertDescription>
            </Alert>
          ) : (
            <SectionCard id="platform-reply" title={t('reply')} hint={t('replyHint')}>
              <form className="flex flex-col gap-3" onSubmit={send} noValidate>
                <Field id="platform-reply-body" label={t('reply')} error={bodyError} required>
                  <textarea
                    id="platform-reply-body"
                    dir="auto"
                    rows={6}
                    maxLength={SUPPORT_LIMITS.body}
                    value={body}
                    required
                    onChange={(e) => setBody(e.target.value)}
                    aria-invalid={bodyError ? true : undefined}
                    aria-describedby={bodyError ? 'platform-reply-body-error' : undefined}
                    className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-28 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
                  />
                </Field>
                <SelectField
                  id="platform-reply-status"
                  label={t('replyStatus')}
                  value={after}
                  onChange={(v) => setAfter(v as SupportReplyStatus)}
                  options={SUPPORT_REPLY_STATUSES.map((s) => ({
                    value: s,
                    label: t(`statuses.${s}`),
                  }))}
                  className="max-w-xs"
                />
                {reply.isError && (
                  <Alert variant="destructive">
                    <AlertDescription>{explain(reply.error)}</AlertDescription>
                  </Alert>
                )}
                <Button
                  type="submit"
                  className="self-start"
                  disabled={reply.isPending}
                  data-testid="platform-reply-send"
                >
                  <SendIcon aria-hidden />
                  {t('send')}
                </Button>
              </form>
            </SectionCard>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <SectionCard id="platform-ticket-institute" title={d.institute.name}>
            <div className="flex flex-col gap-3">
              <p className="text-muted-foreground text-sm" dir="ltr">
                {d.institute.slug}
              </p>
              <InstituteStatusBadge status={d.institute.status as InstituteStatus} />
              <ButtonLink
                variant="outline"
                className="self-start"
                href={`/platform/institutes/${d.institute.id}`}
              >
                <Building2Icon aria-hidden />
                {t('institutePage')}
              </ButtonLink>
            </div>
          </SectionCard>
          {!closed && (
            <SectionCard id="platform-ticket-status" title={t('setStatus')}>
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (status) change.mutate(status);
                }}
              >
                <SelectField
                  id="platform-ticket-status-value"
                  label={t('status')}
                  value={status}
                  onChange={(v) => setStatus(v as SupportStatus | '')}
                  placeholder={t(`statuses.${d.status}`)}
                  options={SUPPORT_STATUSES.filter((s) => s !== d.status).map((s) => ({
                    value: s,
                    label: t(`statuses.${s}`),
                  }))}
                  className="min-w-48 flex-1"
                />
                <Button type="submit" variant="outline" disabled={!status || change.isPending}>
                  {t('statusSave')}
                </Button>
              </form>
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}

function Message({ ticketId, message: m }: { ticketId: string; message: PlatformSupportMessage }) {
  const t = useTranslations('platformSupport');
  const locale = useLocale() as Locale;
  const jantrik = m.author === 'PLATFORM';
  const name =
    (locale === 'bn' ? (m.authorNameBn ?? m.authorName) : m.authorName) ??
    (jantrik ? t('jantrik') : t('someone'));
  return (
    <li
      className={cn(
        'flex flex-col gap-1.5 rounded-xl border p-3',
        jantrik ? 'bg-primary-soft border-transparent sm:ms-10' : 'bg-card sm:me-10',
      )}
      data-testid="platform-message"
      data-author={m.author}
    >
      <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        {jantrik && <LifeBuoyIcon aria-hidden className="text-primary-ink size-4" />}
        <span className={cn('font-medium', jantrik && 'text-primary-ink')}>{name}</span>
        <span className="text-muted-foreground">{t('at', at(m.createdAt, locale))}</span>
      </p>
      <p className="break-words whitespace-pre-wrap" dir="auto">
        {m.body}
      </p>
      <Screenshots ticketId={ticketId} shots={m.screenshots} />
    </li>
  );
}

/** A message's screenshots, as buttons: each opens one through the platform's audited route. */
function Screenshots({ ticketId, shots }: { ticketId: string; shots: { id: string }[] }) {
  const t = useTranslations('platformSupport');
  const locale = useLocale() as Locale;
  const [open, setOpen] = useState<number | null>(null);
  if (shots.length === 0) return null;
  const shown = open === null ? undefined : shots[open];
  return (
    <div className="flex flex-col gap-1.5" data-testid="platform-message-screenshots">
      <div className="flex flex-wrap gap-2">
        {shots.map((s, i) => (
          <Button
            key={s.id}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen(i)}
            data-testid="platform-screenshot-open"
          >
            <ImageIcon aria-hidden />
            {t('screenshot', { n: formatCount(i + 1, locale) })}
          </Button>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{t('screenshotAudited')}</p>
      {shown && open !== null && (
        <ScreenshotDialog
          path={`/platform/support/tickets/${idPart(ticketId)}/screenshots/${idPart(shown.id)}`}
          title={t('screenshot', { n: formatCount(open + 1, locale) })}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** One screenshot, read once when the dialog opens (one audit entry), dropped when it closes. */
function ScreenshotDialog({
  path,
  title,
  onClose,
}: {
  path: string;
  title: string;
  onClose: () => void;
}) {
  const t = useTranslations('platformSupport');
  const explain = useSupportPlatformError();
  const [shown, setShown] = useState<{ url: string } | { error: unknown } | null>(null);
  // Only the path: one read (one audit entry) for the dialog, never again on a re-render.
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    platformBlob(path).then(
      (blob) => {
        url = URL.createObjectURL(blob);
        if (live) setShown({ url });
        else URL.revokeObjectURL(url);
      },
      (error: unknown) => {
        if (live) setShown({ error });
      },
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl" data-testid="platform-screenshot-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {shown && 'url' in shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- a blob URL read with the session
          <img
            src={shown.url}
            alt={title}
            className="h-auto max-h-[75vh] w-full rounded-md object-contain"
          />
        ) : (
          <p className="text-muted-foreground text-sm">
            {shown && 'error' in shown ? explain(shown.error) : t('screenshotLoading')}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
