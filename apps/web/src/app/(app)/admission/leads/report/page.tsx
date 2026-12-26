'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ADMISSION_LEAD_LIMITS,
  ADMISSION_LEAD_STAGES,
  addDays,
  formatCount,
  formatDate,
  type AdmissionLeadReport,
  type AdmissionLeadStageCounts,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { TextField } from '@/components/form-kit';
import { ManagerPageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

const TH = 'px-3 py-2 text-start font-medium';
const TH_END = 'px-3 py-2 text-end font-medium';
const TD_END = 'px-3 py-2 text-end tabular-nums';

/**
 * Enquiries by source and stage (OWNER/ADMIN, P2-3.9): those made in the range, how far each got,
 * and how many became applications.
 */
export default function LeadReportPage() {
  return (
    <ManagerPageGate page="admissionFollowUps">
      <ReportLoader />
    </ManagerPageGate>
  );
}

function ReportLoader() {
  const me = useMeContext();
  if (!me.data) return <Skeleton className="h-96 rounded-xl" />;
  return <Report today={me.data.today} />;
}

function Report({ today }: { today: string }) {
  const t = useTranslations('admissions.leads');
  const tr = useTranslations('admissions.leads.report');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const [from, setFrom] = useState(addDays(today, -29));
  const [to, setTo] = useState(today);
  const problem =
    !from || !to
      ? tr('pickBoth')
      : from > to
        ? tr('backwards')
        : to > addDays(from, ADMISSION_LEAD_LIMITS.reportDays - 1)
          ? tr('tooLong', { days: formatCount(ADMISSION_LEAD_LIMITS.reportDays, locale) })
          : null;
  const range = new URLSearchParams({ from, to });
  const report = useQuery({
    queryKey: ['admission-lead-report', session?.tenant?.id, from, to],
    queryFn: () => client.api<AdmissionLeadReport>(`/admission/leads/report?${range}`),
    enabled: problem === null,
    placeholderData: (prev) => prev,
  });
  const n = (v: number) => formatCount(v, locale);
  const pct = (v: number | null) => (v === null ? '—' : `${n(v)}%`);
  const stages = (c: AdmissionLeadStageCounts) =>
    ADMISSION_LEAD_STAGES.map((s) => (
      <td key={s} className={TD_END}>
        {c[s] ? n(c[s]) : ''}
      </td>
    ));

  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground max-w-prose">{tr('intro')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          id="report-from"
          label={tr('from')}
          type="date"
          value={from}
          onChange={setFrom}
          max={today}
        />
        <TextField id="report-to" label={tr('to')} type="date" value={to} onChange={setTo} />
      </div>
      {problem && <p className="text-destructive text-sm">{problem}</p>}

      {problem === null &&
        (report.isPending ? (
          <Skeleton className="h-64 rounded-xl" />
        ) : !report.data ? (
          <Alert>
            <AlertDescription>{describe(report.error)}</AlertDescription>
          </Alert>
        ) : report.data.total === 0 ? (
          <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
            {tr('empty', {
              from: formatDate(report.data.from, locale),
              to: formatDate(report.data.to, locale),
            })}
          </p>
        ) : (
          <>
            <p className="text-lg" data-testid="lead-report-summary">
              {tr('summary', {
                total: n(report.data.total),
                applied: n(report.data.byStage.APPLIED),
                percent: pct(report.data.conversionPercent),
              })}
            </p>
            <div className="bg-card overflow-x-auto rounded-xl border">
              <table className="w-full text-sm" data-testid="lead-report-table">
                <thead>
                  <tr className="border-b">
                    <th className={TH} scope="col">
                      {tr('source')}
                    </th>
                    <th className={TH_END} scope="col">
                      {tr('total')}
                    </th>
                    {ADMISSION_LEAD_STAGES.map((s) => (
                      <th key={s} className={TH_END} scope="col">
                        {t(`stage.${s}`)}
                      </th>
                    ))}
                    <th className={TH_END} scope="col">
                      {tr('conversion')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.data.rows.map((r) => (
                    <tr key={r.source.id} className="border-b" data-testid="lead-report-row">
                      <th className={`${TH} font-normal`} scope="row">
                        {displayName(r.source.nameBn, r.source.nameEn, locale)}
                        {!r.source.isActive && (
                          <span className="text-muted-foreground"> ({tr('off')})</span>
                        )}
                      </th>
                      <td className={TD_END}>{n(r.total)}</td>
                      {stages(r.byStage)}
                      <td className={TD_END}>{pct(r.conversionPercent)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="font-semibold">
                    <th className={TH} scope="row">
                      {tr('total')}
                    </th>
                    <td className={TD_END}>{n(report.data.total)}</td>
                    {stages(report.data.byStage)}
                    <td className={TD_END} data-testid="lead-report-conversion">
                      {pct(report.data.conversionPercent)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="text-muted-foreground text-sm">{tr('note')}</p>
          </>
        ))}
    </div>
  );
}
