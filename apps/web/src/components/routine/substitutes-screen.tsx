'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  type RoutineSubstitutionView,
  type SubstitutePeriodView,
  type SubstitutesDay,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Pill } from '@/components/kit/pill';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { displayName } from '@/lib/names';
import { routineKeys } from './queries';
import { personName, usePeriodWords, useSectionText } from './text';

// Substitute teachers (workload item 8, docs/routine.md → Substitutes; OWNER/ADMIN): for a date,
// the periods of teachers on leave, free teachers to take them (one tap assigns), and the ones
// left behind by a teacher back or a routine edit (SB-3).

/** The form kit's card, without the kit (its words are not in the routine's messages). */
function Card({
  id,
  title,
  hint,
  children,
}: {
  id: string;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <section
      className="bg-card rounded-card shadow-card flex min-w-0 flex-col gap-4 border p-(--panel-p)"
      aria-labelledby={`${id}-title`}
      data-testid={id}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h2 id={`${id}-title`} className="text-base font-semibold break-words">
          {title}
        </h2>
        <p className="text-muted-foreground text-sm">{hint}</p>
      </div>
      {children}
    </section>
  );
}

const ERRORS = [
  'DAY_OFF',
  'NOT_ON_LEAVE',
  'SUBSTITUTE_AWAY',
  'SUBSTITUTE_BUSY',
  'SAME_TEACHER',
  'NOT_STAFF',
  'ROUTINE_CHANGED',
];

function useExplain() {
  const t = useTranslations('routine.substitutes.errors');
  return (e: unknown) =>
    e instanceof ApiError && e.code && ERRORS.includes(e.code) ? t(e.code) : t('generic');
}

export function SubstitutesScreen() {
  const t = useTranslations('routine.substitutes');
  const params = useSearchParams();
  const router = useRouter();
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const date = params.get('date');
  const key = [...routineKeys.all(tenantId), 'substitutes', date ?? 'today'] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      client.api<SubstitutesDay>(
        `/routine/substitutes${date ? `?${new URLSearchParams({ date })}` : ''}`,
      ),
    enabled: !!tenantId,
  });
  const explain = useExplain();

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <p className="text-muted-foreground text-sm">{t('hint')}</p>
        </div>
        <label className="flex w-44 flex-col gap-1 text-sm font-medium">
          {t('date')}
          <Input
            id="substitutes-date"
            type="date"
            className="min-h-11"
            value={date ?? q.data?.date ?? ''}
            onChange={(e) =>
              router.replace(
                `/routine/substitutes${e.target.value ? `?${new URLSearchParams({ date: e.target.value })}` : ''}`,
              )
            }
          />
        </label>
      </header>
      {q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(q.error)}</AlertDescription>
        </Alert>
      ) : !q.data ? (
        <Skeleton className="rounded-card h-72" />
      ) : (
        <Day day={q.data} />
      )}
    </div>
  );
}

function Day({ day }: { day: SubstitutesDay }) {
  const t = useTranslations('routine.substitutes');
  return (
    <>
      {day.off ? (
        <p className="text-muted-foreground">{t(`off.${day.off}`)}</p>
      ) : (
        <Card id="substitute-periods" title={t('periods.title')} hint={t('periods.hint')}>
          {day.periods.length === 0 ? (
            <p className="text-muted-foreground text-sm" data-testid="substitutes-none">
              {day.version ? t('periods.none') : t('periods.noRoutine')}
            </p>
          ) : (
            <ul className="flex flex-col divide-y">
              {day.periods.map((p) => (
                <PeriodRow key={p.entryId} date={day.date} period={p} />
              ))}
            </ul>
          )}
        </Card>
      )}
      {/* Shown on a day off too: a holiday declared after the assignments leaves them here. */}
      {day.stale.length > 0 && (
        <Card id="substitute-stale" title={t('stale.title')} hint={t('stale.hint')}>
          <ul className="flex flex-col divide-y">
            {day.stale.map((s) => (
              <StaleRow key={s.id} sub={s} />
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function useSubstituteWrite() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const explain = useExplain();
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: routineKeys.all(session?.tenant?.id) });
  const assign = useMutation({
    mutationFn: (body: { date: string; entryId: string; substituteId: string }) =>
      client.api<SubstitutesDay>('/routine/substitutes', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    onSuccess: refresh,
    onError: (e) => toast.error(explain(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => client.api(`/routine/substitutes/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast.error(explain(e)),
  });
  return { assign, remove };
}

function PeriodRow({ date, period: p }: { date: string; period: SubstitutePeriodView }) {
  const t = useTranslations('routine.substitutes');
  const locale = useLocale() as Locale;
  const words = usePeriodWords();
  const sectionText = useSectionText();
  const { assign, remove } = useSubstituteWrite();
  const busy = assign.isPending || remove.isPending;
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="substitute-period">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-numeric text-sm font-semibold">
          {words.time(p.period.startTime, p.period.endTime)}
        </span>
        <span className="font-medium">
          {[
            p.subject ? displayName(p.subject.nameBn, p.subject.nameEn, locale) : null,
            sectionText(p.section),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="text-muted-foreground text-sm">
          {t('away', { name: personName(p.teacher, locale) })}
        </span>
        {p.leave === 'PENDING' && <Pill tone="warning">{t('pending')}</Pill>}
      </div>
      {p.substitution ? (
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone="success" data-testid="substitute-assigned">
            {t('assigned', { name: personName(p.substitution.substitute, locale) })}
          </Pill>
          {p.substitution.substituteAway && <Pill tone="warning">{t('substituteAway')}</Pill>}
          {p.substitution.substituteBusy && <Pill tone="warning">{t('substituteBusy')}</Pill>}
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11"
            disabled={busy}
            onClick={() => remove.mutate(p.substitution!.id)}
          >
            {t('remove')}
          </Button>
        </div>
      ) : null}
      {p.suggestions.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground text-xs">
            {p.substitution ? t('change') : t('suggestions')}
          </span>
          <div className="flex flex-wrap gap-2">
            {p.suggestions.map((s) => (
              <Button
                key={s.id}
                variant="outline"
                size="sm"
                className="min-h-11 flex-col items-start gap-0 py-1"
                disabled={busy}
                onClick={() => assign.mutate({ date, entryId: p.entryId, substituteId: s.id })}
                data-testid="substitute-suggestion"
              >
                <span className="font-medium">{personName(s, locale)}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {[
                    t('load', { count: formatCount(s.periodsToday, locale) }),
                    t('week', { count: formatCount(s.weekSubstitutions, locale) }),
                    s.sameSubject ? t('sameSubject') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
      {p.leave === 'APPROVED' && !p.substitution && p.suggestions.length === 0 && (
        <p className="text-muted-foreground text-sm">{t('nobodyFree')}</p>
      )}
    </li>
  );
}

function StaleRow({ sub }: { sub: RoutineSubstitutionView }) {
  const t = useTranslations('routine.substitutes');
  const locale = useLocale() as Locale;
  const words = usePeriodWords();
  const sectionText = useSectionText();
  const { remove } = useSubstituteWrite();
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0"
      data-testid="substitute-stale"
    >
      <span className="font-numeric text-sm font-semibold">
        {words.time(sub.startTime, sub.endTime)}
      </span>
      <span className="font-medium">{sectionText(sub.section)}</span>
      <span className="text-muted-foreground text-sm">
        {t('staleLine', {
          substitute: personName(sub.substitute, locale),
          teacher: personName(sub.absentTeacher, locale),
        })}
      </span>
      {sub.teacherBack && <Pill tone="info">{t('teacherBack')}</Pill>}
      {sub.routineChanged && <Pill tone="warning">{t('routineChanged')}</Pill>}
      {sub.substituteAway && <Pill tone="warning">{t('substituteAway')}</Pill>}
      {sub.substituteBusy && <Pill tone="warning">{t('substituteBusy')}</Pill>}
      <Button
        variant="outline"
        size="sm"
        className="ms-auto min-h-11"
        disabled={remove.isPending}
        onClick={() => remove.mutate(sub.id)}
      >
        {t('remove')}
      </Button>
    </li>
  );
}
