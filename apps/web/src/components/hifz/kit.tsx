'use client';

import { HIFZ_QUALITIES, formatCount, toAsciiDigits, type HifzQuality } from '@jantrik/shared';
import { MinusIcon, PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';
import { QUALITY_TONE } from './text';

// The ustad's controls (the day screen only).

/**
 * A whole number with − and + (44 px each on a phone) and a field that takes Bangla digits. The
 * field shows the number in the UI's digits; what is typed is read as soon as it is a number in
 * range. A null value (a count not recorded) shows "—": + starts it at one, or type a number.
 */
export function Stepper({
  label,
  value,
  min,
  max,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  value: number | null;
  min: number;
  max: number;
  onChange: (n: number) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const t = useTranslations('hifz.entry');
  const locale = useLocale() as Locale;
  const id = useId();
  // What is being typed (null: show the value), so a change from outside always shows.
  const [typed, setTyped] = useState<string | null>(null);
  const set = (n: number) => onChange(Math.min(max, Math.max(min, n)));
  const shown = value === null ? '—' : formatCount(value, locale);
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <label htmlFor={id} className="text-muted-foreground text-xs font-medium">
        {label}
      </label>
      <div className="flex items-stretch">
        <Button
          type="button"
          variant="outline"
          className="size-11 shrink-0 rounded-e-none px-0"
          onClick={() => value !== null && set(value - 1)}
          disabled={disabled || value === null || value <= min}
          aria-label={t('decrease', { what: label })}
        >
          <MinusIcon aria-hidden />
        </Button>
        <input
          id={id}
          inputMode="numeric"
          className="border-input bg-card h-11 w-full min-w-11 border-y text-center text-base font-semibold tabular-nums"
          value={typed ?? shown}
          disabled={disabled}
          onChange={(e) => {
            setTyped(e.target.value);
            const digits = toAsciiDigits(e.target.value).trim();
            if (/^\d+$/.test(digits)) {
              const n = Number(digits);
              if (n >= min && n <= max) onChange(n);
            }
          }}
          onBlur={() => setTyped(null)}
        />
        <Button
          type="button"
          variant="outline"
          className="size-11 shrink-0 rounded-s-none px-0"
          onClick={() => set(value === null ? Math.max(min, 1) : value + 1)}
          disabled={disabled || (value !== null && value >= max)}
          aria-label={t('increase', { what: label })}
        >
          <PlusIcon aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** The four quality levels as one radio group of big chips. */
export function QualityChips({
  value,
  onChange,
  name,
  disabled,
}: {
  value: HifzQuality | null;
  onChange: (q: HifzQuality) => void;
  name: string;
  disabled?: boolean;
}) {
  const t = useTranslations('hifz.common');
  const tEntry = useTranslations('hifz.entry');
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-muted-foreground mb-1 text-xs font-medium">
        {tEntry('qualityLabel')}
      </legend>
      <div className="grid grid-cols-2 gap-2">
        {HIFZ_QUALITIES.map((q) => (
          <label
            key={q}
            className={cn(
              'flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-2 text-center text-sm font-medium',
              'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-3',
              value === q ? QUALITY_TONE[q] : 'bg-card hover:border-primary/40',
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === q}
              disabled={disabled}
              onChange={() => onChange(q)}
            />
            {t(`quality.${q}`)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
