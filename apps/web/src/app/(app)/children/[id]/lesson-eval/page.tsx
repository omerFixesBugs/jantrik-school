'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { ChildLessonEvalView } from '@/components/lesson-eval/child-view';

/** A guardian's view of one child's daily lesson marks: the month per subject and the year. */
export default function ChildLessonEvalPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <Suspense>
      <ChildLessonEvalView childId={id} />
    </Suspense>
  );
}
