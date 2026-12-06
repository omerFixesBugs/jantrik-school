'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  dateToDb,
  formatBanglaCalendarDate,
  formatDate,
  formatHijriDate,
  hijriAcademicYearName,
  proposeHijriYear,
  toBanglaDigits,
  type AcademicYearCalendar,
  type CalendarSettings,
  type HijriAdjustDays,
  type MeContext,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, ToggleField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { SetupPage, useSetupErrorMessage } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';

const ADJUST = { '-1': -1, '0': 0, '1': 1 } as const satisfies Record<string, HijriAdjustDays>;
type AdjustKey = keyof typeof ADJUST;

/**
 * The Hijri date beside the English and Bangla dates (madrasa pack 1c, docs/calendar.md): on or
 * off, and the institute's day (−1, 0, +1) when its area's moon sighting differs; and whether new
 * academic years are proposed by the Hijri calendar (build program item 1). Owners and admins;
 * everyone in the institute sees the result.
 */
export default function CalendarSettingsPage() {
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const settings = useQuery({
    queryKey: ['calendar-settings', session?.tenant?.id],
    queryFn: () => client.api<CalendarSettings>('/setup/calendar'),
  });
  return (
    <SetupPage tab="calendar">
      {settings.isPending ? (
        <Skeleton className="h-72 rounded-xl" />
      ) : settings.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(settings.error)}</AlertDescription>
        </Alert>
      ) : (
        <CalendarForm initial={settings.data} />
      )}
    </SetupPage>
  );
}

function CalendarForm({ initial }: { initial: CalendarSettings }) {
  const t = useTranslations('calendarSettings');
  const locale = useLocale() as Locale;
  const message = useSetupErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const label = useLabel();
  const { data: context } = useMeContext();
  const [show, setShow] = useState(initial.showHijri);
  const [adjust, setAdjust] = useState<AdjustKey>(String(initial.hijriAdjustDays) as AdjustKey);
  const [yearCalendar, setYearCalendar] = useState<AcademicYearCalendar>(
    initial.academicYearCalendar,
  );
  const year = label('academic_year', 'Academic Year', { inText: true });
  const tenantId = session?.tenant?.id;
  const save = useMutation({
    mutationFn: () =>
      client.api<CalendarSettings>('/setup/calendar', {
        method: 'PUT',
        json: {
          showHijri: show,
          hijriAdjustDays: ADJUST[adjust],
          academicYearCalendar: yearCalendar,
        },
      }),
    onSuccess: (next) => {
      queryClient.setQueryData(['calendar-settings', tenantId], next);
      // Every screen formats from the context: show the new day at once.
      queryClient.setQueryData<MeContext>(['me-context', tenantId], (c) =>
        c ? { ...c, calendar: next } : c,
      );
      toast.success(t('saved'));
    },
    onError: (e) => toast.error(message(e)),
  });
  // Today is the server's (phones often have the wrong date).
  const today = context?.today ?? null;
  const preview = today ? formatHijriDate(today, ADJUST[adjust], locale) : null;
  // What "next year" would propose: the Hijri year after the current one, or with no current
  // year the one in progress (as the year dialog).
  const currentYear = context?.academicYear ?? null;
  const hijriYear =
    today && yearCalendar === 'HIJRI'
      ? proposeHijriYear(currentYear ? { after: currentYear } : { today }, ADJUST[adjust])
      : null;
  // Stored as the dialog proposes it (ASCII digits, the institute's era word), shown in this
  // screen's digits.
  const hijriName = (h: number) => {
    const name = hijriAcademicYearName(h, context?.tenant.defaultLocale ?? locale);
    return locale === 'bn' ? toBanglaDigits(name) : name;
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      data-testid="calendar-form"
    >
      <SectionCard id="setup-calendar" title={t('title')} hint={t('hint')}>
        <ToggleField
          id="show-hijri"
          checked={show}
          onChange={setShow}
          label={t('show')}
          hint={t('showHint')}
        />
        <div className="flex flex-col gap-2">
          <span aria-hidden className="font-medium">
            {t('adjust')}
          </span>
          <SegmentedControl
            value={adjust}
            onChange={setAdjust}
            label={t('adjust')}
            describedBy="hijri-adjust-hint"
            testId="hijri-adjust"
            className="w-fit max-w-full"
            options={[
              { value: '-1', label: t('minus') },
              { value: '0', label: t('none') },
              { value: '1', label: t('plus') },
            ]}
          />
          <p id="hijri-adjust-hint" className="text-muted-foreground text-sm">
            {t('adjustHint')}
          </p>
        </div>
        <div
          className="bg-canvas flex flex-col gap-1 rounded-lg border p-3"
          data-testid="hijri-preview"
          aria-live="polite"
        >
          <span className="text-muted-foreground text-xs font-medium">{t('preview')}</span>
          {today && (
            <>
              <p className="text-muted-foreground text-sm">
                {formatDate(dateToDb(today), locale, 'full')} ·{' '}
                {formatBanglaCalendarDate(dateToDb(today), locale)}
              </p>
              <p className="text-lg font-semibold" data-testid="hijri-preview-date">
                {preview ?? t('outside')}
              </p>
            </>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <span aria-hidden className="font-medium">
            {t('yearCalendar', { year })}
          </span>
          <SegmentedControl
            value={yearCalendar}
            onChange={setYearCalendar}
            label={t('yearCalendar', { year })}
            describedBy="year-calendar-hint"
            testId="year-calendar"
            className="w-fit max-w-full"
            options={[
              { value: 'GREGORIAN', label: t('yearGregorian') },
              { value: 'HIJRI', label: t('yearHijri') },
            ]}
          />
          <p id="year-calendar-hint" className="text-muted-foreground text-sm">
            {t('yearCalendarHint', { year })}
          </p>
          {hijriYear && (
            <p
              className="text-sm font-medium"
              data-testid="year-calendar-preview"
              aria-live="polite"
            >
              {t('yearPreview', {
                year,
                name: hijriName(hijriYear.hijriYear),
                start: formatDate(dateToDb(hijriYear.startDate), locale),
                end: formatDate(dateToDb(hijriYear.endDate), locale),
              })}
            </p>
          )}
        </div>
        <Button type="submit" className="w-fit" disabled={save.isPending}>
          {t('save')}
        </Button>
      </SectionCard>
    </form>
  );
}
