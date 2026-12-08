'use client';

import { dateToDb, formatCount, formatDate, type IsoDate } from '@jantrik/shared';
import { ChevronRightIcon, InboxIcon, TreePalmIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { LEAVE_STATUS_TONE, leaveTypeName } from '@/lib/staff-leave';
import { useLeaveSummary } from './leave-badge';

// The dashboard's leave card (apart from the leave pages, so the dashboard loads only this and
// the summary the menu's count already asked for): its own few words under `staffLeave.card`.

const SHOWN = 5;

/**
 * "ছুটি": for an owner or admin, who is on leave today and what waits for them; for anyone, their
 * own leave coming up and decisions not opened yet. Nothing when there is nothing to say.
 */
export function LeaveCard() {
  const t = useTranslations('staffLeave.card');
  const locale = useLocale() as Locale;
  const { data: s } = useLeaveSummary();
  if (!s) return null;
  const waiting = s.isDecider ? s.waiting : 0;
  const today = s.isDecider ? s.onLeaveToday : [];
  if (waiting === 0 && today.length === 0 && s.upcoming.length === 0 && s.unseen === 0) {
    return null;
  }
  const f = (n: number) => formatCount(n, locale);
  const day = (d: IsoDate) => formatDate(dateToDb(d), locale, 'medium');
  const range = (from: IsoDate, to: IsoDate) =>
    from === to ? day(from) : t('range', { from: day(from), to: day(to) });
  const name = (p: { name: string; nameBn: string | null }) =>
    (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || '—';

  return (
    <section
      className="bg-card rounded-card shadow-card flex flex-col gap-3 border p-4 sm:p-5"
      aria-labelledby="leave-card-title"
      data-testid="leave-card"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="leave-card-title" className="flex items-center gap-2 font-semibold">
          <TreePalmIcon aria-hidden className="text-primary size-5" />
          {t('title')}
        </h2>
        <ButtonLink variant="ghost" size="sm" className="min-h-11" href="/leave">
          {t('open')}
          <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
        </ButtonLink>
      </div>

      {waiting > 0 && (
        <Link
          href="/leave/requests"
          className="bg-info-soft text-info rounded-card flex min-h-(--touch-min) items-center gap-2 px-3 py-2 text-sm font-medium"
          data-testid="leave-card-waiting"
        >
          <InboxIcon aria-hidden className="size-4.5 shrink-0" />
          {t('waiting', { count: f(waiting), n: waiting })}
        </Link>
      )}
      {s.unseen > 0 && (
        <Link
          href="/leave"
          className="bg-primary-soft text-accent-foreground rounded-card flex min-h-(--touch-min) items-center gap-2 px-3 py-2 text-sm font-medium"
          data-testid="leave-card-unseen"
        >
          {t('unseen', { count: f(s.unseen), n: s.unseen })}
        </Link>
      )}

      {s.isDecider && (
        <div className="flex flex-col gap-1 text-sm" data-testid="leave-card-today">
          <h3 className="font-medium">{t('todayTitle', { count: f(today.length) })}</h3>
          {today.length === 0 ? (
            <p className="text-muted-foreground">{t('todayNone')}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {today.slice(0, SHOWN).map((l) => (
                <li key={l.applicationId} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                  <span className="font-medium">{name(l.person)}</span>
                  <span className="text-muted-foreground font-numeric">
                    {leaveTypeName(l.type, locale)} · {t('until', { date: day(l.to) })}
                  </span>
                </li>
              ))}
              {today.length > SHOWN && (
                <li className="text-muted-foreground py-1.5">
                  {t('more', { count: f(today.length - SHOWN) })}
                </li>
              )}
            </ul>
          )}
        </div>
      )}

      {s.upcoming.length > 0 && (
        <div className="flex flex-col gap-1 text-sm" data-testid="leave-card-upcoming">
          <h3 className="font-medium">{t('upcomingTitle')}</h3>
          <ul className="flex flex-col divide-y">
            {s.upcoming.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium">{leaveTypeName(u.type, locale)}</span>
                  <span className="text-muted-foreground font-numeric">{range(u.from, u.to)}</span>
                </span>
                <Pill tone={LEAVE_STATUS_TONE[u.status]}>
                  {u.status === 'APPROVED' ? t('approved') : t('pending')}
                </Pill>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
