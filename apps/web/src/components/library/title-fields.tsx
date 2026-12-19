'use client';

import { LIBRARY_LANGUAGES, LIBRARY_LIMITS } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { Field, SelectField, TextField } from '@/components/form-kit';
import { FormGrid } from '@/components/form-layout';
import { useLibraryCategories } from '@/components/library/kit';
import type { Locale } from '@/i18n/config';
import type { TitleForm } from '@/lib/library';
import { displayName } from '@/lib/names';

/** A text box of several lines (the title's note, a copy's note, typed accession numbers). */
export function TextArea({
  id,
  label,
  value,
  onChange,
  maxLength,
  hint,
  error,
  rows = 3,
  className,
  mono,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  hint?: string;
  error?: string | null;
  rows?: number;
  className?: string;
  mono?: boolean;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error} className={className}>
      <textarea
        id={id}
        dir="auto"
        rows={rows}
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className={`border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-24 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3 ${mono ? 'font-mono' : ''}`}
      />
    </Field>
  );
}

/** The title's fields (P2-4.3), for a new title and its edit. `problems` from titleProblems. */
export function TitleFields({
  v,
  set,
  problems,
  autoFocus,
}: {
  v: TitleForm;
  set: (key: keyof TitleForm) => (value: string) => void;
  problems: Partial<Record<keyof TitleForm, string>>;
  autoFocus?: boolean;
}) {
  const t = useTranslations('library.title');
  const locale = useLocale() as Locale;
  const categories = useLibraryCategories();
  const L = LIBRARY_LIMITS;
  const problem = (key: keyof TitleForm) => (problems[key] ? t(`problem.${problems[key]}`) : null);
  return (
    <FormGrid>
      <TextField
        id="title-title"
        label={t('title')}
        value={v.title}
        onChange={set('title')}
        error={problem('title')}
        maxLength={L.title}
        required
        autoFocus={autoFocus}
        className="md:col-span-2"
      />
      <TextField
        id="title-authors"
        label={t('authors')}
        value={v.authors}
        onChange={set('authors')}
        maxLength={L.authors}
      />
      <TextField
        id="title-publisher"
        label={t('publisher')}
        value={v.publisher}
        onChange={set('publisher')}
        maxLength={L.publisher}
      />
      <TextField
        id="title-edition"
        label={t('edition')}
        value={v.edition}
        onChange={set('edition')}
        maxLength={L.edition}
      />
      <TextField
        id="title-year"
        label={t('year')}
        value={v.publishedYear}
        onChange={set('publishedYear')}
        error={problem('publishedYear')}
        inputMode="numeric"
        maxLength={4}
      />
      <TextField
        id="title-isbn"
        label={t('isbn')}
        hint={t('isbnHint')}
        value={v.isbn}
        onChange={set('isbn')}
        error={problem('isbn')}
        inputMode="numeric"
        maxLength={40}
        className="font-mono"
      />
      <SelectField
        id="title-category"
        label={t('category')}
        value={v.categoryId}
        onChange={set('categoryId')}
        placeholder={t('noCategory')}
        options={(categories.data ?? [])
          .filter((c) => c.isActive || c.id === v.categoryId)
          .map((c) => ({ value: c.id, label: displayName(c.nameBn, c.nameEn, locale) }))}
      />
      <SelectField
        id="title-language"
        label={t('language')}
        value={v.language}
        onChange={set('language')}
        options={LIBRARY_LANGUAGES.map((l) => ({ value: l, label: t(`languages.${l}`) }))}
      />
      <TextField
        id="title-shelf"
        label={t('shelf')}
        value={v.shelf}
        onChange={set('shelf')}
        maxLength={L.shelf}
      />
      <TextArea
        id="title-note"
        label={t('note')}
        value={v.note}
        onChange={set('note')}
        maxLength={L.note}
        className="md:col-span-2 xl:col-span-3"
      />
    </FormGrid>
  );
}
