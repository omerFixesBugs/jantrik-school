'use client';

import { CheckScreen } from '@/components/diary/check-screen';
import { PageGate } from '@/components/page-gate';

/** Checking one homework (diary item 11, DI-2): who did it, partly, not, or was excused. */
export default function DiaryCheckPage() {
  return (
    <PageGate page="diary">
      <CheckScreen />
    </PageGate>
  );
}
