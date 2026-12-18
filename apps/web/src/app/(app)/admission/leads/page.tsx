'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ADMISSION_LEAD_FOLLOW_UPS,
  ADMISSION_LEAD_LIMITS,
  ADMISSION_LEAD_STAGES,
  formatCount,
  type AdmissionLeadsPage,
} from '@jantrik/shared';
import {
  BarChart3Icon,
  DownloadIcon,
  ListOrderedIcon,
  PhoneForwardedIcon,
  PlusIcon,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import {
  LeadCard,
  useCounselors,
  useIsAdmissionAdmin,
  useLeadSources,
} from '@/components/admission/lead-kit';
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { useAuth } from '@/lib/auth/auth-provider';
import { displayName, displayUserName } from '@/lib/names';

/**
 * Admission enquiries (phase 2 item 3): OWNER/ADMIN see every one, with the counselor filter, the
 * CSV, the report and the sources; a counselor sees the enquiries assigned to them (the API narrows).
 */
export default function LeadsPage() {
  return (
    <PageGate page="admissionFollowUps">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <Leads />
      </Suspense>
    </PageGate>
  );
}

const oneOf = (v: string | null, allowed: readonly string[]): string =>
  v !== null && allowed.includes(v) ? v : '';

function Leads() {
  const t = useTranslations('admissions.leads');
  const tf = useTranslations('admissions.leads.filters');
  const locale = useLocale() as Locale;
  const search = useSearchParams();
  const { client, session } = useAuth();
  const admin = useIsAdmissionAdmin();
  const sources = useLeadSources();
  const counselors = useCounselors(admin);
  // Filters from the address only as values the API knows (anything else is no filter).
  const [stage, setStage] = useState(oneOf(search.get('stage'), ADMISSION_LEAD_STAGES));
  const [sourceId, setSourceId] = useState(idParam(search.get('sourceId')) ?? '');
  const [counselorId, setCounselorId] = useState(
    search.get('counselorId') === 'none' ? 'none' : (idParam(search.get('counselorId')) ?? ''),
  );
  const [followUp, setFollowUp] = useState(
    oneOf(search.get('followUp'), ADMISSION_LEAD_FOLLOW_UPS),
  );
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [csvError, setCsvError] = useState(false);

  const params = new URLSearchParams({ page: String(page), pageSize: '50' });
  if (stage) params.set('stage', stage);
  if (sourceId) params.set('sourceId', sourceId);
  if (admin && counselorId) params.set('counselorId', counselorId);
  if (followUp) params.set('followUp', followUp);
  if (q.trim()) params.set('q', q.trim());
  const list = useQuery({
    queryKey: ['admission-leads', session?.tenant?.id, params.toString()],
    queryFn: () => client.api<AdmissionLeadsPage>(`/admission/leads?${params}`),
    placeholderData: (prev) => prev,
  });
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  const reset =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setPage(1);
    };

  async function downloadCsv() {
    setCsvError(false);
    try {
      const p = new URLSearchParams(params);
      p.delete('page');
      p.delete('pageSize');
      p.set('locale', locale);
      const blob = await client.download(`/admission/leads/export.csv?${p}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'admission-enquiries.csv';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setCsvError(true);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-prose">
          {admin ? t('subtitle') : t('subtitleMine')}
        </p>
        <div className="flex flex-wrap gap-2">
          <ButtonLink variant="outline" href="/admission/follow-ups">
            <PhoneForwardedIcon aria-hidden />
            {t('followUpsLink')}
          </ButtonLink>
          {admin && (
            <>
              <ButtonLink variant="outline" href="/admission/leads/report">
                <BarChart3Icon aria-hidden />
                {t('reportLink')}
              </ButtonLink>
              <ButtonLink variant="outline" href="/admission/leads/sources">
                <ListOrderedIcon aria-hidden />
                {t('sourcesLink')}
              </ButtonLink>
              <ButtonLink href="/admission/leads/new" data-testid="new-lead">
                <PlusIcon aria-hidden />
                {t('newLead')}
              </ButtonLink>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          id="filter-stage"
          label={tf('stage')}
          value={stage}
          onChange={reset(setStage)}
          placeholder={tf('allStages')}
          options={ADMISSION_LEAD_STAGES.map((s) => ({ value: s, label: t(`stage.${s}`) }))}
        />
        <SelectField
          id="filter-follow-up"
          label={tf('followUp')}
          value={followUp}
          onChange={reset(setFollowUp)}
          placeholder={tf('anyFollowUp')}
          options={ADMISSION_LEAD_FOLLOW_UPS.map((f) => ({ value: f, label: t(`followUp.${f}`) }))}
        />
        <SelectField
          id="filter-source"
          label={tf('source')}
          value={sourceId}
          onChange={reset(setSourceId)}
          placeholder={tf('allSources')}
          options={(sources.data ?? []).map((s) => ({
            value: s.id,
            label: displayName(s.nameBn, s.nameEn, locale),
          }))}
        />
        {admin && (
          <SelectField
            id="filter-counselor"
            label={tf('counselor')}
            value={counselorId}
            onChange={reset(setCounselorId)}
            placeholder={tf('allCounselors')}
            options={[
              { value: 'none', label: tf('unassigned') },
              ...(counselors.data ?? []).map((c) => ({
                value: c.userId,
                label: displayUserName(c, locale),
              })),
            ]}
          />
        )}
        <TextField
          id="filter-q"
          label={tf('search')}
          value={q}
          onChange={reset(setQ)}
          type="search"
          inputMode="search"
          className="min-w-56 flex-1"
        />
        {admin && (
          <Button variant="outline" onClick={() => void downloadCsv()}>
            <DownloadIcon aria-hidden />
            {t('csv')}
          </Button>
        )}
      </div>
      {csvError && <p className="text-destructive text-sm">{t('csvFailed')}</p>}
      {admin && (list.data?.total ?? 0) > ADMISSION_LEAD_LIMITS.csvRows && (
        <p className="text-muted-foreground text-sm" data-testid="lead-csv-cut">
          {t('csvCut', { rows: formatCount(ADMISSION_LEAD_LIMITS.csvRows, locale) })}
        </p>
      )}

      {list.isPending ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : (list.data?.items ?? []).length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {admin ? t('empty') : t('emptyMine')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="lead-list">
          {list.data!.items.map((lead) => (
            <LeadCard key={lead.id} lead={lead} today={list.data!.today} showCounselor={admin} />
          ))}
        </ul>
      )}

      {list.data && pages > 1 && (
        <div className="flex items-center justify-between gap-2">
          <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t('prev')}
          </Button>
          <span className="text-muted-foreground text-sm">
            {t('page', { page: formatCount(page, locale), pages: formatCount(pages, locale) })}
          </span>
          <Button variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            {t('next')}
          </Button>
        </div>
      )}
    </div>
  );
}
