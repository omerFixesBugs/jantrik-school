'use client';

import type { DiaryEntryView } from '@jantrik/shared';
import { MessageSquareTextIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ButtonLink } from '@/components/ui/button';
import { useMeContext } from '@/lib/hooks';

/**
 * One live entry as an SMS (DI-3d, HW-14): the owner or an admin opens the broadcast composer with
 * the entry's section and text filled in, and sends it there with its own preview, cost and
 * confirmation. Teachers never send SMS, so they never see it; nor does an institute without the
 * broadcasts (module NOTICES, SS-2a.6).
 */
export function SmsLink({ entry }: { entry: DiaryEntryView }) {
  const t = useTranslations('diary.common');
  const { data: context } = useMeContext();
  const office = context?.roles.some((r) => r === 'OWNER' || r === 'ADMIN') ?? false;
  const broadcasts = context?.modules.includes('NOTICES') ?? false;
  if (!office || !broadcasts || entry.status !== 'LIVE') return null;
  return (
    <div className="print:hidden">
      <ButtonLink
        href={`/broadcasts/new?diary=${entry.id}`}
        variant="outline"
        size="sm"
        className="min-h-11"
        data-testid="diary-sms-link"
      >
        <MessageSquareTextIcon aria-hidden />
        {t('sendSms')}
      </ButtonLink>
    </div>
  );
}
