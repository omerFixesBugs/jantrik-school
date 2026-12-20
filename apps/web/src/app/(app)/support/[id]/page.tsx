'use client';

import { useMutation } from '@tanstack/react-query';
import {
  SUPPORT_LIMITS,
  formatCount,
  formatDate,
  formatTime,
  type SupportMessageView,
  type SupportTicketDetail,
} from '@jantrik/shared';
import { LifeBuoyIcon, LockIcon, SendIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { SectionCard } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import {
  MessageBox,
  SupportBackLink,
  SupportNotice,
  SupportStatusPill,
  supportErrorCode,
  useSupportError,
  useSupportPut,
  useSupportQuery,
  useSupportRefresh,
} from '@/components/support/kit';
import { ScreenshotPicker, ScreenshotThumbs } from '@/components/support/screenshots';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useMeContext } from '@/lib/hooks';
import { screenshotForm } from '@/lib/support-screenshots';
import { cn } from '@/lib/utils';

/**
 * One ticket (P2-7b): the thread (Jantrik's messages as "Jantrik support"; screenshots as
 * thumbnails that open the image), a reply with up to the ticket's screenshots left, and closing.
 * Reading marks Jantrik's replies seen (the API), so the list and the dashboard are read again.
 * A read-only institute's owners may reply but not close (docs/exit.md → Read-only).
 */
export default function SupportTicketPage() {
  return (
    <PageGate page="support">
      <TicketGate />
    </PageGate>
  );
}

function TicketGate() {
  const tc = useTranslations('support.common');
  // A malformed address is "not found", never a thrown error.
  const id = idParam(useParams<{ id: string }>().id);
  return id ? (
    <Ticket key={id} id={id} />
  ) : (
    <div className="flex flex-col gap-4">
      <SupportBackLink />
      <SupportNotice>{tc('notFound')}</SupportNotice>
    </div>
  );
}

const at = (iso: string, locale: Locale) => ({
  date: formatDate(iso, locale, 'medium'),
  time: formatTime(iso, locale),
});

function Ticket({ id }: { id: string }) {
  const t = useTranslations('support.ticket');
  const tc = useTranslations('support.common');
  const locale = useLocale() as Locale;
  const describe = useSupportError();
  const refresh = useSupportRefresh();
  const put = useSupportPut();
  const { client } = useAuth();
  const { data: context } = useMeContext();
  const path = `/support/tickets/${idPart(id)}`;
  const q = useSupportQuery<SupportTicketDetail>(path);
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [checked, setChecked] = useState(false);
  const [closing, setClosing] = useState(false);

  // Reading marked Jantrik's replies seen: the list's mark and the dashboard notice follow, once.
  const marked = useRef(false);
  useEffect(() => {
    if (q.data && !marked.current) {
      marked.current = true;
      refresh(path);
    }
  }, [q.data, refresh, path]);

  const reply = useMutation({
    mutationFn: () =>
      client.api<SupportTicketDetail>(
        `${path}/messages`,
        files.length > 0
          ? { method: 'POST', body: screenshotForm({ body: body.trim() }, files) }
          : { method: 'POST', json: { body: body.trim() } },
      ),
    // The answer is the ticket as the reply left it (its new updatedAt): a close right after
    // names that, not the page's first read (no false STALE).
    onSuccess: (detail) => {
      setBody('');
      setFiles([]);
      setChecked(false);
      put(path, detail);
      refresh(path);
      toast.success(t('sent'));
    },
    // A colleague's screenshots since: the ticket is read again, so what is left is right.
    onError: (e) => {
      if (supportErrorCode(e) === 'SCREENSHOT_LIMIT') refresh();
    },
  });
  // The close names the ticket as this page shows it: a reply since (Jantrik's or a colleague's)
  // is never closed unseen (409 STALE: the ticket is read again).
  const close = useMutation({
    mutationFn: (updatedAt: string) =>
      client.api<SupportTicketDetail>(`${path}/close`, { method: 'POST', json: { updatedAt } }),
    onSuccess: (detail) => {
      setClosing(false);
      put(path, detail);
      refresh(path);
      toast.success(t('closed'));
    },
    onError: (e) => {
      setClosing(false);
      if (supportErrorCode(e) === 'STALE') refresh();
      toast.error(describe(e));
    },
  });

  if (q.isError) {
    return (
      <div className="flex flex-col gap-4">
        <SupportBackLink />
        <SupportNotice>{describe(q.error)}</SupportNotice>
      </div>
    );
  }
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const ticket = q.data;
  const closed = ticket.status === 'CLOSED';
  const opener =
    (locale === 'bn' ? (ticket.openedBy.nameBn ?? ticket.openedBy.name) : ticket.openedBy.name) ??
    tc('someone');
  const bodyError = checked && body.trim() === '' ? tc('checkForm') : null;
  const send = (e: FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (body.trim() === '') return;
    reply.mutate();
  };

  return (
    <div className="flex flex-col gap-5">
      <SupportBackLink />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-muted-foreground text-sm tabular-nums">
            {tc('ticket', { number: formatCount(ticket.number, locale) })}
            {' · '}
            {tc(`category.${ticket.category}`)}
          </p>
          <h2 className="text-xl font-semibold break-words" data-testid="support-subject">
            {ticket.subject}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <SupportStatusPill status={ticket.status} />
            <span className="text-muted-foreground text-sm">
              {t('openedBy', {
                name: opener,
                date: formatDate(ticket.createdAt, locale, 'medium'),
              })}
            </span>
          </div>
        </div>
        {!closed && !context?.readOnly && (
          <Button variant="outline" onClick={() => setClosing(true)} data-testid="support-close">
            <LockIcon aria-hidden />
            {t('close')}
          </Button>
        )}
      </div>

      <SectionCard
        id="support-thread"
        title={t('thread')}
        hint={
          ticket.messageCount > ticket.messages.length
            ? t('cut', {
                shown: formatCount(ticket.messages.length, locale),
                total: formatCount(ticket.messageCount, locale),
              })
            : undefined
        }
      >
        <ol className="flex flex-col gap-3" data-testid="support-messages">
          {ticket.messages.map((m) => (
            <Message key={m.id} ticketId={ticket.id} message={m} />
          ))}
        </ol>
      </SectionCard>

      {closed ? (
        <SupportNotice>
          {t('closedNote', {
            date: ticket.closedAt ? formatDate(ticket.closedAt, locale, 'medium') : '—',
          })}
        </SupportNotice>
      ) : (
        <SectionCard
          id="support-reply"
          title={t('reply')}
          hint={ticket.status === 'RESOLVED' ? t('replyResolved') : t('replyHint')}
        >
          <form className="flex flex-col gap-3" onSubmit={send} noValidate>
            <MessageBox
              id="support-reply-body"
              label={t('reply')}
              value={body}
              onChange={setBody}
              maxLength={SUPPORT_LIMITS.body}
              error={bodyError}
              required
            />
            <ScreenshotPicker
              files={files}
              onChange={setFiles}
              attached={ticket.screenshotCount}
              disabled={reply.isPending}
            />
            {reply.isError && <SupportNotice>{describe(reply.error)}</SupportNotice>}
            <Button
              type="submit"
              className="self-start"
              disabled={reply.isPending}
              data-testid="support-reply-send"
            >
              <SendIcon aria-hidden />
              {t('send')}
            </Button>
          </form>
        </SectionCard>
      )}

      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t('closeTitle')}
        body={t('closeText')}
        confirmLabel={t('closeConfirm')}
        pending={close.isPending}
        onConfirm={() => close.mutate(ticket.updatedAt)}
      />
    </div>
  );
}

function Message({ ticketId, message: m }: { ticketId: string; message: SupportMessageView }) {
  const t = useTranslations('support.ticket');
  const tc = useTranslations('support.common');
  const locale = useLocale() as Locale;
  const jantrik = m.author === 'PLATFORM';
  const name = jantrik
    ? tc('jantrik')
    : ((locale === 'bn' ? (m.authorNameBn ?? m.authorName) : m.authorName) ?? tc('someone'));
  return (
    <li
      className={cn(
        'flex flex-col gap-1.5 rounded-xl border p-3',
        jantrik ? 'bg-primary-soft border-transparent sm:me-10' : 'bg-card sm:ms-10',
      )}
      data-testid="support-message"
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
      <ScreenshotThumbs ticketId={ticketId} shots={m.screenshots} />
    </li>
  );
}
