'use client';

import { MarksheetIssuePage } from '@/components/exams/marksheet-issue';
import { PageGate } from '@/components/page-gate';

/**
 * Issue a published class's (or section's) marksheets and print them (sprint 1 P9b, Task 14).
 * Module EXAMS and DOCUMENTS (SS-2a.6): the designs and serials are the register's.
 */
export default function MarksheetsPage() {
  return (
    <PageGate page="exams" needs={['DOCUMENTS']}>
      <MarksheetIssuePage />
    </PageGate>
  );
}
