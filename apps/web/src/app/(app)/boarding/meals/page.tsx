'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  type KitchenCountView,
  type MealAbsenceSheet,
  type MealKind,
} from '@jantrik/shared';
import { UtensilsIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  BoardingTabs,
  boardingKeys,
  useBoardingError,
  useBoardingRoles,
  useStudentName,
} from '@/components/boarding/kit';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { SectionCard, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { cn } from '@/lib/utils';

export default function BoardingMealsPage() {
  return (
    <PageGate page="boarding">
      <div className="flex flex-col gap-(--section-gap)">
        <BoardingTabs />
        <Meals />
      </div>
    </PageGate>
  );
}

/**
 * Meals and the kitchen (MB-10, MB-16): how many eat each meal on a day, and the absence sheet
 * (phone first: one tap marks a member absent for a meal, another removes it; no money moves).
 */
function Meals() {
  const t = useTranslations('boarding.meals');
  const tMeal = useTranslations('boarding.meal');
  const tCommon = useTranslations('boarding.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useBoardingRoles();
  const describe = useBoardingError();
  const name = useStudentName();
  const queryClient = useQueryClient();
  const [date, setDate] = useState('');
  const query = date ? `?date=${date}` : '';
  const sheet = useQuery({
    queryKey: boardingKeys.sheet(tenantId, date),
    queryFn: () => client.api<MealAbsenceSheet>(`/boarding/absences${query}`),
  });
  const kitchen = useQuery({
    queryKey: boardingKeys.kitchen(tenantId, date),
    queryFn: () => client.api<KitchenCountView>(`/boarding/kitchen${query}`),
  });
  const [busy, setBusy] = useState<string | null>(null);

  if (sheet.isPending || kitchen.isPending) return <Skeleton className="h-96 w-full" />;
  if (sheet.isError || kitchen.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(sheet.error ?? kitchen.error)}`}
        onRetry={() => {
          void sheet.refetch();
          void kitchen.refetch();
        }}
      />
    );
  }
  const day = sheet.data.date;
  const absentId = (studentId: string, meal: MealKind) =>
    sheet.data.absences.find((a) => a.student.id === studentId && a.meal === meal)?.id ?? null;

  const toggle = async (studentId: string, meal: MealKind) => {
    const key = `${studentId}:${meal}`;
    setBusy(key);
    try {
      const existing = absentId(studentId, meal);
      if (existing) {
        await client.api(`/boarding/absences/${existing}`, { method: 'DELETE' });
        toast.success(t('absentRemoved'));
      } else {
        await client.api('/boarding/absences', {
          method: 'POST',
          json: { studentId, date: day, meal },
        });
        toast.success(t('absentMarked'));
      }
      await queryClient.invalidateQueries({ queryKey: ['boarding'] });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="boarding-meals">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('subtitle')}</p>
        </div>
        <TextField
          id="meals-date"
          type="date"
          label={t('date')}
          value={day}
          onChange={setDate}
          className="w-full sm:w-56"
        />
      </div>

      <SectionCard id="boarding-kitchen" title={t('kitchen')}>
        {kitchen.data.meals.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('noPlans')}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-(--gap) sm:grid-cols-3">
            {kitchen.data.meals.map((m) => (
              <li
                key={m.meal}
                className="bg-muted/40 flex flex-col gap-1 rounded-xl border p-3"
                data-testid="kitchen-meal"
                data-meal={m.meal}
              >
                <span className="text-sm font-medium">{tMeal(m.meal)}</span>
                <span className="text-3xl font-semibold tabular-nums" data-testid="kitchen-count">
                  {formatCount(m.count, locale)}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t('members', { count: formatCount(m.members, locale) })} ·{' '}
                  {t('absent', { count: formatCount(m.absent, locale) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        id="boarding-sheet"
        title={t('sheet')}
        hint={manages ? t('sheetHint') : undefined}
      >
        {sheet.data.members.length === 0 ? (
          <EmptyState icon={UtensilsIcon} title={t('noPlans')} />
        ) : (
          <ul className="divide-y rounded-md border">
            {sheet.data.members.map((m) => (
              <li key={m.student.id} className="flex flex-col gap-2 p-3" data-testid="sheet-member">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium wrap-break-word">{name(m.student)}</span>
                  <span className="text-muted-foreground font-mono text-xs">
                    {m.student.studentCode}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {m.meals.map((meal) => {
                    const absent = absentId(m.student.id, meal) !== null;
                    return (
                      <button
                        key={meal}
                        type="button"
                        disabled={!manages || busy === `${m.student.id}:${meal}`}
                        aria-pressed={absent}
                        aria-label={absent ? t('absentLabel', { meal: tMeal(meal) }) : tMeal(meal)}
                        onClick={() => void toggle(m.student.id, meal)}
                        className={cn(
                          'min-h-(--control-h) rounded-full border px-3 text-sm font-medium transition-colors',
                          'focus-visible:ring-ring focus-visible:ring-3 focus-visible:outline-none disabled:opacity-60',
                          absent
                            ? 'border-destructive/40 bg-destructive-soft text-destructive line-through'
                            : 'bg-card hover:bg-muted',
                        )}
                      >
                        {tMeal(meal)}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
