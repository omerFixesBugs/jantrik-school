'use client';

import { useParams } from 'next/navigation';
import { ChildHifzView } from '@/components/hifz/child-hifz-view';

/** A guardian's view of one child's Hifz: the para map and the last 30 days, read only. */
export default function ChildHifzPage() {
  const { id } = useParams<{ id: string }>();
  return <ChildHifzView childId={id} />;
}
