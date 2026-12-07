'use client';

import { useParams } from 'next/navigation';
import { ChildRoutineView } from '@/components/routine/child-view';

/** A guardian's view of one child's class routine: the section's week, read only. */
export default function ChildRoutinePage() {
  const { id } = useParams<{ id: string }>();
  return <ChildRoutineView childId={id} />;
}
