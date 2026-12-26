'use client';

import type { SupportStatus } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { usePlatformError } from '@/components/platform/institute-kit';
import { Badge } from '@/components/ui/badge';
import { ApiError } from '@/lib/api/errors';

const STATUS_VARIANT = {
  OPEN: 'info',
  WAITING: 'warning',
  RESOLVED: 'success',
  CLOSED: 'secondary',
} as const;

/** A ticket's status as Jantrik reads it, as a pill with a dot (never colour alone). */
export function TicketStatusBadge({ status }: { status: SupportStatus }) {
  const t = useTranslations('platformSupport');
  return (
    <Badge variant={STATUS_VARIANT[status]} data-testid="ticket-status" data-status={status}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {t(`statuses.${status}`)}
    </Badge>
  );
}

/** Support's and the trial inbox's refusals in words, then the platform's. */
export function useSupportPlatformError() {
  const t = useTranslations('platformSupport');
  const explain = usePlatformError();
  return useCallback(
    (e: unknown): string => {
      if (e instanceof ApiError) {
        const known: Record<string, string> = {
          TICKET_CLOSED: t('errorClosed'),
          BODY_REQUIRED: t('errorBody'),
          NOTE_REQUIRED: t('trial.errorNote'),
          TRIAL_REQUEST_CLOSED: t('trial.errorClosed'),
          STALE: t('errorStale'),
        };
        if (e.code && known[e.code]) return known[e.code]!;
        if (e.status === 404) return t('notFound');
      }
      return explain(e);
    },
    [t, explain],
  );
}
