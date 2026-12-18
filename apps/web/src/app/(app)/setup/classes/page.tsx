'use client';

import {
  formatCount,
  type SetupAcademicYear,
  type SetupClassLevel,
  type SetupDepartment,
  type SetupSection,
  type SetupShift,
} from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ArabicName } from '@/components/arabic-name';
import { InactiveBadge, SectionCard, SelectField } from '@/components/form-kit';
import { CodeNameDialog } from '@/components/setup/code-name-dialog';
import {
  ConfirmDialog,
  RowActions,
  SetupPage,
  useSetupMutation,
  useSetupQuery,
} from '@/components/setup/setup-kit';
import { SectionDialog } from '@/components/setup/section-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { cn } from '@/lib/utils';

type Dialog =
  | { kind: 'class'; item: SetupClassLevel | null }
  | { kind: 'section'; classLevel: SetupClassLevel; item: SetupSection | null }
  | { kind: 'delete-class'; item: SetupClassLevel }
  | { kind: 'delete-section'; item: SetupSection; name: string }
  | null;

/**
 * Class levels, and their sections in the chosen academic year; grouped under their departments
 * once a class has one (build program item 1), in the departments' order.
 */
export default function ClassesPage() {
  const t = useTranslations('setup');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const describe = useErrorMessage();
  const { client } = useAuth();
  // Whether a class's sections are Hifz halaqas matters only while the institute runs HIFZ.
  const hifzOn = useMeContext().data?.modules.includes('HIFZ') ?? false;
  const years = useSetupQuery<SetupAcademicYear[]>('/setup/academic-years');
  const classLevels = useSetupQuery<SetupClassLevel[]>('/setup/class-levels');
  const shifts = useSetupQuery<SetupShift[]>('/setup/shifts');
  const departments = useSetupQuery<SetupDepartment[]>('/setup/departments');
  const [yearId, setYearId] = useState<string | null>(null);
  const year =
    years.data?.find((y) => y.id === yearId) ??
    years.data?.find((y) => y.isCurrent) ??
    years.data?.[0];
  const sections = useSetupQuery<SetupSection[]>(
    year ? `/setup/sections?academicYearId=${year.id}` : null,
  );
  const [dialog, setDialog] = useState<Dialog>(null);
  const classLabel = label('class_level', 'Class');
  const sectionLabel = label('section', 'Section');
  const sectionInText = label('section', 'Section', { inText: true });

  const toggleClass = useSetupMutation(
    (c: SetupClassLevel) =>
      client.api(`/setup/class-levels/${c.id}`, {
        method: 'PATCH',
        json: { isActive: !c.isActive },
      }),
    { success: t('saved') },
  );
  const toggleSection = useSetupMutation(
    (s: SetupSection) =>
      client.api(`/setup/sections/${s.id}`, { method: 'PATCH', json: { isActive: !s.isActive } }),
    { success: t('saved') },
  );
  const removeClass = useSetupMutation(
    (c: SetupClassLevel) => client.api(`/setup/class-levels/${c.id}`, { method: 'DELETE' }),
    { success: t('deleted'), onSuccess: () => setDialog(null) },
  );
  const removeSection = useSetupMutation(
    (s: SetupSection) => client.api(`/setup/sections/${s.id}`, { method: 'DELETE' }),
    { success: t('deleted'), onSuccess: () => setDialog(null) },
  );

  const shiftName = (id: string | null) => {
    const s = shifts.data?.find((x) => x.id === id);
    return s ? displayName(s.nameBn, s.nameEn, locale) : null;
  };
  const error = years.error ?? classLevels.error;

  // The groups: one per department in use, in the departments' order, then the classes without
  // one (or whose department did not load). No heading at all while no class has a department.
  const allClasses = classLevels.data ?? [];
  const departmentList = departments.data ?? [];
  const known = new Set(departmentList.map((d) => d.id));
  const grouped = departmentList.length > 0 && allClasses.some((c) => c.departmentId);
  const groups: { key: string; department: SetupDepartment | null; classes: SetupClassLevel[] }[] =
    grouped
      ? [
          ...departmentList.map((d) => ({
            key: d.id,
            department: d,
            classes: allClasses.filter((c) => c.departmentId === d.id),
          })),
          {
            key: 'none',
            department: null,
            classes: allClasses.filter((c) => !c.departmentId || !known.has(c.departmentId)),
          },
        ].filter((g) => g.classes.length > 0)
      : [{ key: 'all', department: null, classes: allClasses }];
  const departmentInText = label('department', 'Department', { inText: true });

  return (
    <SetupPage tab="classes">
      <SectionCard
        id="setup-classes"
        title={t('tabClasses', { classLevel: classLabel, section: sectionInText })}
        hint={t('classesHint', { section: sectionInText })}
        actions={
          <Button onClick={() => setDialog({ kind: 'class', item: null })} data-testid="add-class">
            <PlusIcon aria-hidden />
            {t('addNamed', { name: classLabel })}
          </Button>
        }
      >
        {years.data && years.data.length > 1 && (
          <SelectField
            id="classes-year"
            label={label('academic_year', 'Academic Year')}
            className="sm:max-w-xs"
            value={year?.id ?? ''}
            onChange={setYearId}
            options={years.data.map((y) => ({
              value: y.id,
              label: y.isCurrent ? `${y.name} (${t('current')})` : y.name,
            }))}
          />
        )}
        {years.isPending || classLevels.isPending || departments.isPending ? (
          <Skeleton className="h-48" />
        ) : error ? (
          <Alert variant="destructive">
            <AlertDescription>{describe(error)}</AlertDescription>
          </Alert>
        ) : !year ? (
          <p className="text-muted-foreground text-sm">{t('noYearYet')}</p>
        ) : (
          <div className="flex flex-col gap-4" data-testid="class-list">
            {groups.map((g) => (
              <section
                key={g.key}
                className="flex flex-col gap-2"
                aria-labelledby={grouped ? `department-${g.key}` : undefined}
                data-testid="department-group"
              >
                {grouped && (
                  <h3
                    id={`department-${g.key}`}
                    className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm font-semibold"
                    data-testid="department-heading"
                  >
                    {g.department ? (
                      <>
                        <span className="break-words">
                          {displayName(g.department.nameBn, g.department.nameEn, locale)}
                        </span>
                        <ArabicName value={g.department.nameAr} className="ms-0" />
                        <InactiveBadge active={g.department.isActive} />
                      </>
                    ) : (
                      t('withoutDepartment', { department: departmentInText })
                    )}
                  </h3>
                )}
                <ul className="flex flex-col gap-3">
                  {g.classes.map((c) => {
                    const name = displayName(c.nameBn, c.nameEn, locale);
                    const mine = (sections.data ?? []).filter((s) => s.classLevelId === c.id);
                    return (
                      <li
                        key={c.id}
                        className={cn(
                          'flex flex-col gap-2 rounded-lg border p-3',
                          !c.isActive && 'bg-muted/40',
                        )}
                        data-testid="class-row"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                            <span className="font-semibold break-words">{name}</span>
                            <ArabicName value={c.nameAr} className="ms-0" />
                            <span className="text-muted-foreground font-mono text-xs" dir="ltr">
                              {c.code}
                            </span>
                            <InactiveBadge active={c.isActive} />
                          </span>
                          {c.isActive && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setDialog({ kind: 'section', classLevel: c, item: null })
                              }
                            >
                              <PlusIcon aria-hidden />
                              {sectionLabel}
                            </Button>
                          )}
                          <RowActions
                            name={name}
                            active={c.isActive}
                            inUse={
                              c.usage.sections +
                                c.usage.subjects +
                                c.usage.enrolments +
                                c.usage.boardMarhalas +
                                c.usage.admissionLeads >
                              0
                            }
                            onEdit={() => setDialog({ kind: 'class', item: c })}
                            onToggleActive={() => toggleClass.mutate(c)}
                            onDelete={() => setDialog({ kind: 'delete-class', item: c })}
                          />
                        </div>
                        {mine.length === 0 ? (
                          <p className="text-muted-foreground text-sm">
                            {t('noSections', { section: sectionInText })}
                          </p>
                        ) : (
                          <ul className="flex flex-col divide-y rounded-md border">
                            {mine.map((s) => {
                              const shift = shiftName(s.shiftId);
                              const sectionName = `${name}, ${s.name}`;
                              return (
                                <li
                                  key={s.id}
                                  className="flex items-center gap-2 px-3 py-2"
                                  data-testid="section-row"
                                >
                                  <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="flex flex-wrap items-center gap-2">
                                      <span className="font-medium break-words">{s.name}</span>
                                      <InactiveBadge active={s.isActive} />
                                    </span>
                                    <span className="text-muted-foreground text-sm break-words">
                                      {[
                                        t('studentsCount', {
                                          count: formatCount(s.usage.enrolments, locale),
                                          n: s.usage.enrolments,
                                        }),
                                        s.capacity !== null
                                          ? t('capacityOf', {
                                              count: formatCount(s.capacity, locale),
                                            })
                                          : null,
                                        shift,
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                  </span>
                                  <RowActions
                                    name={sectionName}
                                    active={s.isActive}
                                    inUse={
                                      s.usage.enrolments +
                                        s.usage.attendance +
                                        s.usage.teachers +
                                        s.usage.subjectTeachers +
                                        s.usage.routine +
                                        s.usage.diary +
                                        s.usage.assessments >
                                      0
                                    }
                                    onEdit={() =>
                                      setDialog({ kind: 'section', classLevel: c, item: s })
                                    }
                                    onToggleActive={() => toggleSection.mutate(s)}
                                    onDelete={() =>
                                      setDialog({
                                        kind: 'delete-section',
                                        item: s,
                                        name: sectionName,
                                      })
                                    }
                                  />
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </SectionCard>

      {dialog?.kind === 'class' && (
        <CodeNameDialog
          path="/setup/class-levels"
          item={dialog.item}
          title={
            dialog.item
              ? t('editTitle', {
                  name: displayName(dialog.item.nameBn, dialog.item.nameEn, locale),
                })
              : t('addNamed', { name: classLabel })
          }
          codeHint={t('codeHintClass')}
          onClose={() => setDialog(null)}
          withArabic
          withHifz={hifzOn}
          departments={departments.data}
        />
      )}
      {dialog?.kind === 'section' && year && (
        <SectionDialog
          yearId={year.id}
          classLevel={dialog.classLevel}
          item={dialog.item}
          shifts={(shifts.data ?? []).filter((s) => s.isActive || s.id === dialog.item?.shiftId)}
          onClose={() => setDialog(null)}
        />
      )}
      <ConfirmDialog
        open={dialog?.kind === 'delete-class'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={
          dialog?.kind === 'delete-class'
            ? t('deleteTitle', {
                name: displayName(dialog.item.nameBn, dialog.item.nameEn, locale),
              })
            : ''
        }
        confirmLabel={t('delete')}
        pending={removeClass.isPending}
        onConfirm={() => dialog?.kind === 'delete-class' && removeClass.mutate(dialog.item)}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete-section'}
        onOpenChange={(o) => !o && setDialog(null)}
        title={dialog?.kind === 'delete-section' ? t('deleteTitle', { name: dialog.name }) : ''}
        confirmLabel={t('delete')}
        pending={removeSection.isPending}
        onConfirm={() => dialog?.kind === 'delete-section' && removeSection.mutate(dialog.item)}
      />
    </SetupPage>
  );
}
