'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatMonth,
  formatTaka,
  type BookState,
  type CollectorRef,
  type CollectorView,
  type DonationFundsResponse,
  type Month,
  type PledgeStatus,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { donationKeys } from '@/components/donations/kit';
import { SelectField } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';
import { useMeContext } from '@/lib/hooks';

/*
 * Monthly chanda and paper receipt books on the screens (build program item 6): the pieces the
 * chanda, receipts, books and report pages share.
 */

/** The institute's today (never the device's) and its month. */
export function useInstituteToday(): { today: string; month: Month } | null {
  const { data } = useMeContext();
  if (!data) return null;
  return { today: data.today, month: data.today.slice(0, 7) };
}

/** The funds (for the fund selects). */
export function useFunds() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: donationKeys.funds(session?.tenant?.id),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
}

/** The collectors (staff and named people), active ones first. */
export function useCollectors() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: donationKeys.collectors(session?.tenant?.id),
    queryFn: () => client.api<CollectorView[]>('/donations/collectors'),
  });
}

/** A collector's name in the UI language (a staff member's Bangla name in bn). */
export function useCollectorName() {
  const locale = useLocale() as Locale;
  return (c: Pick<CollectorRef, 'name' | 'nameBn'>) =>
    pick(locale, { nameBn: c.nameBn, nameEn: c.name });
}

/** A month as a select (labelled "অক্টোবর ২০২৬" in bn): never the browser's month picker. */
export function MonthSelect({
  id,
  label,
  value,
  onChange,
  months,
  placeholder,
  hint,
  required,
  className,
}: {
  id: string;
  label: string;
  value: Month | '';
  onChange: (month: Month | '') => void;
  months: readonly Month[];
  placeholder?: string;
  hint?: string;
  required?: boolean;
  className?: string;
}) {
  const locale = useLocale() as Locale;
  return (
    <SelectField
      id={id}
      label={label}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      hint={hint}
      required={required}
      className={className}
      options={months.map((m) => ({ value: m, label: formatMonth(m, locale) }))}
    />
  );
}

const STATUS_TONE: Record<PledgeStatus, PillTone> = {
  ACTIVE: 'success',
  PAUSED: 'warning',
  ENDED: 'neutral',
  NOT_STARTED: 'info',
};

/** Where a pledge stands this month: a word, never colour alone. */
export function PledgeStatusPill({ status }: { status: PledgeStatus }) {
  const t = useTranslations('donations.chanda.status');
  return (
    <Pill tone={STATUS_TONE[status]}>
      <span data-testid="pledge-status" data-status={status}>
        {t(status)}
      </span>
    </Pill>
  );
}

const BOOK_TONE: Record<BookState, PillTone> = {
  IN_STOCK: 'neutral',
  ISSUED: 'info',
  RETURNED: 'success',
};

/** Where a paper receipt book is: in the office, with a collector, or back. */
export function BookStatePill({ state }: { state: BookState }) {
  const t = useTranslations('donations.books.state');
  return (
    <Pill tone={BOOK_TONE[state]}>
      <span data-testid="book-state" data-state={state}>
        {t(state)}
      </span>
    </Pill>
  );
}

/** The paper's title block (only on paper): the institute, the list's title, its filters. */
export function PrintHeading({ title, lines = [] }: { title: string; lines?: ReactNode[] }) {
  const { data } = useMeContext();
  return (
    <div className="hidden print:block">
      <p className="text-lg font-semibold">{data?.tenant.name}</p>
      <p className="font-medium">{title}</p>
      {lines.map((line, i) => (
        <p key={i} className="text-sm">
          {line}
        </p>
      ))}
    </div>
  );
}

/** Signature lines on paper (the collector, the accountant, the head…). */
export function Signatures({ roles }: { roles: string[] }) {
  return (
    <div className="mt-16 hidden grid-cols-3 gap-8 print:grid" data-testid="signature-lines">
      {roles.map((role) => (
        <div key={role} className="border-foreground border-t pt-1 text-center text-sm">
          {role}
        </div>
      ))}
    </div>
  );
}

export const TH = 'px-3 py-2 text-start font-medium';
export const TH_END = 'px-3 py-2 text-end font-medium';
export const TD = 'px-3 py-2';

/** A table cell for money: right-aligned, blank for 0 when `blankZero`. */
export function MoneyCell({ paisa, blankZero = false }: { paisa: number; blankZero?: boolean }) {
  const locale = useLocale() as Locale;
  return (
    <td className="px-3 py-2 text-end whitespace-nowrap tabular-nums">
      {blankZero && paisa === 0 ? '' : formatTaka(paisa, locale)}
    </td>
  );
}

/** A label over a figure (money, counts), for summary rows. */
export function Figure({
  label,
  value,
  testId,
}: {
  label: string;
  value: ReactNode;
  testId?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="font-semibold tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
