'use client';

import { formatCount, toAsciiDigits, type LibraryMemberHit } from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { SelectField, TextField } from '@/components/form-kit';
import {
  LibraryNotice,
  MemberMeta,
  useLibraryClasses,
  useLibraryError,
  useLibraryQuery,
} from '@/components/library/kit';
import type { Locale } from '@/i18n/config';
import { useDebounced, useLabel } from '@/lib/hooks';
import { memberHref, memberName } from '@/lib/library';
import { displayName } from '@/lib/names';

/**
 * Find a borrower (P2-4.6): by name or student number (Bangla digits too), or — with `byClass` —
 * by class, section and roll. `onPick` chooses one (the issue desk); without it each one links to
 * the member's page.
 */
export function MemberSearch({
  id,
  onPick,
  byClass = false,
}: {
  id: string;
  onPick?: (m: LibraryMemberHit) => void;
  byClass?: boolean;
}) {
  const t = useTranslations('library.desk');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const describe = useLibraryError();
  const classes = useLibraryClasses(byClass);
  const [q, setQ] = useState('');
  const [classLevelId, setClassLevelId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [roll, setRoll] = useState('');
  const term = useDebounced(q.trim(), 300);
  const rollNo = toAsciiDigits(useDebounced(roll.trim(), 300));
  const params = new URLSearchParams();
  if (term.length >= 2) params.set('q', term);
  if (classLevelId) params.set('classLevelId', classLevelId);
  if (sectionId) params.set('sectionId', sectionId);
  if (/^[0-9]{1,6}$/.test(rollNo)) params.set('roll', rollNo);
  const searching = params.has('q') || params.has('classLevelId') || params.has('sectionId');
  const hits = useLibraryQuery<LibraryMemberHit[]>(searching ? `/library/members?${params}` : null);
  const sections = classes.data?.find((c) => c.id === classLevelId)?.sections ?? [];

  const hitBody = (m: LibraryMemberHit): ReactNode => (
    <>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium break-words">{memberName(m, locale)}</span>
        <MemberMeta member={m} roles={m.roles} />
      </span>
      <span className="text-sm">
        {t('memberLoans', {
          open: formatCount(m.openLoans, locale),
          late: formatCount(m.overdueLoans, locale),
        })}
      </span>
    </>
  );
  const hitClass =
    'bg-card hover:bg-muted flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-start transition-colors';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <TextField
          id={id}
          label={t('findMember')}
          hint={t('findMemberHint')}
          value={q}
          onChange={setQ}
          type="search"
          autoComplete="off"
          className="min-w-56 flex-1"
        />
        {byClass && (
          <>
            <SelectField
              id={`${id}-class`}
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
              id={`${id}-section`}
              label={label('section', 'Section')}
              value={sectionId}
              onChange={setSectionId}
              placeholder={t('anySection', {
                section: label('section', 'Section', { inText: true }),
              })}
              options={sections.map((s) => ({ value: s.id, label: s.name }))}
              disabled={sections.length === 0}
            />
            <TextField
              id={`${id}-roll`}
              label={label('roll', 'Roll')}
              value={roll}
              onChange={setRoll}
              inputMode="numeric"
              className="max-w-28"
            />
          </>
        )}
      </div>
      {hits.isError ? (
        <LibraryNotice>{describe(hits.error)}</LibraryNotice>
      ) : hits.data && hits.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noMember')}</p>
      ) : hits.data ? (
        <ul className="flex flex-col gap-2" data-testid="member-hits">
          {hits.data.map((m) => (
            <li key={`${m.kind}-${m.id}`}>
              {onPick ? (
                <button
                  type="button"
                  onClick={() => onPick(m)}
                  className={hitClass}
                  data-testid="member-hit"
                >
                  {hitBody(m)}
                </button>
              ) : (
                <Link href={memberHref(m)} className={hitClass} data-testid="member-hit">
                  {hitBody(m)}
                </Link>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
