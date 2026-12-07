'use client';

import { useParams } from 'next/navigation';
import { BoardsGate } from '@/components/exam-boards/kit';
import { BoardListScreen } from '@/components/exam-boards/list-screen';

/** A marhala's list in an exam year: markaz, fees, candidates (build program item 7). */
export default function BoardListPage() {
  const { id, marhalaId } = useParams<{ id: string; marhalaId: string }>();
  return (
    <BoardsGate>
      <BoardListScreen yearId={id} marhalaId={marhalaId} />
    </BoardsGate>
  );
}
