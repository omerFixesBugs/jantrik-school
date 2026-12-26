'use client';

import {
  SUPPORT_STATUSES,
  formatCount,
  formatDate,
  formatTime,
  type SupportStatus,
  type SupportTicketList,
} from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import {
  SupportNotice,
  SupportStatusPill,
  useSupportError,
  useSupportQuery,
} from '@/components/support/kit';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idPart } from '@/lib/documents/ids';

/**
 * The institute's tickets (P2-7b): the latest activity first, with a "new reply" mark while a
 * Jantrik reply is unread. OWNER/ADMIN; a read-only institute's owners too (they may still ask).
 */
export default function SupportPage() {
  return (
    <PageGate page="support">
      <Tickets />
    </PageGate>
  );
}

function Tickets() {
  const t = useTranslations('support.list');
  const tc = useTranslations('support.common');
  const locale = useLocale() as Locale;
  const describe = useSupportError();
  const [status, setStatus] = useState<SupportStatus | ''>('');
  const list = useSupportQuery<SupportTicketList>(
    status ? `/support/tickets?status=${status}` : '/support/tickets',
  );
  const items = list.data?.items ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-muted-foreground max-w-2xl">{t('hint')}</p>
        <ButtonLink href="/support/new" data-testid="support-new">
          <PlusIcon aria-hidden />
          {t('newTicket')}
        </ButtonLink>
      </div>
      <SelectField
        id="support-status"
        label={t('filter')}
        value={status}
        onChange={(v) => setStatus(v as SupportStatus | '')}
        placeholder={t('all')}
        options={SUPPORT_STATUSES.map((s) => ({ value: s, label: tc(`status.${s}`) }))}
        className="w-full max-w-60"
      />

      {list.isError ? (
        <SupportNotice>{describe(list.error)}</SupportNotice>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {status ? t('emptyFiltered') : t('empty')}
        </p>
      ) : (
        <>
          <ul className="flex flex-col gap-2" data-testid="support-list">
            {items.map((ticket) => (
              <li key={ticket.id}>
                <Link
                  href={`/support/${idPart(ticket.id)}`}
                  className="bg-card hover:bg-muted flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 shadow-xs transition-colors"
                  data-testid="support-row"
                  data-number={ticket.number}
                >
                  <span className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-muted-foreground text-sm tabular-nums">
                        {tc('ticket', { number: formatCount(ticket.number, locale) })}
                      </span>
                      <span className="font-medium break-words">{ticket.subject}</span>
                    </span>
                    <span className="text-muted-foreground text-sm">
                      {tc(`category.${ticket.category}`)}
                      {' · '}
                      {t('last', {
                        date: formatDate(ticket.lastMessageAt, locale, 'medium'),
                        time: formatTime(ticket.lastMessageAt, locale),
                      })}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    {ticket.newReply && (
                      <span data-testid="support-new-reply">
                        <Pill tone="accent">{tc('newReply')}</Pill>
                      </span>
                    )}
                    <SupportStatusPill status={ticket.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {list.data.cut && (
            <p className="text-muted-foreground text-sm">
              {t('cut', { shown: formatCount(items.length, locale) })}
            </p>
          )}
        </>
      )}
    </div>
  );
}
