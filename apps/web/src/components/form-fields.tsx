import type { ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

// A field's frame and a chip, with no messages of their own: form-kit re-exports them, and a page
// that sends none of the setup's texts (the sign-up form, self-serve step 6b) uses them here.

/**
 * Label + input + hint + error, wired up for screen readers. `quiet`: the error is not read out
 * when it appears (the form has one live summary; the input points to its error).
 */
export function Field({
  id,
  label,
  hint,
  error,
  required,
  quiet,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  quiet?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <Label htmlFor={id}>
        {label}
        {required && (
          <span aria-hidden className="text-destructive">
            *
          </span>
        )}
      </Label>
      {children}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-muted-foreground text-sm">
          {hint}
        </p>
      )}
      {error && (
        <p
          id={`${id}-error`}
          className="text-destructive text-sm"
          role={quiet ? undefined : 'alert'}
        >
          {error}
        </p>
      )}
    </div>
  );
}

/** A pill-shaped radio or checkbox (big tap target). */
export function ChoiceChip({
  type,
  name,
  checked,
  onChange,
  children,
}: {
  type: 'radio' | 'checkbox';
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        'flex min-h-(--control-h) cursor-pointer items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors',
        'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-3',
        checked
          ? 'border-primary-ink bg-primary-soft text-accent-foreground'
          : 'bg-card hover:border-primary/40',
      )}
    >
      <input
        type={type}
        name={name}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-primary size-4"
      />
      {children}
    </label>
  );
}
