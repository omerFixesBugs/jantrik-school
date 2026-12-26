'use client';

import { WEBSITE_LIMITS, isPlainText, type BiText } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { TextField } from '@/components/form-kit';

/** A path as the API keeps it (P2-8c.26): trimmed and lower-cased. */
export const ownPagePath = (v: string) => v.trim().toLowerCase();

/** A page name fits: Bangla given, within the limit, plain and on one line. */
export const ownPageTitleOk = (title: BiText) =>
  title.bn.trim().length > 0 &&
  [...title.bn.trim()].length <= WEBSITE_LIMITS.pageTitle &&
  [...title.en.trim()].length <= WEBSITE_LIMITS.pageTitle &&
  isPlainText(title.bn, false) &&
  isPlainText(title.en, false);

/** The page's address under /p/: English lower-case letters, digits and single hyphens. */
export function PathField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error: boolean;
}) {
  const t = useTranslations('website.ownPages');
  return (
    <TextField
      id="website-own-path"
      label={t('path')}
      hint={t('pathHint')}
      value={value}
      onChange={onChange}
      maxLength={WEBSITE_LIMITS.ownPagePath}
      dir="ltr"
      lang="en"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      error={error ? t('pathProblem') : null}
    />
  );
}
