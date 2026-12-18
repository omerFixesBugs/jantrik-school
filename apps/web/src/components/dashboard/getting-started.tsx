'use client';

import { formatCount, type MeContext } from '@jantrik/shared';
import { CheckIcon, ChevronRightIcon, EyeOffIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Button, ButtonLink } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { useErrorMessage } from '@/lib/hooks';
import { useSetupChecklist, wizardHref } from '@/lib/setup-checklist';
import { useHideChecklist } from '@/lib/setup-checklist-data';
import { cn } from '@/lib/utils';

/**
 * The real setup sequence for a new institute, ticked from data the institute already has (the
 * server works each step out, phase 2 item 1): "x of n done" and a link to the next step.
 * `after`: wait for it (the overview loads its own first screen first). Nothing until it is in,
 * when all is done, or once an owner hid it; the dashboard loads it on its own (next/dynamic),
 * nothing in its place meanwhile.
 */
export function GettingStarted({ context, after = true }: { context: MeContext; after?: boolean }) {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { steps, done, total, hidden, wizard, loading } = useSetupChecklist(context, after);
  const hide = useHideChecklist();
  if (!after || loading || total === 0 || hidden || (done === total && !wizard)) return null;
  const nextKey = steps.find((s) => !s.done)?.key;
  const owner = context.roles.includes('OWNER');

  return (
    <section
      className="bg-card flex flex-col gap-3 rounded-lg border p-(--panel-p)"
      aria-labelledby="getting-started"
      data-testid="getting-started"
    >
      <div className="flex flex-col gap-1">
        <SectionTitle
          aside={
            <span className="flex shrink-0 items-center gap-2">
              <span className="text-muted-foreground text-sm" data-testid="checklist-progress">
                {t('checklistProgress', {
                  done: formatCount(done, locale),
                  total: formatCount(total, locale),
                })}
              </span>
              {owner && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={hide.isPending}
                  onClick={() =>
                    hide.mutate(true, {
                      onSuccess: () => toast.success(t('checklistHidden')),
                      onError: (e) => toast.error(describe(e)),
                    })
                  }
                  data-testid="hide-checklist"
                >
                  <EyeOffIcon aria-hidden />
                  {t('checklistHide')}
                </Button>
              )}
            </span>
          }
        >
          <span id="getting-started">{t('checklistTitle')}</span>
        </SectionTitle>
        <p className="text-muted-foreground text-sm">{t('checklistText')}</p>
        {wizard && (
          <ButtonLink
            href={wizardHref(wizard)}
            className="mt-2 self-start"
            data-testid="continue-setup"
          >
            {t('continueSetup')}
            <ChevronRightIcon aria-hidden />
          </ButtonLink>
        )}
        <div
          className="bg-muted mt-2 h-2 overflow-hidden rounded-full"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-labelledby="getting-started"
        >
          <div
            className="bg-primary h-full rounded-full transition-[width] duration-500"
            style={{ width: `${(done / total) * 100}%` }}
          />
        </div>
      </div>
      {/* Compact: what is done is one line of ticks; only what is left gets a row. */}
      {done > 0 && (
        <ul className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {steps
            .filter((s) => s.done)
            .map((s) => (
              <li key={s.key} className="inline-flex items-center gap-1.5">
                <CheckIcon aria-hidden className="text-success size-4 shrink-0" />
                {s.title}
                <span className="sr-only"> ({t('done')})</span>
              </li>
            ))}
        </ul>
      )}
      <ol className="flex flex-col">
        {steps.map((s, i) =>
          s.done ? null : (
            <li key={s.key} className="flex items-start gap-3 border-t py-2.5 last:pb-0">
              <span
                className={cn(
                  'font-numeric flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold',
                  s.key === nextKey
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground border',
                )}
              >
                {formatCount(i + 1, locale)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{s.title}</span>
                <span className="text-muted-foreground text-sm">{s.text}</span>
              </span>
              {s.key === nextKey && (
                <ButtonLink
                  size="sm"
                  variant="outline"
                  href={s.href}
                  className="shrink-0"
                  data-testid="checklist-next"
                >
                  {t('open')}
                </ButtonLink>
              )}
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

/** The section's title, as the dashboard's other sections have it. */
function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-lg font-semibold">{children}</h2>
      {aside}
    </div>
  );
}
