'use client';

import {
  formatBdPhone,
  formatCount,
  formatDate,
  type LibraryMemberKind,
  type LibraryOverdue,
} from '@jantrik/shared';
import { DownloadIcon, PrinterIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import {
  BackLink,
  CallButton,
  LibraryNotice,
  MemberLink,
  MemberMeta,
  useLibraryAccess,
  useLibraryClasses,
  useLibraryError,
  useLibraryQuery,
} from '@/components/library/kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel, useMeContext } from '@/lib/hooks';
import { memberName } from '@/lib/library';
import { displayName } from '@/lib/names';

/**
 * The overdue list (P2-4.9): every book out past its due date, the latest first, with the member's
 * class and section (or role) and a guardian's phone to call; by member kind, class and section;
 * as CSV and printed. No fines and no SMS (left for later).
 */
export default function OverduePage() {
  return (
    <PageGate page="library">
      <OverdueGate />
    </PageGate>
  );
}

function OverdueGate() {
  const t = useTranslations('library.desk');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) return <LibraryNotice>{t('keepersOnly')}</LibraryNotice>;
  return <Overdue />;
}

type Kind = 'ALL' | LibraryMemberKind;

function Overdue() {
  const t = useTranslations('library.overdue');
  const tc = useTranslations('library.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const describe = useLibraryError();
  const { client } = useAuth();
  const { data: context } = useMeContext();
  const classes = useLibraryClasses();
  const [kind, setKind] = useState<Kind>('ALL');
  const [classLevelId, setClassLevelId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [csvError, setCsvError] = useState(false);
  const params = new URLSearchParams();
  if (kind !== 'ALL') params.set('kind', kind);
  if (kind !== 'STAFF' && classLevelId) params.set('classLevelId', classLevelId);
  if (kind !== 'STAFF' && sectionId) params.set('sectionId', sectionId);
  const list = useLibraryQuery<LibraryOverdue>(`/library/overdue?${params}`);
  const sections = classes.data?.find((c) => c.id === classLevelId)?.sections ?? [];

  async function downloadCsv() {
    setCsvError(false);
    try {
      const p = new URLSearchParams(params);
      p.set('locale', locale);
      const blob = await client.download(`/library/overdue.csv?${p}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'library-overdue.csv';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch {
      setCsvError(true);
    }
  }

  const rows = list.data?.rows ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href="/library" label={tc('back')} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void downloadCsv()} disabled={!rows.length}>
            <DownloadIcon aria-hidden />
            {t('csv')}
          </Button>
          <Button
            variant="outline"
            onClick={() => window.print()}
            disabled={!rows.length}
            data-testid="overdue-print"
          >
            <PrinterIcon aria-hidden />
            {t('print')}
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <SegmentedControl
          value={kind}
          onChange={setKind}
          label={t('kind')}
          options={[
            { value: 'ALL', label: t('everyone') },
            { value: 'STUDENT', label: tc('kind.STUDENT') },
            { value: 'STAFF', label: tc('kind.STAFF') },
          ]}
          testId="overdue-kind"
        />
        {kind !== 'STAFF' && (
          <>
            <SelectField
              id="overdue-class"
              label={label('class_level', 'Class')}
              value={classLevelId}
              onChange={(v) => {
                setClassLevelId(v);
                setSectionId('');
              }}
              placeholder={t('anyClass', {
                classLevel: label('class_level', 'Class', { inText: true }),
              })}
              options={(classes.data ?? []).map((c) => ({
                value: c.id,
                label: displayName(c.nameBn, c.nameEn, locale),
              }))}
            />
            <SelectField
              id="overdue-section"
              label={label('section', 'Section')}
              value={sectionId}
              onChange={setSectionId}
              placeholder={t('anySection', {
                section: label('section', 'Section', { inText: true }),
              })}
              options={sections.map((s) => ({ value: s.id, label: s.name }))}
              disabled={sections.length === 0}
            />
          </>
        )}
      </div>
      {csvError && <p className="text-destructive text-sm">{t('csvFailed')}</p>}
      {list.data?.truncated && (
        <p className="text-muted-foreground text-sm">
          {t('truncated', { rows: formatCount(rows.length, locale) })}
        </p>
      )}

      {list.isError ? (
        <LibraryNotice>{describe(list.error)}</LibraryNotice>
      ) : !list.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : rows.length === 0 ? (
        <p
          className="bg-card text-muted-foreground rounded-xl border p-6 text-center"
          data-testid="overdue-empty"
        >
          {t('empty')}
        </p>
      ) : (
        <>
          <p className="text-sm print:hidden" data-testid="overdue-count">
            {t('count', { count: formatCount(rows.length, locale) })}
          </p>
          <ul className="flex flex-col gap-2 print:hidden" data-testid="overdue-list">
            {rows.map((r) => (
              <li
                key={r.id}
                className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 shadow-xs"
                data-testid="overdue-row"
                data-accession={r.copy.accessionNo}
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <MemberLink member={r.member} />
                  <MemberMeta member={r.member} roles={r.roles} />
                  <span className="text-sm break-words">
                    {r.title.title} · <span className="font-mono">{r.copy.accessionNo}</span>
                  </span>
                  <span className="text-destructive text-sm font-medium" data-testid="overdue-days">
                    {tc('late', {
                      days: formatCount(r.daysOverdue, locale),
                      date: formatDate(r.dueOn, locale, 'medium'),
                    })}
                  </span>
                </span>
                {r.guardianPhone && (
                  <CallButton phone={r.guardianPhone} name={memberName(r.member, locale)} />
                )}
              </li>
            ))}
          </ul>
          <article className="library-print library-print-overdue print-area hidden flex-col gap-3 print:flex">
            <header className="flex flex-col items-center gap-1 text-center">
              <p className="text-xl font-semibold">{context?.tenant.name}</p>
              <h1 className="text-lg font-semibold">{t('printTitle')}</h1>
              <p className="text-sm">
                {t('printDate', { date: formatDate(list.data.today, locale, 'medium') })}
              </p>
            </header>
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b-2 border-current">
                  <th className="px-1 py-1 text-start">{t('colMember')}</th>
                  <th className="px-1 py-1 text-start">{t('colBook')}</th>
                  <th className="px-1 py-1 text-start">{t('colDue')}</th>
                  <th className="px-1 py-1 text-start">{t('colPhone')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b align-top">
                    <td className="px-1 py-1">
                      {memberName(r.member, locale)}
                      <br />
                      <MemberMeta member={r.member} roles={r.roles} />
                    </td>
                    <td className="px-1 py-1">
                      {r.title.title}
                      <br />
                      <span className="font-mono">{r.copy.accessionNo}</span>
                    </td>
                    <td className="px-1 py-1">
                      {formatDate(r.dueOn, locale, 'medium')}
                      <br />
                      {t('daysLate', { days: formatCount(r.daysOverdue, locale) })}
                    </td>
                    <td className="px-1 py-1 font-mono">
                      {r.guardianPhone ? formatBdPhone(r.guardianPhone) : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </>
      )}
    </div>
  );
}
