'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LockableModule,
  ModuleTrialRequestView,
  TrialModuleInput,
  TrialModuleResult,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/auth/auth-provider';
import { useNavLabel } from '@/lib/nav-label';
import type { NavKey } from '@/lib/navigation';

/**
 * Each module's page in the sidebar: its name comes from there (nav.<key>), unless OWN_NAME.
 * Online payments have no page of their own (they live in the fees area): OWN_NAME only.
 */
export const MODULE_NAV: Record<Exclude<LockableModule, 'ONLINE_PAYMENTS'>, NavKey> = {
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
  ADMISSION: 'admission',
  NOTICES: 'notices',
  DOCUMENTS: 'documents',
};

/**
 * Modules whose name on /plan and their locked page is their own (modules.name.<m>), not their
 * sidebar item's: the CRM's item is its follow-ups, and the module is what the platform calls it,
 * "Admission enquiries (CRM)" (review round 1 of #176: one name for the CRM); NOTICES has two
 * items (notices, SMS broadcasts) and ONLINE_PAYMENTS none (SS-2a.9).
 */
export const OWN_NAME = [
  'ADMISSION_CRM',
  'NOTICES',
  'ONLINE_PAYMENTS',
] as const satisfies readonly LockableModule[];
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

/**
 * PUT /plan/modules (OWNER, self-serve step 4b, SS-4b.8): one module on or off during a self-serve
 * trial; no other module changes. The institute's modules (the sidebar, the gates, /plan) come
 * from the context, read again after, so the page shows the server's state, another owner's or
 * the platform's switches included; so is the trial, which a refusal may have ended. The mutation
 * stays pending until both are read again.
 */
export function useSwitchTrialModule() {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TrialModuleInput) =>
      client.api<TrialModuleResult>('/plan/modules', { method: 'PUT', json: input }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['me-context'] }),
        queryClient.invalidateQueries({ queryKey: ['plan-trial'] }),
      ]),
  });
}
