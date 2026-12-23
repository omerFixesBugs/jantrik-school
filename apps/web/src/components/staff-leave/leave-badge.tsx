'use client';

import { formatCount, type StaffLeaveSummary } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { leaveBadgeCount, leaveKeys } from '@/lib/staff-leave-keys';
import { cn } from '@/lib/utils';

/** The leave summary (the menu's count and the dashboard card share it, one request). */
export function useLeaveSummary() {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: leaveKeys.summary(tenantId),
    queryFn: () => client.api<StaffLeaveSummary>('/staff-leave/summary'),
    enabled: Boolean(tenantId),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  });
}

/**
 * The count beside "Leave" in the sidebar (SL-13): for an owner or admin what waits for their
 * decision, plus anyone's own decisions not opened yet. Nothing while loading or when zero.
 */
export function LeaveBadge({ active, collapsed }: { active: boolean; collapsed?: boolean }) {
  const t = useTranslations('shell');
  const locale = useLocale() as Locale;
  const { data } = useLeaveSummary();
  const count = leaveBadgeCount(data);
  if (count <= 0) return null;
  return (
    <span
      data-testid="leave-count"
      aria-label={t('leaveCount', { count: formatCount(count, locale) })}
      className={cn(
        'min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-semibold',
        active
          ? 'bg-sidebar-primary-foreground text-sidebar-primary'
          : 'bg-primary text-primary-foreground',
        collapsed && 'absolute -end-0.5 -top-0.5 min-w-4 px-1 text-[10px] leading-4',
      )}
    >
      {formatCount(count, locale)}
    </span>
  );
}
