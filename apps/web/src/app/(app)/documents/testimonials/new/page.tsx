'use client';

import { PageGate } from '@/components/page-gate';
import { TestimonialForm } from '@/components/documents/leaving-forms';

/** The testimonial form (sprint 1 P9b): OWNER and ADMIN. */
export default function TestimonialNewPage() {
  return (
    <PageGate page="documents">
      <TestimonialForm />
    </PageGate>
  );
}
