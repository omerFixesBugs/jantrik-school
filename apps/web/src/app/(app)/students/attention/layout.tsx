import type { ReactNode } from 'react';
import { RouteMessages } from '@/i18n/route-messages-provider';

/** Students needing attention (workload item d): its own words and the form kit's. */
export default function StudentsAttentionLayout({ children }: { children: ReactNode }) {
  return <RouteMessages area="studentsAttention">{children}</RouteMessages>;
}
