'use client';

import { MarksheetIssuePage } from '@/components/exams/marksheet-issue';
import { PageGate } from '@/components/page-gate';

/**
 * Issue a published class's (or section's) marksheets and print them (sprint 1 P9b, Task 14).
 * Module EXAMS only (the owner's decision of 28 Dec 2026, MK-4): the designs are read under exams.
 */
export default function MarksheetsPage() {
  return (
    <PageGate page="exams">
      <MarksheetIssuePage />
    </PageGate>
  );
}
