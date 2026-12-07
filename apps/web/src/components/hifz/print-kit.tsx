'use client';

import {
  formatBdPhone,
  formatDate,
  formatHijriDate,
  formatHijriMonthSpan,
  type HifzPrintHeader,
  type IsoDate,
  type MeContext,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Locale } from '@/i18n/config';
import { useAuthedImage } from '@/lib/authed-image';
import { useMeContext } from '@/lib/hooks';
import { cn } from '@/lib/utils';

// The Hifz register's printed pages (build program item 5, HR-8 and HR-9): the institute header
// as the documents print it, the Hijri date beside the Gregorian, the signature lines.

/** The Hijri date or month beside the Gregorian, when the institute shows Hijri dates. */
export function useHijri() {
  const locale = useLocale() as Locale;
  const { data: context } = useMeContext();
  // An older API's context has no calendar: no Hijri line then.
  const calendar = (context as Partial<MeContext> | undefined)?.calendar;
  return {
    date: (d: IsoDate): string | null =>
      calendar?.showHijri ? formatHijriDate(d, calendar.hijriAdjustDays, locale) : null,
    month: (m: string): string | null =>
      calendar?.showHijri ? formatHijriMonthSpan(m, calendar.hijriAdjustDays, locale) : null,
  };
}

/** A name in the UI's language: the Bangla one in Bangla when set. */
export const personName = (
  p: { name: string; nameBn: string | null } | null,
  locale: Locale,
): string | null => (p ? (locale === 'bn' ? (p.nameBn ?? p.name) : p.name) || null : null);

/**
 * The page's head: the logo, the institute's name in the UI's language (else its registered
 * name), its address and phone, then the page's own title and lines.
 */
export function PrintInstituteHeader({
  header,
  title,
  children,
}: {
  header: HifzPrintHeader;
  title: string;
  children?: ReactNode;
}) {
  const locale = useLocale() as Locale;
  const i = header.institute;
  const logo = useAuthedImage(i.logoFileId ? '/institute/profile/logo' : null, i.logoFileId);
  const name = (locale === 'bn' ? (i.nameBn ?? i.nameEn) : (i.nameEn ?? i.nameBn)) ?? i.name;
  const address = locale === 'bn' ? (i.addressBn ?? i.addressEn) : (i.addressEn ?? i.addressBn);
  const contact = [address, i.phone ? formatBdPhone(i.phone) : null].filter(Boolean).join(' · ');
  return (
    <header className="flex flex-col items-center gap-1 text-center">
      <div className="flex items-center justify-center gap-3">
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- a blob URL of the logo
          <img src={logo} alt="" className="size-14 object-contain" />
        )}
        <div className="flex flex-col items-center">
          <p className="text-xl font-semibold" data-testid="hifz-print-institute">
            {name}
          </p>
          {contact && <p className="text-muted-foreground text-xs print:text-black">{contact}</p>}
        </div>
      </div>
      <h1 className="text-lg font-semibold">{title}</h1>
      {children}
    </header>
  );
}

/** Facts under the title: "হালাকা: হিফয, ক · তারিখ: ৭ ডিসেম্বর ২০২৬". */
export function PrintFacts({ facts }: { facts: { term: string; value: ReactNode }[] }) {
  return (
    <dl className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm">
      {facts.map((x) => (
        <div key={x.term} className="flex gap-1">
          <dt className="text-muted-foreground print:text-black">{x.term}:</dt>
          <dd className="font-medium">{x.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Signature lines, each with its role, the name when known, and "স্বাক্ষর". */
export function SignatureLines({
  lines,
  className,
}: {
  lines: { role: string; name: string | null }[];
  className?: string;
}) {
  const t = useTranslations('hifz.print');
  return (
    <div
      className={cn(
        'hifz-print-keep mt-10 grid gap-16 text-sm',
        lines.length > 1 ? 'grid-cols-2' : 'grid-cols-1 sm:w-1/2 sm:justify-self-end',
        className,
      )}
    >
      {lines.map((x) => (
        <div
          key={x.role}
          className="flex flex-col items-center gap-0.5 border-t border-current pt-1 text-center"
          data-testid="hifz-print-signature"
        >
          <span className="font-medium">{x.role}</span>
          {x.name && <span>{x.name}</span>}
          <span className="text-muted-foreground text-xs print:text-black">{t('signature')}</span>
        </div>
      ))}
    </div>
  );
}

export function PrintedOn({ date }: { date: IsoDate }) {
  const t = useTranslations('hifz.print');
  const locale = useLocale() as Locale;
  return (
    <p className="text-muted-foreground text-right text-xs print:text-black">
      {t('printedOn', { date: formatDate(date, locale) })}
    </p>
  );
}
