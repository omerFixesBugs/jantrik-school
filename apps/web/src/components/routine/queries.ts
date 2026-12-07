'use client';

import { useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  ClassRoomView,
  RoutineBellResponse,
  RoutineEditor,
  RoutineVersionsResponse,
  RoutineWeek,
} from '@jantrik/shared';
import type { AuthClient } from '@/lib/auth/auth-client';
import { useAuth } from '@/lib/auth/auth-provider';
import { weekPath, type WeekTarget } from '@/lib/routine/week';

// The class routine's reads (build program item 9). Every key starts with ['routine', tenant], so
// a write refreshes them all at once (`invalidateRoutine`).

export const routineKeys = {
  all: (tenantId: string | undefined) => ['routine', tenantId] as const,
  versions: (tenantId: string | undefined, yearId: string | null) =>
    ['routine', tenantId, 'versions', yearId ?? 'current'] as const,
  bell: (tenantId: string | undefined, versionId: string) =>
    ['routine', tenantId, 'bell', versionId] as const,
  rooms: (tenantId: string | undefined) => ['routine', tenantId, 'rooms'] as const,
  editor: (tenantId: string | undefined, versionId: string, sectionId: string) =>
    ['routine', tenantId, 'editor', versionId, sectionId] as const,
  week: (tenantId: string | undefined, path: string) =>
    ['routine', tenantId, 'week', path] as const,
  child: (tenantId: string | undefined, childId: string) =>
    ['routine', tenantId, 'child', childId] as const,
};

export const invalidateRoutine = (queryClient: QueryClient, tenantId: string | undefined) =>
  queryClient.invalidateQueries({ queryKey: routineKeys.all(tenantId) });

/** GET /routine/versions: the year's versions, its sections and the teaching staff (the office). */
export function useRoutineVersions(yearId: string | null, enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: routineKeys.versions(session?.tenant?.id, yearId),
    queryFn: () =>
      client.api<RoutineVersionsResponse>(
        `/routine/versions${yearId ? `?${new URLSearchParams({ yearId })}` : ''}`,
      ),
    enabled,
  });
}

export function useRoutineBell(versionId: string | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: routineKeys.bell(session?.tenant?.id, versionId ?? ''),
    queryFn: () => client.api<RoutineBellResponse>(`/routine/versions/${versionId}/bell`),
    enabled: versionId !== null,
  });
}

export function useRoutineRooms(enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: routineKeys.rooms(session?.tenant?.id),
    queryFn: () => client.api<ClassRoomView[]>('/routine/rooms'),
    enabled,
  });
}

/**
 * GET /routine/versions/:id/editor: fetched again each time the editor opens, so the draft starts
 * from what is saved and who is busy now.
 */
export function useRoutineEditor(versionId: string | null, sectionId: string | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: routineKeys.editor(session?.tenant?.id, versionId ?? '', sectionId ?? ''),
    queryFn: () =>
      client.api<RoutineEditor>(
        `/routine/versions/${versionId}/editor?${new URLSearchParams({ sectionId: sectionId! })}`,
      ),
    enabled: versionId !== null && sectionId !== null,
    refetchOnMount: 'always',
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** A week: a section's, a teacher's, a room's, the master routine or the caller's own. */
export function useRoutineWeek(target: WeekTarget | null, date?: string | null) {
  const { client, session } = useAuth();
  const path = target ? weekPath(target, date) : '';
  return useQuery({
    queryKey: routineKeys.week(session?.tenant?.id, path),
    queryFn: () => client.api<RoutineWeek>(path),
    enabled: target !== null && (target.kind === 'master' || target.kind === 'my' || !!target.id),
  });
}

/** GET /me/children/:id/routine (the guardian's own child; 404 for anyone else's). */
export function useChildRoutine(childId: string) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: routineKeys.child(session?.tenant?.id, childId),
    queryFn: () => client.api<RoutineWeek>(`/me/children/${childId}/routine`),
  });
}

/** A CSV from the API saved under our own file name. */
export async function downloadRoutineCsv(client: AuthClient, path: string, filename: string) {
  const blob = await client.download(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
