'use client';

import { PageGate } from '@/components/page-gate';
import { TestimonialBatch } from '@/components/documents/testimonial-batch';

/** Testimonials for a whole batch (workload item 3): OWNER and ADMIN. */
export default function TestimonialBatchPage() {
  return (
    <PageGate page="documents">
      <TestimonialBatch />
    </PageGate>
  );
}
