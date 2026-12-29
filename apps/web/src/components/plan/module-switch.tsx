'use client';

import type { LockableModule, TrialModuleInput } from '@jantrik/shared';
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
import { useSwitchTrialModule } from '@/lib/plan';
import { cn } from '@/lib/utils';

// A self-serve institute's owner switches modules during the free trial (self-serve step 4b,
// SS-4b.9). Loaded only for a self-serve trial, so /plan carries none of it otherwise. Each switch's
// accessible name is its module's name alone: role="switch" and its checked state say the rest
// (review of #214, round 1, N1).

const BOX = 'inline-flex min-h-(--control-h) min-w-(--control-h) items-center justify-center';
const INPUT = 'accent-primary size-5 shrink-0 disabled:cursor-not-allowed disabled:opacity-60';

/**
 * What a switch's change does (SS-4b.9): switched on, it saves at once; switched off, it asks
 * first, saying the module's data stays (for every module: whether one has data cannot be told
 * cheaply, and the answer would be the same).
 */
export function switchStep(checked: boolean): 'save' | 'confirm' {
  return checked ? 'save' : 'confirm';
}

/**
 * What a switch's save sends (PUT /plan/modules): its own module and its new state, nothing else,
 * so it never touches another module (review of #214, round 2, N3).
 */
export function switchPayload(module: LockableModule, enabled: boolean): TrialModuleInput {
  return { module, enabled };
}

/** Core's switch: Core is always on, so it is shown on and locked. */
export function CoreSwitch({ name }: { name: string }) {
  return (
    <span className={BOX}>
      <input
        type="checkbox"
        role="switch"
        aria-label={name}
        checked
        readOnly
        disabled
        className={INPUT}
        data-testid="module-switch-CORE"
      />
    </span>
  );
}

/**
 * One module's switch. It sends only its own module (PUT /plan/modules {module, enabled}), so two
 * owners, or an owner and a platform admin, never undo each other's switch of another module; the
 * page then shows the server's state, read again (review of #214, round 1, SF1).
 */
export function ModuleSwitch({
  module,
  name,
  enabled,
}: {
  module: LockableModule;
  name: string;
  /** The module is on now (the context's). */
  enabled: boolean;
}) {
  const t = useTranslations('plan');
  const tSetup = useTranslations('setup');
  const describe = useErrorMessage();
  const save = useSwitchTrialModule();
  const [confirming, setConfirming] = useState(false);
  // While saving, the switch shows the state being saved.
  const shown = save.isPending && save.variables ? save.variables.enabled : enabled;

  const apply = (next: boolean) =>
    save.mutate(switchPayload(module, next), {
      onSuccess: () => toast.success(t(next ? 'switchedOn' : 'switchedOff', { module: name })),
      onError: (e) =>
        toast.error(
          e instanceof ApiError && e.code === 'TRIAL_MODULES_CLOSED'
            ? t('trialClosed')
            : describe(e),
        ),
      onSettled: () => setConfirming(false),
    });

  return (
    <>
      <label className={cn(BOX, 'cursor-pointer')}>
        <input
          type="checkbox"
          role="switch"
          aria-label={name}
          checked={shown}
          disabled={save.isPending}
          onChange={(e) =>
            switchStep(e.target.checked) === 'save' ? apply(true) : setConfirming(true)
          }
          className={INPUT}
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
