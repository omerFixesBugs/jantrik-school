'use client';

import { formatCount, type InsightFact } from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Fragment } from 'react';
import type { Locale } from '@/i18n/config';
import { useLabel } from '@/lib/hooks';
import { bnGenitive } from '@/lib/names';

/**
 * Today in one line, on the hero: the facts dashboardInsight chose, in the institute's words. Each
 * clause that asks for something (registers still to come, guardians to call) links to where it
 * is done. Shown once today's report is in; the page loads it beside that report (next/dynamic).
 */
export function InsightText({ facts, callHref }: { facts: InsightFact[]; callHref?: string }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const f = (n: number) => formatCount(n, locale);
  const section = label('section', 'Section', { inText: true });
  const sectionOf = locale === 'bn' ? bnGenitive(section) : section;
  const classLevel = label('class_level', 'Class', { inText: true });
  const text = (fact: InsightFact): string => {
    switch (fact.kind) {
      case 'coverage':
        return t('insightCoverage', {
          taken: f(fact.taken),
          total: f(fact.total),
          section,
          sectionOf,
        });
      case 'allTaken':
        return t('insightAllTaken', { section, sectionOf });
      case 'present':
        return t('insightPresent', { present: f(fact.present), counted: f(fact.counted) });
      case 'call':
        return t('insightCall', { count: f(fact.count), n: fact.count });
      case 'week':
        return t(fact.change > 0 ? 'insightWeekUp' : 'insightWeekDown', {
          change: formatCount(Math.abs(fact.change), locale),
        });
      case 'dayOff':
        return fact.name ? t('insightHoliday', { name: fact.name }) : t('insightDayOff');
      case 'setup':
        return t('insightSetup', { classLevel, section });
    }
  };
  return facts.map((fact, i) => {
    const words = text(fact);
    const to =
      fact.kind === 'call'
        ? (callHref ?? '/attendance/today')
        : fact.kind === 'coverage'
          ? '/attendance/today'
          : fact.kind === 'setup'
            ? '/setup/classes'
            : null;
    return (
      // Fragments: each link sits inside the sentence (an inline link, not a lone target).
      <Fragment key={fact.kind}>
        {i > 0 && ' · '}
        {to ? (
          <Link
            href={to}
            className="decoration-hero-foreground/40 hover:decoration-hero-foreground focus-visible:ring-hero-foreground rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2"
          >
            {words}
          </Link>
        ) : (
          words
        )}
      </Fragment>
    );
  });
}
