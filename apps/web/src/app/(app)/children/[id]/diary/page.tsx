'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { ChildDiaryView } from '@/components/diary/child-view';

/** A guardian's view of one child's class diary: the week, today first, and what is due soon. */
export default function ChildDiaryPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <Suspense>
      <ChildDiaryView childId={id} />
    </Suspense>
  );
}
