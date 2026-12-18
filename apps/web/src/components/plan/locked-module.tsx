'use client';

import { isLockableModule, type MeContext, type ModuleKey } from '@jantrik/shared';
import { ArrowLeftIcon, BlocksIcon, LockIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Pill } from '@/components/kit/pill';
import { ButtonLink } from '@/components/ui/button';
import { useNavLabel } from '@/lib/nav-label';
import { MODULE_NAV } from '@/lib/plan';
import { ModuleTrialAction } from './module-trial';

/**
 * A page of a module the institute does not have, opened by a link or by hand (phase 2 item 1,
 * P2-1.5): the module's name, what it does, "not in your plan", and for an owner a button that
 * asks Jantrik for a trial; everyone else is told to ask the owner. The API refuses the module's
 * routes all the same (ModuleGuard).
 */
export function LockedModule({ module, context }: { module: ModuleKey; context: MeContext }) {
  const t = useTranslations('modules');
  const tBack = useTranslations('comingSoon');
  const navLabel = useNavLabel();
  if (!isLockableModule(module)) return null;
  const owner = context.roles.includes('OWNER');
  const manager = owner || context.roles.includes('ADMIN');
  return (
    <div
      className="bg-card rounded-card shadow-card flex flex-col items-center gap-3 border px-6 py-12 text-center"
      data-testid="locked-module"
    >
      <span className="bg-primary-soft text-primary-ink flex size-14 items-center justify-center rounded-2xl">
        <LockIcon aria-hidden className="size-7" />
      </span>
      <h2 className="text-xl font-semibold">{navLabel(MODULE_NAV[module])}</h2>
      <Pill tone="warning">{t('notInPlan')}</Pill>
      <p className="text-muted-foreground max-w-md">{t(`about.${module}`)}</p>
      <div className="mt-1 flex flex-col items-center gap-2">
        <ModuleTrialAction module={module} owner={owner} align="center" />
      </div>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {manager && (
          <ButtonLink variant="outline" href="/plan">
            <BlocksIcon aria-hidden />
            {t('seeAll')}
          </ButtonLink>
        )}
        <ButtonLink variant="ghost" href="/dashboard">
          <ArrowLeftIcon aria-hidden />
          {tBack('back')}
        </ButtonLink>
      </div>
    </div>
  );
}
