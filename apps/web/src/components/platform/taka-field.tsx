'use client';

import { Field } from '@/components/form-kit';
import { Input } from '@/components/ui/input';

// The platform's taka inputs, in a file of their own: the institute page's invoice dialog uses
// them, and importing them from plan-fields brought the whole plan form into that page's first
// load (the page's budget, perf/budget.json).

/** A taka amount (up to 2 decimals). */
export function MoneyField({
  id,
  label,
  hint,
  value,
  onChange,
  error,
  testId,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  testId?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <TakaInput
        id={id}
        value={value}
        onChange={onChange}
        invalid={error !== null}
        describedBy={[error ? `${id}-error` : hint ? `${id}-hint` : null]}
        testId={testId}
      />
    </Field>
  );
}

/** The input of a taka amount, with ৳ in front; labelled by its caller. */
export function TakaInput({
  id,
  value,
  onChange,
  invalid,
  describedBy = [],
  label,
  testId,
  placeholder = '0',
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
  describedBy?: (string | null)[];
  /** An accessible name when there is no <label for={id}>. */
  label?: string;
  testId?: string;
  /** '' where an empty field is not ৳0 (a package's band prices must be typed). */
  placeholder?: string;
}) {
  const described = describedBy.filter(Boolean).join(' ');
  return (
    <div className="relative">
      <span
        aria-hidden
        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
      >
        ৳
      </span>
      <Input
        id={id}
        className="pl-7"
        inputMode="decimal"
        dir="ltr"
        placeholder={placeholder || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={described || undefined}
        data-testid={testId}
      />
    </div>
  );
}
