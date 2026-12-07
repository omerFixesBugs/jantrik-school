'use client';

import { BoardsScreen } from '@/components/exam-boards/boards-screen';
import { BoardsGate } from '@/components/exam-boards/kit';

/** Exams → বোর্ড নিবন্ধন: the boards, marhalas and exam years (build program item 7). */
export default function ExamBoardsPage() {
  return (
    <BoardsGate>
      <BoardsScreen />
    </BoardsGate>
  );
}
