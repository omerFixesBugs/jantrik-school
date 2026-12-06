'use client';

import { formatCount, type SetupDepartment } from '@jantrik/shared';
import { PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ArabicName } from '@/components/arabic-name';
import { InactiveBadge, SectionCard } from '@/components/form-kit';
import { CodeNameDialog } from '@/components/setup/code-name-dialog';
import {
  ConfirmDialog,
  RowActions,
  SetupPage,
  useEditing,
  useSetupMutation,
  useSetupQuery,
} from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';

const PATH = '/setup/departments';

/**
 * Departments (build program item 1, docs/madrasa.md → Departments): an optional grouping of the
 * class levels, such as a Qawmi madrasa's Nurani, Nazera, Hifz and Kitab. The class dialog picks
 * a class's department and the class list is grouped by them. Deleted only while unused.
 */
export default function DepartmentsPage() {
  const t = useTranslations('setup');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const describe = useErrorMessage();
  const { client } = useAuth();
  const departments = useSetupQuery<SetupDepartment[]>(PATH);
  const { editing, setEditing, close } = useEditing<SetupDepartment>();
  const [deleting, setDeleting] = useState<SetupDepartment | null>(null);
  const departmentLabel = label('department', 'Department');
  const department = label('department', 'Department', { inText: true });
  const classLevel = label('class_level', 'Class', { inText: true });

  const toggle = useSetupMutation(
    (d: SetupDepartment) =>
      client.api(`${PATH}/${d.id}`, { method: 'PATCH', json: { isActive: !d.isActive } }),
    { success: t('saved') },
  );
  const remove = useSetupMutation(
    (d: SetupDepartment) => client.api(`${PATH}/${d.id}`, { method: 'DELETE' }),
    { success: t('deleted'), onSuccess: () => setDeleting(null) },
  );

  return (
    <SetupPage tab="departments">
      <SectionCard
        id="setup-departments"
        title={departmentLabel}
        hint={t('departmentsHint', { classLevel, department })}
        actions={
          <Button onClick={() => setEditing('new')} data-testid="add-department">
            <PlusIcon aria-hidden />
            {t('addNamed', { name: departmentLabel })}
          </Button>
        }
      >
        {departments.isPending ? (
          <Skeleton className="h-24" />
        ) : departments.isError ? (
          <Alert variant="destructive">
            <AlertDescription>{describe(departments.error)}</AlertDescription>
          </Alert>
        ) : departments.data.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {t('noDepartments', { classLevel, department })}
          </p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" data-testid="department-list">
            {departments.data.map((d) => {
              const name = displayName(d.nameBn, d.nameEn, locale);
              return (
                <li
                  key={d.id}
                  className="flex items-center gap-3 px-3 py-3"
                  data-testid="department-row"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold break-words">{name}</span>
                      <ArabicName value={d.nameAr} className="ms-0" />
                      <span className="text-muted-foreground font-mono text-xs" dir="ltr">
                        {d.code}
                      </span>
                      <InactiveBadge active={d.isActive} />
                    </span>
                    <span className="text-muted-foreground text-sm">
                      {t('departmentUsage', {
                        count: formatCount(d.usage.classLevels, locale),
                        n: d.usage.classLevels,
                        classLevel,
                      })}
                    </span>
                  </span>
                  <RowActions
                    name={name}
                    active={d.isActive}
                    inUse={d.usage.classLevels > 0}
                    onEdit={() => setEditing(d)}
                    onToggleActive={() => toggle.mutate(d)}
                    onDelete={() => setDeleting(d)}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
      {editing !== null && (
        <CodeNameDialog
          key={editing === 'new' ? 'new' : editing.id}
          path={PATH}
          item={editing === 'new' ? null : editing}
          title={
            editing === 'new'
              ? t('addNamed', { name: departmentLabel })
              : t('editTitle', { name: displayName(editing.nameBn, editing.nameEn, locale) })
          }
          codeHint={t('codeHintDepartment')}
          onClose={close}
          withArabic
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('deleteTitle', {
          name: deleting ? displayName(deleting.nameBn, deleting.nameEn, locale) : '',
        })}
        confirmLabel={t('delete')}
        pending={remove.isPending}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
    </SetupPage>
  );
}
