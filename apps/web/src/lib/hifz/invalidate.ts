import type { QueryClient } from '@tanstack/react-query';

/** After a lesson or a para changed: the day views, the halaqa counts and the overview. */
export function invalidateHifz(
  queryClient: QueryClient,
  tenantId: string | undefined,
  studentId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ['hifz-day', tenantId] });
  void queryClient.invalidateQueries({ queryKey: ['hifz-halaqas', tenantId] });
  void queryClient.invalidateQueries({ queryKey: ['hifz-overview', tenantId] });
  if (studentId) {
    void queryClient.invalidateQueries({ queryKey: ['hifz-student', tenantId, studentId] });
  }
}
