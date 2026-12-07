'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  HifzMonthReport,
  HifzOverview,
  HifzSettings,
  HifzStudentReport,
  HifzWeek,
  IsoDate,
} from '@jantrik/shared';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';

/** GET /hifz/students/:id (staff) or, for a guardian, GET /me/children/:id/hifz. */
export function useHifzStudent(studentId: string, as: 'staff' | 'guardian', enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-student', session?.tenant?.id, studentId, as],
    queryFn: () =>
      client.api<HifzStudentReport>(
        as === 'staff' ? `/hifz/students/${studentId}` : `/me/children/${studentId}/hifz`,
      ),
    enabled: enabled && Boolean(studentId),
  });
}

/** GET /hifz/overview (OWNER/ADMIN). */
export function useHifzOverview(date?: IsoDate) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-overview', session?.tenant?.id, date ?? 'today'],
    queryFn: () =>
      client.api<HifzOverview>(`/hifz/overview${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  });
}

/** A guardian whose institute runs HIFZ (the API checks too: 404 for another's child). */
export function useGuardianHifzOn(): boolean | undefined {
  const { data } = useMeContext();
  if (!data) return undefined;
  return data.roles.includes('GUARDIAN') && data.modules.includes('HIFZ');
}

/** GET /hifz/halaqas/:sectionId/week: the week of a day (this week when left out). */
export function useHifzWeek(sectionId: string, weekOf?: IsoDate) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-week', session?.tenant?.id, sectionId, weekOf ?? 'this'],
    queryFn: () =>
      client.api<HifzWeek>(
        `/hifz/halaqas/${sectionId}/week${weekOf ? `?weekOf=${encodeURIComponent(weekOf)}` : ''}`,
      ),
    enabled: Boolean(sectionId),
  });
}

/** The monthly report: GET /hifz/students/:id/month (staff) or the guardian's own child's. */
export function useHifzMonth(studentId: string, as: 'staff' | 'guardian', month?: string) {
  const { client, session } = useAuth();
  const base =
    as === 'staff' ? `/hifz/students/${studentId}/month` : `/me/children/${studentId}/hifz/month`;
  return useQuery({
    queryKey: ['hifz-month', session?.tenant?.id, studentId, as, month ?? 'this'],
    queryFn: () =>
      client.api<HifzMonthReport>(`${base}${month ? `?month=${encodeURIComponent(month)}` : ''}`),
    enabled: Boolean(studentId),
  });
}

/** GET /hifz/settings (OWNER/ADMIN): the guardian view switch. */
export function useHifzSettings() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['hifz-settings', session?.tenant?.id],
    queryFn: () => client.api<HifzSettings>('/hifz/settings'),
  });
}

/** The madrasa has switched the guardian view off (HR-10): every guardian Hifz route says so. */
export const isGuardianViewOff = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 403 && error.code === 'HIFZ_GUARDIAN_VIEW_OFF';
