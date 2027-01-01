'use client';

import {
  formatDate,
  type PlatformSignupRequest,
  type PlatformSignupRequestPage,
} from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { RotateCcwIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { SectionCard } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { platformApi } from '@/lib/platform/platform-api';

// Opened by "Grant another trial": the dialog loads then, not with the institute page.
const SignupDecisionDialog = dynamic(
  () => import('@/components/platform/signup-decision-dialog').then((m) => m.SignupDecisionDialog),
  { loading: () => null },
);

/**
 * A self-serve institute's sign-up (self-serve step 6c, SS-6c.7): when it was made from the
 * website, and "Grant another trial" to its phone (once, with a reason), or who granted it.
 * Nothing for an institute no sign-up made.
 */
export function SignupTrialCard({ tenantId }: { tenantId: string }) {
  const t = useTranslations('platformSignups');
  const locale = useLocale() as Locale;
  const [open, setOpen] = useState<PlatformSignupRequest | null>(null);
  const params = new URLSearchParams({ state: 'COMPLETED', institute: tenantId, pageSize: '1' });
  const q = useQuery({
    queryKey: ['platform-signup-requests', params.toString()],
    queryFn: () => platformApi<PlatformSignupRequestPage>(`/platform/signup-requests?${params}`),
  });
  const r = q.data?.items[0];
  if (!r) return null;
  const date = (iso: string) => formatDate(new Date(iso), locale, 'medium');
  return (
    <SectionCard id="institute-signup" title={t('cardTitle')} hint={t('cardHint')}>
      <p className="text-sm" data-testid="institute-signup-line">
        {t('cardSignedUp', { date: date(r.completedAt ?? r.createdAt) })}
      </p>
      {r.trialReleasedAt ? (
        <p className="text-muted-foreground text-sm" data-testid="institute-signup-released">
          {t('cardReleased', { date: date(r.trialReleasedAt), name: r.trialReleasedBy ?? '—' })}
          {/* The reason is cleared with the person, 90 days after the sign-up completed. */}
          {r.trialReleaseReason && ` ${t('reasonLine', { reason: r.trialReleaseReason })}`}
        </p>
      ) : (
        <Button
          variant="outline"
          className="w-fit"
          onClick={() => setOpen(r)}
          data-testid="institute-signup-release"
        >
          <RotateCcwIcon aria-hidden />
          {t('action_release')}
        </Button>
      )}
      {open && (
        <SignupDecisionDialog request={open} action="release" onClose={() => setOpen(null)} />
      )}
    </SectionCard>
  );
}
