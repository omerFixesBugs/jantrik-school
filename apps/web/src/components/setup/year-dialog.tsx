'use client';

import {
  hijriAcademicYearName,
  proposeHijriYear,
  suggestNextYear,
  type MeContext,
  type SetupAcademicYear,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TextField, ToggleField, useFieldErrors } from '@/components/form-kit';
import { FormDialog, useSetupMutation } from '@/components/setup/setup-kit';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel, useMeContext } from '@/lib/hooks';

const PATH = '/setup/academic-years';

type Proposal = { name: string; startDate: string; endDate: string; hijri: boolean };

/**
 * What a new year starts with. An institute whose years follow the Hijri calendar (setup →
 * calendar, build program item 1) gets 1 Shawwal to the last day of Shaban by its own day: the
 * next such year after `from` (or, adding a year, after the latest one, so the year already there
 * is not proposed again), else the one in progress (in Ramadan the coming one). Named in ASCII
 * digits and the institute's era word, as stored (QS-7). Otherwise, or outside the Hijri table,
 * the next year by the Gregorian calendar after `from`, or nothing.
 */
function proposeYear(
  from: SetupAcademicYear | undefined,
  latest: SetupAcademicYear | undefined,
  context: MeContext | undefined,
): Proposal {
  const calendar = context?.calendar;
  if (context && calendar?.academicYearCalendar === 'HIJRI') {
    const after = from ?? latest;
    const hijri = proposeHijriYear(
      after ? { after } : { today: context.today },
      calendar.hijriAdjustDays,
    );
    if (hijri) {
      return {
        name: hijriAcademicYearName(hijri.hijriYear, context.tenant.defaultLocale),
        startDate: hijri.startDate,
        endDate: hijri.endDate,
        hijri: true,
      };
    }
  }
  return from
    ? { ...suggestNextYear(from), hijri: false }
    : { name: '', startDate: '', endDate: '', hijri: false };
}

/**
 * Add or edit an academic year; with `from`, the next year after it (its sections can be copied).
 * `latest` (adding a year): the institute's latest year, which a Hijri proposal follows.
 * Used by the setup page and the setup wizard.
 */
export function YearDialog({
  year,
  from,
  latest,
  onClose,
}: {
  year: SetupAcademicYear | null;
  from?: SetupAcademicYear;
  latest?: SetupAcademicYear;
  onClose: () => void;
}) {
  const t = useTranslations('setup');
  const label = useLabel();
  const fieldErrors = useFieldErrors();
  const { client } = useAuth();
  const { data: context } = useMeContext();
  const proposal = proposeYear(from, latest, context);
  const initial = year ?? proposal;
  const hijriProposal = !year && proposal.hijri;
  const [name, setName] = useState(initial.name);
  const [startDate, setStart] = useState(initial.startDate);
  const [endDate, setEnd] = useState(initial.endDate);
  const [copy, setCopy] = useState(Boolean(from));
  const yearInText = label('academic_year', 'Academic Year', { inText: true });
  const section = label('section', 'Section', { inText: true });

  const save = useSetupMutation(
    () =>
      year
        ? client.api(`${PATH}/${year.id}`, { method: 'PUT', json: { name, startDate, endDate } })
        : client.api(PATH, {
            method: 'POST',
            json: { name, startDate, endDate, copySectionsFrom: copy && from ? from.id : null },
          }),
    { success: t('saved'), onSuccess: onClose },
  );
  const errors = fieldErrors(save.error);

  return (
    <FormDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        year
          ? t('editTitle', { name: year.name })
          : from
            ? t('nextYear', { year: yearInText })
            : t('addYear', { year: yearInText })
      }
      description={hijriProposal ? t('hijriYearHint') : undefined}
      submitLabel={t('save')}
      pending={save.isPending}
      onSubmit={() => save.mutate(undefined)}
      testId="year-dialog"
    >
      <TextField
        id="year-name"
        label={t('name')}
        value={name}
        onChange={setName}
        required
        maxLength={40}
        error={errors['name']}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id="year-start"
          label={t('start')}
          type="date"
          value={startDate}
          onChange={setStart}
          required
          error={errors['startDate']}
        />
        <TextField
          id="year-end"
          label={t('end')}
          type="date"
          value={endDate}
          min={startDate}
          onChange={setEnd}
          required
          error={errors['endDate']}
        />
      </div>
      {from && (
        <ToggleField
          id="year-copy"
          checked={copy}
          onChange={setCopy}
          label={t('copySections', { section, name: from.name })}
          hint={t('copySectionsHint')}
        />
      )}
    </FormDialog>
  );
}
