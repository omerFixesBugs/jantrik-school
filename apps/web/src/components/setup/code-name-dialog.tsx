'use client';

import { toAsciiDigits, type SetupDepartment } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { SelectField, TextField, ToggleField, useFieldErrors } from '@/components/form-kit';
import { FormDialog, useSetupMutation } from '@/components/setup/setup-kit';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * Create/edit a class level or study group (code + Bangla/English names + order). Class levels
 * also take an optional Arabic name (`withArabic`: a Qawmi jamaat, madrasa pack 1a) and, while
 * the institute runs HIFZ, whether their sections are Hifz halaqas (`withHifz`, madrasa pack 1b),
 * and, when the institute has departments, their department (`departments`, build program item 1).
 */
export function CodeNameDialog({
  path,
  item,
  title,
  codeHint,
  onClose,
  withArabic = false,
  withHifz = false,
  departments,
}: {
  path: string;
  item: {
    id: string;
    code: string;
    nameBn: string;
    nameEn: string;
    nameAr?: string | null;
    tracksHifz?: boolean;
    departmentId?: string | null;
    sortOrder: number;
  } | null;
  title: string;
  codeHint: string;
  onClose: () => void;
  withArabic?: boolean;
  withHifz?: boolean;
  /** The institute's departments: a class picks one (or none). Absent for other lists. */
  departments?: SetupDepartment[];
}) {
  const t = useTranslations('setup');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const fieldErrors = useFieldErrors();
  const { client } = useAuth();
  const [code, setCode] = useState(item?.code ?? '');
  const [nameBn, setNameBn] = useState(item?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(item?.nameEn ?? '');
  const [nameAr, setNameAr] = useState(item?.nameAr ?? '');
  const [tracksHifz, setTracksHifz] = useState(item?.tracksHifz ?? false);
  const [departmentId, setDepartmentId] = useState(item?.departmentId ?? '');
  // Active ones, and the class's own even when it was deactivated since (it may stay there).
  const departmentOptions = (departments ?? [])
    .filter((d) => d.isActive || d.id === item?.departmentId)
    .map((d) => ({ value: d.id, label: displayName(d.nameBn, d.nameEn, locale) }));
  const [sortOrder, setSortOrder] = useState(String(item?.sortOrder ?? 0));
  const save = useSetupMutation(
    () => {
      const json = {
        code,
        nameBn,
        nameEn,
        // Empty clears it; only class levels have one.
        ...(withArabic ? { nameAr } : {}),
        ...(withHifz ? { tracksHifz } : {}),
        ...(departments ? { departmentId: departmentId || null } : {}),
        sortOrder: Number(toAsciiDigits(sortOrder)) || 0,
      };
      return item
        ? client.api(`${path}/${item.id}`, { method: 'PATCH', json })
        : client.api(path, { method: 'POST', json });
    },
    { success: t('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);
  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      submitLabel={t('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="code-name-dialog"
    >
      <TextField
        id="cn-name-bn"
        label={t('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        required
        maxLength={80}
        lang="bn"
        error={errors['nameBn']}
      />
      <TextField
        id="cn-name-en"
        label={t('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        required
        maxLength={80}
        lang="en"
        error={errors['nameEn']}
      />
      {withArabic && (
        <TextField
          id="cn-name-ar"
          label={t('nameAr')}
          hint={t('nameArHint')}
          value={nameAr}
          onChange={setNameAr}
          maxLength={120}
          lang="ar"
          dir="rtl"
          error={errors['nameAr']}
        />
      )}
      {departmentOptions.length > 0 && (
        <SelectField
          id="cn-department"
          label={label('department', 'Department')}
          value={departmentId}
          onChange={setDepartmentId}
          placeholder={t('noDepartment')}
          options={departmentOptions}
          error={errors['departmentId']}
        />
      )}
      {withHifz && (
        <ToggleField
          id="cn-tracks-hifz"
          checked={tracksHifz}
          onChange={setTracksHifz}
          label={t('tracksHifz', { section: label('section', 'Section', { inText: true }) })}
          hint={t('tracksHifzHint', { section: label('section', 'Section', { inText: true }) })}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="cn-code"
          label={t('code')}
          value={code}
          onChange={setCode}
          required
          maxLength={30}
          dir="ltr"
          hint={codeHint}
          error={errors['code']}
        />
        <TextField
          id="cn-order"
          label={t('sortOrder')}
          value={sortOrder}
          onChange={setSortOrder}
          inputMode="numeric"
          hint={t('sortOrderHint')}
          error={errors['sortOrder']}
        />
      </div>
    </FormDialog>
  );
}
