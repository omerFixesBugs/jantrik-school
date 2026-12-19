'use client';

import {
  SUPPORT_CATEGORIES,
  SUPPORT_STATUSES,
  formatCount,
  formatDate,
  formatTime,
  type PlatformSupportInstitute,
  type PlatformSupportTicketItem,
} from '@jantrik/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField } from '@/components/form-kit';
import { TicketStatusBadge, useSupportPlatformError } from '@/components/platform/support-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { platformApi } from '@/lib/platform/platform-api';
import { uniqueById } from '@/lib/platform/support';

const PAGE = 50;

/**
 * Every institute's tickets (P2-7b): filters by status (OPEN first: Jantrik's turn), category and
 * institute; the one waiting longest first, in pages ("Load more"). Metadata and subjects only.
 */
export default function PlatformSupportPage() {
  const t = useTranslations('platformSupport');
  const locale = useLocale() as Locale;
  const explain = useSupportPlatformError();
  const [status, setStatus] = useState('OPEN');
  const [category, setCategory] = useState('');
  const [institute, setInstitute] = useState<PlatformSupportInstitute | null>(null);
  const filters = new URLSearchParams({ limit: String(PAGE) });
  if (status) filters.set('status', status);
  if (category) filters.set('category', category);
  if (institute) filters.set('institute', institute.id);
  const list = useInfiniteQuery({
    queryKey: ['platform-support', 'list', filters.toString()],
    initialPageParam: null as { after: string; afterId: string } | null,
    queryFn: ({ pageParam }) =>
      platformApi<PlatformSupportTicketItem[]>(
        `/platform/support/tickets?${filters}${
          pageParam
            ? `&after=${encodeURIComponent(pageParam.after)}&afterId=${pageParam.afterId}`
            : ''
        }`,
      ),
    getNextPageParam: (last) =>
      last.length === PAGE ? { after: last.at(-1)!.lastMessageAt, afterId: last.at(-1)!.id } : null,
  });
  // A ticket answered while paging moves later and may come again: each one once.
  const items = uniqueById(list.data?.pages);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground max-w-3xl">{t('text')}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          id="support-status"
          label={t('status')}
          value={status}
          onChange={setStatus}
          placeholder={t('all')}
          options={SUPPORT_STATUSES.map((s) => ({ value: s, label: t(`statuses.${s}`) }))}
          className="w-56"
        />
        <SelectField
          id="support-category"
          label={t('category')}
          value={category}
          onChange={setCategory}
          placeholder={t('all')}
          options={SUPPORT_CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))}
          className="w-56"
        />
        {institute && (
          <Button
            variant="outline"
            onClick={() => setInstitute(null)}
            data-testid="support-institute-filter"
          >
            {t('onlyInstitute', { name: institute.name })}
            <XIcon aria-hidden />
            <span className="sr-only">{t('showAll')}</span>
          </Button>
        )}
      </div>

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
        <ul className="flex flex-col gap-2" data-testid="platform-support-list">
          {items.map((ticket) => (
            <li
              key={ticket.id}
              className="bg-card flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3 shadow-xs"
              data-testid="platform-support-row"
            >
              <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
                <Link
                  href={`/platform/support/${ticket.id}`}
                  className="flex flex-wrap items-baseline gap-x-2 hover:underline"
                >
                  <span className="text-muted-foreground text-sm tabular-nums">
                    {t('ticket', { number: formatCount(ticket.number, locale) })}
                  </span>
                  <span className="font-medium break-words">{ticket.subject}</span>
                </Link>
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <button
                    type="button"
                    className="text-link min-h-6 hover:underline"
                    onClick={() => setInstitute(ticket.institute)}
                  >
                    {ticket.institute.name}
                  </button>
                  <span aria-hidden>·</span>
                  <span>{t(`categories.${ticket.category}`)}</span>
                  <span aria-hidden>·</span>
                  <span>
                    {t('last', {
                      date: formatDate(ticket.lastMessageAt, locale, 'medium'),
                      time: formatTime(ticket.lastMessageAt, locale),
                    })}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">{t(`lastBy.${ticket.lastMessageBy}`)}</Badge>
                <TicketStatusBadge status={ticket.status} />
              </div>
            </li>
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
          {t('loadMore')}
        </Button>
      )}
    </div>
  );
}
