'use client';

import ChildDiaryLineCard from './child-line-card';
import { useChildDiaryToday, useDiaryUnread, useGuardianDiaryOn } from './queries';

// Apart from the child's page (child-view.tsx): the dashboard loads only this, with next/dynamic,
// and only where DIARY is on.

/**
 * The child card's diary line (HW-31): only when the child has entries today or unread ones of
 * the last 7 days (DI-3c). Nothing while loading, on an error or when empty: no skeleton, no
 * space taken.
 */
export function ChildDiaryLine({ childId }: { childId: string }) {
  const on = useGuardianDiaryOn();
  const q = useChildDiaryToday(childId, on === true);
  const unread = useDiaryUnread(on === true).data?.children[childId] ?? 0;
  if (!on || !q.data || q.data.homework + q.data.classwork + unread === 0) return null;
  return <ChildDiaryLineCard childId={childId} counts={q.data} unread={unread} />;
}
