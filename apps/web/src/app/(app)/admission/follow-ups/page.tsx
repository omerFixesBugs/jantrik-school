'use client';

import { useQuery } from '@tanstack/react-query';
import {
  formatCount,
  formatDate,
  type AdmissionLeadFollowUps,
  type AdmissionLeadListItem,
  type IsoDate,
} from '@jantrik/shared';
import { ListIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { LeadCard, useCounselors, useIsAdmissionAdmin } from '@/components/admission/lead-kit';
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { displayUserName } from '@/lib/names';

/**
 * Today's admission calls (phase 2 item 3, P2-3.10): the overdue and today's follow-ups with a
 * tap-to-call button each. A counselor sees their own; OWNER/ADMIN everyone's, or one counselor's.
 */
export default function FollowUpsPage() {
  return (
    <PageGate page="admissionFollowUps">
      <FollowUps />
    </PageGate>
  );
}

function FollowUps() {
  const t = useTranslations('admissions.leads');
  const tf = useTranslations('admissions.leads.followUps');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const admin = useIsAdmissionAdmin();
  const counselors = useCounselors(admin);
  const [counselorId, setCounselorId] = useState('');
  const params = new URLSearchParams();
  if (admin && counselorId) params.set('counselorId', counselorId);
  // The enquiries with no date, for the same counselor.
  const noDate = new URLSearchParams(params);
  noDate.set('followUp', 'none');
  const data = useQuery({
    queryKey: ['admission-lead-follow-ups', session?.tenant?.id, params.toString()],
    queryFn: () => client.api<AdmissionLeadFollowUps>(`/admission/leads/follow-ups?${params}`),
    placeholderData: (prev) => prev,
  });

  const group = (
    id: string,
    title: string,
    items: AdmissionLeadListItem[],
    empty: string,
    today: IsoDate,
  ) => (
    <section className="flex flex-col gap-3" aria-labelledby={id} data-testid={id}>
      <h2 id={id} className="text-lg font-semibold">
        {title}{' '}
        <span className="text-muted-foreground font-normal">
          ({formatCount(items.length, locale)})
        </span>
      </h2>
      {items.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-4 text-sm">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((lead) => (
            <LeadCard key={lead.id} lead={lead} today={today} showCounselor={admin} />
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-muted-foreground max-w-prose">
          {data.data
            ? tf('subtitle', { date: formatDate(data.data.today, locale, 'full') })
            : tf('subtitleShort')}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          {admin && (
            <SelectField
              id="follow-ups-counselor"
              label={t('filters.counselor')}
              value={counselorId}
              onChange={setCounselorId}
              placeholder={t('filters.allCounselors')}
              options={[
                { value: 'none', label: t('filters.unassigned') },
                ...(counselors.data ?? []).map((c) => ({
                  value: c.userId,
                  label: displayUserName(c, locale),
                })),
              ]}
            />
          )}
          <ButtonLink variant="outline" href="/admission/leads">
            <ListIcon aria-hidden />
            {tf('allLeads')}
          </ButtonLink>
        </div>
      </div>

      {data.isPending || !data.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : (
        <>
          {group(
            'follow-ups-overdue',
            tf('overdue'),
            data.data.overdue,
            tf('noneOverdue'),
            data.data.today,
          )}
          {group(
            'follow-ups-today',
            tf('today'),
            data.data.dueToday,
            tf('noneToday'),
            data.data.today,
          )}
          {data.data.withoutDate > 0 && (
            <p className="text-muted-foreground text-sm">
              <Link
                href={`/admission/leads?${noDate}`}
                className="hover:text-foreground underline underline-offset-4"
              >
                {tf('withoutDate', { count: formatCount(data.data.withoutDate, locale) })}
              </Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}
