'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  ChildLessonEval,
  LessonEvalBooksResponse,
  LessonEvalSectionsResponse,
  LessonEvalSheet,
} from '@jantrik/shared';
import { useAuth } from '@/lib/auth/auth-provider';
import { useMeContext } from '@/lib/hooks';

/**
 * The screen's `book` value for "no book": the subject's sheet without a book (for a subject
 * with active books, the marks given before it had them, read only).
 */
export const NO_BOOK = 'none';

export interface SheetParams {
  sectionId: string;
  subjectId: string;
  bookId: string | null;
  month: string;
}

export const lessonEvalKeys = {
  all: (tenantId: string | undefined) => ['lesson-eval', tenantId] as const,
  sections: (tenantId: string | undefined) => ['lesson-eval', tenantId, 'sections'] as const,
  sheet: (tenantId: string | undefined, p: SheetParams) =>
    ['lesson-eval', tenantId, 'sheet', p.sectionId, p.subjectId, p.bookId, p.month] as const,
  child: (tenantId: string | undefined, studentId: string, month: string | undefined) =>
    ['lesson-eval', tenantId, 'child', studentId, month ?? 'this'] as const,
  books: (tenantId: string | undefined, classLevelId: string) =>
    ['lesson-eval', tenantId, 'books', classLevelId] as const,
};

/** GET /lesson-eval/sections: the sections the caller marks (all for OWNER/ADMIN). */
export function useLessonSections() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: lessonEvalKeys.sections(session?.tenant?.id),
    queryFn: () => client.api<LessonEvalSectionsResponse>('/lesson-eval/sections'),
  });
}

export const sheetQuery = (p: SheetParams): string =>
  new URLSearchParams({
    sectionId: p.sectionId,
    subjectId: p.subjectId,
    ...(p.bookId ? { bookId: p.bookId } : {}),
    month: p.month,
  }).toString();

/**
 * GET /lesson-eval/sheet: one section, subject (and book) and month. Fetched again every time the
 * sheet opens, as the Hifz day (lib/hifz/day-query.ts): the screen builds its state from the load
 * it waits for, never from a snapshot in the cache; a refetch while it is open changes nothing on
 * screen, and a save that meets a newer mark gets the conflict prompt.
 */
export function useLessonSheet(p: SheetParams | null) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: p ? lessonEvalKeys.sheet(session?.tenant?.id, p) : ['lesson-eval', 'none'],
    queryFn: () => client.api<LessonEvalSheet>(`/lesson-eval/sheet?${sheetQuery(p!)}`),
    enabled: p !== null,
    refetchOnMount: 'always',
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** GET /me/children/:id/lesson-eval (the guardian's own child; 404 for anyone else's). */
export function useChildLessonEval(studentId: string, month?: string, enabled = true) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: lessonEvalKeys.child(session?.tenant?.id, studentId, month),
    queryFn: () =>
      client.api<ChildLessonEval>(
        `/me/children/${studentId}/lesson-eval${month ? `?month=${month}` : ''}`,
      ),
    enabled: enabled && Boolean(studentId),
  });
}

/** GET /lesson-eval/books?classLevelId= (setup, OWNER/ADMIN). */
export function useLessonBooks(classLevelId: string) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: lessonEvalKeys.books(session?.tenant?.id, classLevelId),
    queryFn: () =>
      client.api<LessonEvalBooksResponse>(
        `/lesson-eval/books?classLevelId=${encodeURIComponent(classLevelId)}`,
      ),
    enabled: Boolean(classLevelId),
  });
}

/** A guardian whose institute runs LESSON_EVAL (the API checks too: 404 for another's child). */
export function useGuardianLessonEvalOn(): boolean | undefined {
  const { data } = useMeContext();
  if (!data) return undefined;
  return data.roles.includes('GUARDIAN') && data.modules.includes('LESSON_EVAL');
}
