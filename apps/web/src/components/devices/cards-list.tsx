'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  CARD_LIST_STATUSES,
  formatCount,
  formatDate,
  formatIdentifier,
  type CardListStatus,
  type PersonCardsList,
  type PersonCardView,
} from '@jantrik/shared';
import { ChevronLeftIcon, ChevronRightIcon, IdCardIcon, SearchIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { ChoiceChip } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import {
  cardKeys,
  cardsListPath,
  DEFAULT_CARDS_FILTER,
  pager as listPager,
  type CardsFilter,
} from '@/lib/devices/cards';
import { idPart } from '@/lib/documents/ids';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { CardNo, HolderText, holderName, useCardsError } from './cards-kit';
import { EndCardDialog } from './cards-panel';

/*
 * The cards page's list (phase 2 item 9b-1): find a card number (type it, or click the search and
 * tap the card on a reader), filter active or ended and students or staff, 50 a page, newest
 * first. A student's card links to their page; an active card can be ended here too.
 */

const KINDS = ['', 'STUDENT', 'STAFF'] as const;

/** GET /attendance/cards for these filters (the page reads the card format from it too). */
export function useCardsList(filter: CardsFilter) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: cardKeys.list(session?.tenant?.id, filter),
    queryFn: () => client.api<PersonCardsList>(cardsListPath(filter)),
    enabled: !!session?.tenant?.id,
    placeholderData: keepPreviousData,
  });
}

export function CardsList({
  filter,
  onFilterChange,
}: {
  filter: CardsFilter;
  onFilterChange: (f: CardsFilter) => void;
}) {
  const t = useTranslations('devices.cards.list');
  const tPanel = useTranslations('devices.cards.panel');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const message = useCardsError();
  const [text, setText] = useState(filter.q);
  const [ending, setEnding] = useState<PersonCardView | null>(null);
  const list = useCardsList(filter);

  const set = (patch: Partial<CardsFilter>) => onFilterChange({ ...filter, page: 1, ...patch });
  const search = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // A reader types fast and presses Enter: read the field itself.
    const value = (new FormData(e.currentTarget).get('q') as string | null) ?? text;
    setText(value);
    set({ q: value.trim() });
  };
  const clear = () => {
    setText('');
    onFilterChange(DEFAULT_CARDS_FILTER);
  };
  const filtered =
    filter.q !== '' || filter.status !== DEFAULT_CARDS_FILTER.status || filter.kind !== '';
  const data = list.data;
  const paging = data ? listPager(filter.page, data.total, data.pageSize) : null;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="cards-list-title">
      <h3 id="cards-list-title" className="sr-only">
        {t('search')}
      </h3>
      <form onSubmit={search} role="search" className="flex flex-col gap-1.5">
        <label htmlFor="cards-q" className="text-sm font-medium">
          {t('search')}
        </label>
        <div className="flex gap-2">
          <Input
            id="cards-q"
            name="q"
            type="search"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
            className="sm:max-w-md"
            aria-describedby="cards-q-hint"
            data-testid="cards-search"
          />
          <Button type="submit" variant="outline" data-testid="cards-find">
            <SearchIcon aria-hidden />
            {t('find')}
          </Button>
        </div>
        <p id="cards-q-hint" className="text-muted-foreground text-sm">
          {t('searchHint')}
        </p>
      </form>

      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t('statusLabel')}</legend>
          <div className="flex flex-wrap gap-2">
            {CARD_LIST_STATUSES.map((s: CardListStatus) => (
              <ChoiceChip
                key={s}
                type="radio"
                name="cards-status"
                checked={filter.status === s}
                onChange={() => set({ status: s })}
              >
                {t(`status.${s}`)}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t('kindLabel')}</legend>
          <div className="flex flex-wrap gap-2">
            {KINDS.map((k) => (
              <ChoiceChip
                key={k || 'ALL'}
                type="radio"
                name="cards-kind"
                checked={filter.kind === k}
                onChange={() => set({ kind: k })}
              >
                {t(`kind.${k || 'ALL'}`, { student: label('student', 'Student') })}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
      </div>

      {list.isPending ? (
        <Skeleton className="rounded-card h-64" />
      ) : list.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {message(list.error)}
            <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
              {tPanel('retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-3" aria-busy={list.isFetching}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              className="text-muted-foreground text-sm"
              aria-live="polite"
              data-testid="cards-count"
            >
              {t('count', { n: data!.total, count: formatCount(data!.total, locale) })}
            </p>
            {filtered && (
              <Button variant="ghost" size="sm" onClick={clear} data-testid="cards-clear">
                <XIcon aria-hidden />
                {t('clear')}
              </Button>
            )}
          </div>
          {data!.cards.length === 0 ? (
            <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-sm">
              {paging?.pastEnd
                ? t('pastEnd', { pages: formatCount(paging.pages, locale) })
                : filtered
                  ? t('noneFound')
                  : t('none')}
            </p>
          ) : (
            <ul
              className="bg-card flex flex-col divide-y rounded-lg border"
              data-testid="cards-list"
            >
              {data!.cards.map((c) => (
                <CardRow key={c.id} card={c} onEnd={() => setEnding(c)} />
              ))}
            </ul>
          )}
          {paging && (
            <nav className="flex items-center justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={paging.prev === null}
                onClick={() => paging.prev && onFilterChange({ ...filter, page: paging.prev })}
              >
                <ChevronLeftIcon aria-hidden className="rtl:rotate-180" />
                {t('prev')}
              </Button>
              <span className="text-muted-foreground text-sm">
                {t('pageOf', {
                  page: formatCount(filter.page, locale),
                  pages: formatCount(paging.pages, locale),
                })}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={paging.next === null}
                onClick={() => paging.next && onFilterChange({ ...filter, page: paging.next })}
              >
                {t('next')}
                <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
              </Button>
            </nav>
          )}
        </div>
      )}
      {ending && <EndCardDialog card={ending} onClose={() => setEnding(null)} />}
    </section>
  );
}

function CardRow({ card: c, onEnd }: { card: PersonCardView; onEnd: () => void }) {
  const t = useTranslations('devices.cards.list');
  const tCards = useTranslations('devices.cards');
  const locale = useLocale() as Locale;
  const holder = c.holder;
  const place =
    holder.kind === 'STAFF'
      ? t('staff')
      : [
          c.classLevel && displayName(c.classLevel.nameBn, c.classLevel.nameEn, locale),
          c.section?.name,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <li
      className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:gap-4"
      data-testid="cards-row"
      data-card={c.cardNo}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <IdCardIcon aria-hidden className="text-muted-foreground mt-0.5 size-5 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <CardNo value={c.cardNo} className="font-semibold" />
          <span className="text-sm">
            {holder.kind === 'STUDENT' ? (
              <Link href={`/students/${idPart(holder.id)}`} className="text-link hover:underline">
                <HolderText person={holder} />
              </Link>
            ) : (
              <HolderText person={holder} />
            )}
            {place && <span className="text-muted-foreground"> · {place}</span>}
          </span>
          {c.note && <span className="text-muted-foreground text-sm break-words">{c.note}</span>}
          <span className="text-muted-foreground text-sm">
            {tCards('panel.since', { date: formatDate(c.createdAt, locale) })}
            {c.createdBy && ` · ${tCards('panel.by', { name: holderName(c.createdBy, locale) })}`}
          </span>
        </div>
      </div>
      {c.endedAt ? (
        <div className="flex flex-col items-start gap-0.5 ps-8 sm:items-end sm:ps-0">
          <Pill tone="neutral">{t('endedOn', { date: formatDate(c.endedAt, locale) })}</Pill>
          {c.endReason && (
            <span className="text-muted-foreground text-sm">{tCards(`reason.${c.endReason}`)}</span>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2 ps-8 sm:ps-0">
          <Pill tone="success">{t('active')}</Pill>
          <Button
            variant="outline"
            size="sm"
            onClick={onEnd}
            aria-label={tCards('panel.endLabel', { number: formatIdentifier(c.cardNo) })}
            data-testid="cards-row-end"
          >
            {tCards('panel.end')}
          </Button>
        </div>
      )}
    </li>
  );
}
