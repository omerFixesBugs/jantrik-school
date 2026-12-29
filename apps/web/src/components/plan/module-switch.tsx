'use client';

import { LOCKABLE_MODULES, type LockableModule } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ApiError } from '@/lib/api/errors';
import { useErrorMessage } from '@/lib/hooks';
import type { useSwitchTrialModules } from '@/lib/plan';

/**
 * A self-serve institute's owner switches a module during the free trial (self-serve step 4b,
 * SS-4b.9): on at once, off after a confirm saying its data stays (for every module: whether one
 * has data cannot be told cheaply, and the answer would be the same). Every row shares the page's
 * one save, so two switches never race: each sends the whole list, and all wait while one saves.
 * Loaded only for a self-serve trial, so /plan carries none of it otherwise.
 */
export function ModuleSwitch({
  module,
  name,
  enabled,
  save,
}: {
  module: LockableModule;
  name: string;
  /** The modules on now (the context's). */
  enabled: readonly string[];
  save: ReturnType<typeof useSwitchTrialModules>;
}) {
  const t = useTranslations('plan');
  const tSetup = useTranslations('setup');
  const describe = useErrorMessage();
  const [confirming, setConfirming] = useState(false);
  const on = enabled.includes(module);
  // While saving, the switch shows the value being saved.
  const shown = save.isPending && save.variables ? save.variables.includes(module) : on;

  const apply = (next: boolean) =>
    save.mutate(
      LOCKABLE_MODULES.filter((m) => (m === module ? next : enabled.includes(m))),
      {
        onSuccess: () => toast.success(t(next ? 'switchedOn' : 'switchedOff', { module: name })),
        onError: (e) =>
          toast.error(
            e instanceof ApiError && e.code === 'TRIAL_MODULES_CLOSED'
              ? t('trialClosed')
              : describe(e),
          ),
        onSettled: () => setConfirming(false),
      },
    );

  return (
    <>
      <label className="inline-flex min-h-(--control-h) min-w-(--control-h) cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          role="switch"
          aria-label={t('switchLabel', { module: name })}
          checked={shown}
          disabled={save.isPending}
          onChange={(e) => (e.target.checked ? apply(true) : setConfirming(true))}
          className="accent-primary size-5 shrink-0 disabled:cursor-not-allowed disabled:opacity-60"
          data-testid={`module-switch-${module}`}
        />
      </label>
      <Dialog open={confirming} onOpenChange={(open) => !save.isPending && setConfirming(open)}>
        <DialogContent data-testid="module-switch-off">
          <DialogHeader>
            <DialogTitle>{t('switchOffTitle', { module: name })}</DialogTitle>
            <DialogDescription>{t('switchOffBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              {tSetup('cancel')}
            </Button>
            <Button variant="destructive" onClick={() => apply(false)} disabled={save.isPending}>
              {t('switchOff')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
