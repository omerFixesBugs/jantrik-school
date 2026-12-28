'use client';

import {
  formatCount,
  LOCKABLE_MODULES,
  type MeContext,
  type PlanPackageView,
} from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2Icon, PackageIcon } from 'lucide-react';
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
import { useAuth } from '@/lib/auth/auth-provider';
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
          <PackageCard />
          <ModulesCard context={context} />
          <ChecklistCard owner={context.roles.includes('OWNER')} />
        </div>
      )}
    </PageGate>
  );
}

/** The institute's package while it pays by one (GET /plan/package), else null. */
function usePlanPackage(): PlanPackageView['package'] {
  const { client, session } = useAuth();
  const q = useQuery({
    queryKey: ['plan-package', session?.tenant?.id],
    queryFn: () => client.api<PlanPackageView>('/plan/package'),
    enabled: Boolean(session?.tenant),
  });
  return q.data?.package ?? null;
}

/**
 * The institute's package while it pays by one (self-serve step 2c, SS-2c.8): its name and the
 * modules it includes, read only, as Jantrik set them on the plan. Nothing while it has none.
 */
function PackageCard() {
  const t = useTranslations('plan');
  const locale = useLocale() as Locale;
  const moduleName = useModuleName();
  const pkg = usePlanPackage();
  if (!pkg) return null;
  return (
    <SectionCard id="plan-package" title={t('packageTitle')} hint={t('packageHint')}>
      <div className="flex items-start gap-3" data-testid="plan-package">
        <PackageIcon aria-hidden className="text-primary-ink mt-0.5 size-5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-semibold">{locale === 'bn' ? pkg.nameBn : pkg.nameEn}</p>
          <p className="text-muted-foreground text-sm">
            {t('packageIncludes', {
              modules: [t('core'), ...pkg.modules.map((m) => moduleName(m))].join(', '),
            })}
          </p>
        </div>
      </div>
    </SectionCard>
  );
}

function ModulesCard({ context }: { context: MeContext }) {
  const t = useTranslations('plan');
  const tModules = useTranslations('modules');
  const moduleName = useModuleName();
  const pkg = usePlanPackage();
  const owner = context.roles.includes('OWNER');
  const on = LOCKABLE_MODULES.filter((m) => context.modules.includes(m));
  const off = LOCKABLE_MODULES.filter((m) => !context.modules.includes(m));
  return (
    <SectionCard
      id="plan-modules"
      title={t('modulesTitle')}
      hint={owner ? t('modulesHintOwner') : t('modulesHintAdmin')}
    >
      {/* A module on without the module it needs does nothing and is not billed (SS-2b.10); one
          inside the package is paid for by it, and only does nothing. */}
      <ModuleNeedsWarning
        enabled={context.modules}
        inPackage={pkg ? ['CORE', ...pkg.modules] : undefined}
        name={moduleName}
      />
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
