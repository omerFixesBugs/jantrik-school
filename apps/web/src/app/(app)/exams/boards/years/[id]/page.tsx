'use client';

import { useParams } from 'next/navigation';
import { BoardsGate } from '@/components/exam-boards/kit';
import { BoardYearScreen } from '@/components/exam-boards/year-screen';

/** A board's exam year: each marhala's list, its fees and the year's total (build program item 7). */
export default function BoardYearPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <BoardsGate>
      <BoardYearScreen yearId={id} />
    </BoardsGate>
  );
}
