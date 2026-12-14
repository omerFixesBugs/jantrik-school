'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type {
  ChildDiary,
  ChildDiaryToday,
  DiaryDay,
  DiaryOverview,
  DiarySectionsResponse,
  DiaryUnreadCount,
  DiaryWeek,
  IsoDate,
} from '@jantrik/shared';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';

export const diaryKeys = {
  all: (tenantId: string | undefined) => ['diary', tenantId] as const,
  sections: (tenantId: string | undefined) => ['diary', tenantId, 'sections'] as const,
  day: (tenantId: string | undefined, sectionId: string, date: IsoDate | undefined) =>
    ['diary', tenantId, 'day', sectionId, date ?? 'today'] as const,
  week: (tenantId: string | undefined, sectionId: string, from: IsoDate | undefined) =>
    ['diary', tenantId, 'week', sectionId, from ?? 'this'] as const,
  overview: (tenantId: string | undefined, date: IsoDate | undefined) =>
    ['diary', tenantId, 'overview', date ?? 'today'] as const,
  child: (tenantId: string | undefined, studentId: string, to: IsoDate | undefined) =>
    ['diary', tenantId, 'child', studentId, to ?? 'today'] as const,
  childToday: (tenantId: string | undefined, studentId: string) =>
    ['diary', tenantId, 'child-today', studentId] as const,
  unread: (tenantId: string | undefined) => ['diary', tenantId, 'unread'] as const,
  settings: (tenantId: string | undefined) => ['diary', tenantId, 'settings'] as const,
  estimate: (tenantId: string | undefined) => ['diary', tenantId, 'settings', 'estimate'] as const,
};

const qs = (q: Record<string, string | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** GET /diary/sections: the sections the caller writes for (all for OWNER/ADMIN). */
export function useDiarySections() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.sections(session?.tenant?.id),
    queryFn: () => client.api<DiarySectionsResponse>('/diary/sections'),
  });
}

/**
 * GET /diary/day: one section's day. Fetched again every time the day opens (as the Hifz day,
 * lib/hifz/day-query.ts): the screen builds its state from the load it waits for, never from a
 * snapshot in the cache; a save that meets a newer entry gets the conflict prompt.
 */
export function useDiaryDay(sectionId: string, date: IsoDate | undefined) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.day(session?.tenant?.id, sectionId, date),
    queryFn: () => client.api<DiaryDay>(`/diary/day${qs({ sectionId, date })}`),
    refetchOnMount: 'always',
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** GET /diary/week: a section's seven days (and its print). */
export function useDiaryWeek(sectionId: string, from: IsoDate | undefined) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.week(session?.tenant?.id, sectionId, from),
    queryFn: () => client.api<DiaryWeek>(`/diary/week${qs({ sectionId, from })}`),
    enabled: Boolean(sectionId),
  });
}

/** GET /diary/overview (OWNER/ADMIN). */
export function useDiaryOverview(date: IsoDate | undefined) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.overview(session?.tenant?.id, date),
    queryFn: () => client.api<DiaryOverview>(`/diary/overview${qs({ date })}`),
  });
}

/** GET /me/children/:id/diary (the guardian's own child; 404 for anyone else's). */
export function useChildDiary(studentId: string, to: IsoDate | undefined, enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.child(session?.tenant?.id, studentId, to),
    queryFn: () => client.api<ChildDiary>(`/me/children/${studentId}/diary${qs({ to })}`),
    enabled: enabled && Boolean(studentId),
  });
}

/** GET /me/children/:id/diary/today: the dashboard line's counts. */
export function useChildDiaryToday(studentId: string, enabled: boolean) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.childToday(session?.tenant?.id, studentId),
    queryFn: () => client.api<ChildDiaryToday>(`/me/children/${studentId}/diary/today`),
    enabled: enabled && Boolean(studentId),
    retry: false,
  });
}

/** GET /me/diary/unread-count: the guardian's unread entries of the last 7 days, by child (DI-3c). */
export function useDiaryUnread(enabled: boolean) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: diaryKeys.unread(session?.tenant?.id),
    queryFn: () => client.api<DiaryUnreadCount>('/me/diary/unread-count'),
    enabled,
    retry: false,
    // As the notices' count: new posts show when the guardian comes back to the tab.
    refetchOnWindowFocus: true,
  });
}

/**
 * Marks the entries a child's diary page has shown read (DI-3c), only while the child has unread
 * ones: the server marks those of them the child sees, so an older week or a page from the cache
 * never clears what was not shown. Then the unread count is asked again.
 */
export function useMarkChildDiaryRead(studentId: string, shown: readonly string[] | null) {
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const tenantId = session?.tenant?.id;
  const unread = useDiaryUnread(shown !== null).data?.children[studentId] ?? 0;
  const { mutate, isPending } = useMutation({
    mutationFn: (entryIds: readonly string[]) =>
      client.api<void>(`/me/children/${studentId}/diary/read`, {
        method: 'POST',
        json: { entryIds },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: diaryKeys.unread(tenantId) }),
  });
  const key = shown?.join(',') ?? '';
  useEffect(() => {
    if (shown && shown.length > 0 && unread > 0 && !isPending) mutate(shown);
    // Once per shown set and unread count: `key` stands for `shown`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, unread]);
}

/** A guardian whose institute runs DIARY (the API checks too: 404 for another's child). */
export function useGuardianDiaryOn(): boolean | undefined {
  const { data } = useMeContext();
  if (!data) return undefined;
  return data.roles.includes('GUARDIAN') && data.modules.includes('DIARY');
}
