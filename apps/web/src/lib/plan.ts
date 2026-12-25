'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LockableModule, ModuleTrialRequestView } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/auth/auth-provider';
import { useNavLabel } from '@/lib/nav-label';
import type { NavKey } from '@/lib/navigation';

/** Each module's page in the sidebar: its name comes from there (nav.<key>), unless OWN_NAME. */
export const MODULE_NAV: Record<LockableModule, NavKey> = {
  ATTENDANCE: 'attendance',
  FEES: 'fees',
  EXAMS: 'exams',
  HIFZ: 'hifz',
  DONATIONS: 'donations',
  BOARDING: 'boarding',
  LESSON_EVAL: 'lessonEval',
  ACCOUNTS: 'accounts',
  PAYROLL: 'payroll',
  DIARY: 'diary',
  ADMISSION_CRM: 'admissionFollowUps',
  LIBRARY: 'library',
  TRANSPORT: 'transport',
  ASSETS: 'assets',
};

/**
 * Modules whose name on /plan and their locked page is their own (modules.name.<m>), not their
 * sidebar item's: the CRM's item is its follow-ups, and the module is what the platform calls it,
 * "Admission enquiries (CRM)" (review round 1 of #176: one name for the CRM).
 */
export const OWN_NAME = ['ADMISSION_CRM'] as const satisfies readonly LockableModule[];
type OwnNamed = (typeof OWN_NAME)[number];
const ownNamed = (m: LockableModule): m is OwnNamed =>
  (OWN_NAME as readonly LockableModule[]).includes(m);

/** A module's name on /plan and its locked page, from `modules` and `nav` translators. */
export function moduleName(
  m: LockableModule,
  modules: (key: `name.${OwnNamed}`) => string,
  navLabel: (key: NavKey) => string,
): string {
  return ownNamed(m) ? modules(`name.${m}`) : navLabel(MODULE_NAV[m]);
}

/** moduleName in a component. */
export function useModuleName(): (m: LockableModule) => string {
  const t = useTranslations('modules');
  const navLabel = useNavLabel();
  return (m) => moduleName(m, (key) => t(key), navLabel);
}

const key = (tenantId: string | undefined) => ['plan-module-requests', tenantId];

/** GET /plan/module-requests (OWNER/ADMIN): the open trial requests. */
export function useModuleRequests(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: key(session?.tenant?.id),
    queryFn: () => client.api<ModuleTrialRequestView[]>('/plan/module-requests'),
    enabled: enabled && Boolean(session?.tenant),
  });
}

/** POST /plan/module-requests (OWNER): ask Jantrik for a trial; nothing is switched on. */
export function useRequestTrial() {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (module: LockableModule) =>
      client.api<ModuleTrialRequestView>('/plan/module-requests', {
        method: 'POST',
        json: { module },
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(session?.tenant?.id) }),
  });
}
