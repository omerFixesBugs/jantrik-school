'use client';

import { formatCount, LOCKABLE_MODULES, type MeContext } from '@jantrik/shared';
import { CheckCircle2Icon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { SectionCard, ToggleField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { ModuleNeedsWarning } from '@/components/plan/module-needs-warning';
import { ModuleTrialAction } from '@/components/plan/module-trial';
import { TrialBanner } from '@/components/trial-banner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { useModuleName } from '@/lib/plan';
import { useHideChecklist, useSetupChecklistData } from '@/lib/setup-checklist-data';

/**
 * The institute's plan, for its owners and admins (phase 2 item 1, docs/plans/phase2.md → P2-1.6):
 * the trial's days left, every module with "on" or "not in your plan" (an owner asks Jantrik for a
 * trial), and whether the dashboard shows the setup checklist. A module on without the module it
 * needs says it is not billed (SS-2b.10). No price and no payment: billing is not built.
 */
export default function PlanPage() {
  const { data: context } = useMeContext();
  return (
    <PageGate page="plan">
      {context && (
        <div className="flex flex-col gap-5">
          <TrialBanner link={false} className="" />
          <ModulesCard context={context} />
          <ChecklistCard owner={context.roles.includes('OWNER')} />
        </div>
      )}
    </PageGate>
  );
}

function ModulesCard({ context }: { context: MeContext }) {
  const t = useTranslations('plan');
  const tModules = useTranslations('modules');
  const moduleName = useModuleName();
  const owner = context.roles.includes('OWNER');
  const on = LOCKABLE_MODULES.filter((m) => context.modules.includes(m));
  const off = LOCKABLE_MODULES.filter((m) => !context.modules.includes(m));
  return (
    <SectionCard
      id="plan-modules"
      title={t('modulesTitle')}
      hint={owner ? t('modulesHintOwner') : t('modulesHintAdmin')}
    >
      {/* A module on without the module it needs does nothing and is not billed (SS-2b.10). */}
      <ModuleNeedsWarning enabled={context.modules} name={moduleName} />
      <ul className="flex flex-col divide-y rounded-lg border" data-testid="module-list">
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{t('core')}</span>
              <Pill tone="success">
                <CheckCircle2Icon aria-hidden className="size-3.5" />
                {t('alwaysOn')}
              </Pill>
            </span>
            <span className="text-muted-foreground text-sm">{tModules('about.CORE')}</span>
          </span>
        </li>
        {[...on, ...off].map((m) => {
          const enabled = context.modules.includes(m);
          return (
            <li
              key={m}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3"
              data-testid={`module-${m}`}
            >
              <span className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{moduleName(m)}</span>
                  {enabled ? (
                    <Pill tone="success">
                      <CheckCircle2Icon aria-hidden className="size-3.5" />
                      {t('on')}
                    </Pill>
                  ) : (
                    <Pill tone="neutral">{tModules('notInPlan')}</Pill>
                  )}
                </span>
                <span className="text-muted-foreground text-sm">{tModules(`about.${m}`)}</span>
              </span>
              {!enabled && owner && <ModuleTrialAction module={m} owner />}
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}

function ChecklistCard({ owner }: { owner: boolean }) {
  const t = useTranslations('plan');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const q = useSetupChecklistData();
  const hide = useHideChecklist();
  return (
    <SectionCard id="plan-checklist" title={t('checklistTitle')} hint={t('checklistHint')}>
      {q.isPending ? (
        <Skeleton className="h-12" />
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(q.error)}</AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm" data-testid="plan-checklist-progress">
            {t('checklistProgress', {
              done: formatCount(q.data.done, locale),
              total: formatCount(q.data.total, locale),
            })}
          </p>
          {owner ? (
            <ToggleField
              id="checklist-shown"
              // While saving it shows the new value; a failed save shows the server's again.
              checked={hide.isPending ? !hide.variables : !q.data.hidden}
              disabled={hide.isPending}
              onChange={(shown) =>
                hide.mutate(!shown, {
                  onSuccess: () => toast.success(t('saved')),
                  onError: (e) => toast.error(describe(e)),
                })
              }
              label={t('showOnDashboard')}
              hint={t('showOnDashboardHint')}
            />
          ) : (
            <p className="text-muted-foreground text-sm">
              {q.data.hidden ? t('hiddenByOwner') : t('shownOnDashboard')}
            </p>
          )}
        </div>
      )}
    </SectionCard>
  );
}
