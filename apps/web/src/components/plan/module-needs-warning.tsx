'use client';

import { modulesNotBilled, type PlatformModule } from '@jantrik/shared';
import { TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * The owner's decision of 28 Dec 2026 (SS-2b.10): a module on while the module it needs is off
 * (`MODULE_NEEDS`) does nothing and is not billed. One line for each such module, in the owner's
 * words, on the plan and billing screens: the platform's institute page and plan form, and the
 * institute's /plan page. Nothing when there is none. `name`: the screen's own module labels.
 */
export function ModuleNeedsWarning({
  enabled,
  name,
  className,
}: {
  enabled: readonly string[];
  name: (module: PlatformModule) => string;
  className?: string;
}) {
  const t = useTranslations('modules');
  const items = modulesNotBilled(enabled);
  if (items.length === 0) return null;
  return (
    <div
      role="status"
      data-testid="module-needs-warning"
      className={cn(
        'border-warning/40 bg-warning-soft rounded-card flex items-start gap-3 border px-4 py-3',
        className,
      )}
    >
      <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
      <ul className="flex flex-col gap-1 text-sm">
        {items.map(({ module, needs }) => (
          <li key={module} data-testid={`not-billed-${module}`}>
            {t('notBilledNeeds', { module: name(module), needs: name(needs) })}
          </li>
        ))}
      </ul>
    </div>
  );
}
