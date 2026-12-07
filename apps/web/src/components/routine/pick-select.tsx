'use client';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/** The routine screens' select style (a native select: fast on phones). */
export const SELECT_CLASS = cn(
  'border-input bg-card h-(--control-h) w-full min-w-0 rounded-md border ps-2.5 pe-2 text-(length:--input-fs) outline-none',
  'focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-3 disabled:opacity-60',
);

/** A labelled native select (fast on phones; the lesson sheet's look). */
export function PickSelect({
  id,
  label,
  value,
  onChange,
  options,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={SELECT_CLASS}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
