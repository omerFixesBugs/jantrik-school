'use client';

import { useQuery } from '@tanstack/react-query';
import type { HifzOverview, HifzStudentReport, IsoDate } from '@jantrik/shared';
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
