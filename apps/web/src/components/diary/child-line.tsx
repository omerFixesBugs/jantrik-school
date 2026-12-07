'use client';

import dynamic from 'next/dynamic';
import { useChildDiaryToday, useGuardianDiaryOn } from './queries';

// Apart from the child's page (child-view.tsx): the dashboard loads only this, and the line's
// own code only when there is something to show.
const ChildDiaryLineCard = dynamic(() => import('./child-line-card'));

/**
 * The child card's diary line (HW-31): only when the child has entries today. Nothing while
 * loading, on an error or when empty: no skeleton, no space taken.
 */
export function ChildDiaryLine({ childId }: { childId: string }) {
  const on = useGuardianDiaryOn();
  const q = useChildDiaryToday(childId, on === true);
  if (!on || !q.data || q.data.homework + q.data.classwork === 0) return null;
  return <ChildDiaryLineCard childId={childId} counts={q.data} />;
}
