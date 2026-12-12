'use client';

import { useQuery } from '@tanstack/react-query';
import {
  type RosterExportKind,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupSection,
} from '@jantrik/shared';
import { DownloadIcon, TriangleAlertIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

// Ready Excel lists for the government's forms (workload item 4, docs/students.md): the board's
// registration data, the stipend list and the BANBEIS counts. OWNER and ADMIN. Every layout is a
// draft until checked against a real sample; the page and each file say so.

const LISTS: { kind: RosterExportKind; scope: 'class' | 'institute' }[] = [
  { kind: 'board-registration', scope: 'class' },
  { kind: 'stipend', scope: 'class' },
  { kind: 'banbeis', scope: 'institute' },
];

function useSetup<T>(path: string | null) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: ['roster-exports', tenantId, path],
    queryFn: () => client.api<T>(path!),
    enabled: !!path && !!tenantId,
  });
}

export default function RosterExportsPage() {
  return (
    <PageGate page="students">
      <RosterExports />
    </PageGate>
  );
}

function RosterExports() {
  const t = useTranslations('rosterExports');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const classLevel = label('class_level', 'Class', { inText: true });
  const section = label('section', 'Section', { inText: true });
  const { client } = useAuth();
  const describe = useErrorMessage();
  const years = useSetup<SetupAcademicYear[]>('/setup/academic-years');
  const levels = useSetup<SetupClassLevel[]>('/setup/class-levels');
  const [yearPicked, setYear] = useState('');
  const yearId = yearPicked || years.data?.find((y) => y.isCurrent)?.id || '';
  const sections = useSetup<SetupSection[]>(
    yearId ? `/setup/sections?academicYearId=${yearId}` : null,
  );
  const [classLevelId, setClassLevelId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [busy, setBusy] = useState<RosterExportKind | null>(null);
  const { data: context } = useMeContext();
  const isAdmin = context?.roles.some((r) => r === 'OWNER' || r === 'ADMIN') ?? false;

  const classOptions = (levels.data ?? [])
    .filter((l) => l.isActive)
    .map((l) => ({ value: l.id, label: displayName(l.nameBn, l.nameEn, locale) }));
  const sectionOptions = (sections.data ?? [])
    .filter((s) => s.classLevelId === classLevelId)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((s) => ({ value: s.id, label: s.name }));

  const download = async (kind: RosterExportKind, scope: 'class' | 'institute') => {
    const query = new URLSearchParams({ academicYearId: yearId });
    if (scope === 'class' && classLevelId) query.set('classLevelId', classLevelId);
    if (scope === 'class' && sectionId) query.set('sectionId', sectionId);
    setBusy(kind);
    try {
      const blob = await client.download(`/roster-exports/${kind}?${query}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${kind}.xlsx`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (e) {
      toast.error(describe(e));
    } finally {
      setBusy(null);
    }
  };

  if (context && !isAdmin) {
    return (
      <Alert>
        <AlertDescription>{t('adminOnly')}</AlertDescription>
      </Alert>
    );
  }
  if (years.isError || levels.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{describe(years.error ?? levels.error)}</AlertDescription>
      </Alert>
    );
  }
  if (!years.data || !levels.data) return <Skeleton className="rounded-card h-72" />;

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard id="roster-exports" title={t('title')} hint={t('hint')}>
        <Alert data-testid="roster-draft">
          <TriangleAlertIcon aria-hidden />
          <AlertDescription>{t('draft')}</AlertDescription>
        </Alert>
        <div className="grid gap-3 sm:grid-cols-3">
          <SelectField
            id="roster-year"
            label={label('academic_year', 'Academic Year')}
            value={yearId}
            onChange={(v) => {
              setYear(v);
              setSectionId('');
            }}
            options={years.data.map((y) => ({ value: y.id, label: y.name }))}
          />
          <SelectField
            id="roster-class"
            label={label('class_level', 'Class')}
            value={classLevelId}
            placeholder={t('allClasses', { classLevel })}
            onChange={(v) => {
              setClassLevelId(v);
              setSectionId('');
            }}
            options={[{ value: '', label: t('allClasses', { classLevel }) }, ...classOptions]}
          />
          <SelectField
            id="roster-section"
            label={label('section', 'Section')}
            value={sectionId}
            placeholder={t('allSections', { section })}
            onChange={setSectionId}
            options={[{ value: '', label: t('allSections', { section }) }, ...sectionOptions]}
            disabled={!classLevelId}
          />
        </div>
      </SectionCard>

      <ul className="grid gap-(--gap) md:grid-cols-3">
        {LISTS.map(({ kind, scope }) => (
          <li
            key={kind}
            data-slot="card"
            data-testid={`roster-${kind}`}
            className="bg-card rounded-card shadow-card flex flex-col gap-2 border p-(--panel-p)"
          >
            <h3 className="font-semibold">{t(`lists.${kind}.title`)}</h3>
            <p className="text-muted-foreground flex-1 text-sm">{t(`lists.${kind}.text`)}</p>
            <p className="text-muted-foreground text-xs">
              {scope === 'institute'
                ? t('wholeInstitute', { classLevel })
                : t('chosenClass', { classLevel, section })}
            </p>
            <Button
              variant="outline"
              onClick={() => void download(kind, scope)}
              disabled={!yearId || busy !== null}
              data-testid={`roster-download-${kind}`}
              className="self-start"
            >
              <DownloadIcon aria-hidden />
              {busy === kind ? t('preparing') : t('download')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
