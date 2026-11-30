'use client';

import { PageGate } from '@/components/page-gate';
import { RegisterPage } from '@/components/register/register-kit';

/** The issued documents register (sprint 1 P9a): OWNER and ADMIN. */
export default function DocumentRegisterPage() {
  return (
    <PageGate page="documents">
      <RegisterPage />
    </PageGate>
  );
}
