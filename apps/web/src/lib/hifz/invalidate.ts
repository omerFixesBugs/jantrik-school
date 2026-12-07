import type { QueryClient } from '@tanstack/react-query';

/**
 * After a lesson, a tilawat, a shabina or a para changed: the day and week views, the halaqa
 * counts, the overview and the student's reports (the monthly ones too).
 */
export function invalidateHifz(
  queryClient: QueryClient,
  tenantId: string | undefined,
  studentId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ['hifz-day', tenantId] });
  void queryClient.invalidateQueries({ queryKey: ['hifz-halaqas', tenantId] });
  void queryClient.invalidateQueries({ queryKey: ['hifz-overview', tenantId] });
  void queryClient.invalidateQueries({ queryKey: ['hifz-week', tenantId] });
  if (studentId) {
    void queryClient.invalidateQueries({ queryKey: ['hifz-student', tenantId, studentId] });
    void queryClient.invalidateQueries({ queryKey: ['hifz-month', tenantId, studentId] });
  }
}
