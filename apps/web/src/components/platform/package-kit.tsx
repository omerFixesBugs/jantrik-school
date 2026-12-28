'use client';

import { formatCount, formatTaka, packageModulesOff, type PlatformModule } from '@jantrik/shared';
import { TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { bandRanges, type PackageShown } from '@/lib/platform/plan-form';
import { cn } from '@/lib/utils';

// Self-serve step 2c (docs/plans/self-serve-saas.md → "4a as built: packages (2c)"): a package as
// the platform's screens show it (its names, modules and bands), and the warning for a module the
// package includes while it is off at the institute.

/** The package's name in the screen's language. */
export const packageName = (p: { nameBn: string; nameEn: string }, locale: Locale): string =>
  locale === 'bn' ? p.nameBn : p.nameEn;

/** "Up to 100 students", "101 to 500 students", "501 students or more", "Any number of students". */
export function useBandText() {
  const t = useTranslations('platformPackages');
  return (from: number, to: number | null, locale: Locale): string => {
    if (to === null) {
      return from === 0 ? t('bandAny') : t('bandOpen', { from: formatCount(from, locale) });
    }
    return from === 0
      ? t('bandUpTo', { to: formatCount(to, locale) })
      : t('bandRange', { from: formatCount(from, locale), to: formatCount(to, locale) });
  };
}

/** A package's modules (Core is always on) and its bands with their prices a month. */
export function PackageSummary({
  pkg,
  locale,
  className,
  testId = 'package-summary',
}: {
  pkg: PackageShown;
  locale: Locale;
  className?: string;
  testId?: string;
}) {
  const t = useTranslations('platformPackages');
  const tModules = useTranslations('platformInstitutes.modules');
  const band = useBandText();
  return (
    <div className={cn('flex flex-col gap-2 text-sm', className)} data-testid={testId}>
      <p>
        <span className="text-muted-foreground">{t('includes')} </span>
        {pkg.modules.length > 0
          ? [tModules('CORE'), ...pkg.modules.map((m) => tModules(m))].join(', ')
          : t('coreOnly')}
      </p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {bandRanges(pkg.bands).map((b) => (
          <li
            key={b.from}
            className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2"
          >
            <span>{band(b.from, b.to, locale)}</span>
            <span className="font-numeric font-medium">
              {t('pricePerMonth', { price: formatTaka(b.pricePaisa, locale) })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The package's modules that are off at the institute (SS-2c.5): setting a package switches no
 * module, so each is named until someone switches it on. Nothing when there is none.
 */
export function PackageModulesOffWarning({
  included,
  enabled,
  className,
}: {
  included: readonly PlatformModule[];
  enabled: readonly string[];
  className?: string;
}) {
  const t = useTranslations('platformPackages');
  const tModules = useTranslations('platformInstitutes.modules');
  const off = packageModulesOff(included, enabled);
  if (off.length === 0) return null;
  return (
    <div
      role="status"
      data-testid="package-modules-off"
      className={cn(
        'border-warning/40 bg-warning-soft rounded-card flex items-start gap-3 border px-4 py-3',
        className,
      )}
    >
      <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
      <p className="text-sm">
        {t('modulesOff', { modules: off.map((m) => tModules(m)).join(', '), count: off.length })}
      </p>
    </div>
  );
}
