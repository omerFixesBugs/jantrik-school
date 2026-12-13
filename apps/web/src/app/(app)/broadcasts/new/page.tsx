'use client';

import { useQuery } from '@tanstack/react-query';
import {
  DIARY_KIND_LABELS,
  diaryKindLabelKey,
  type DiaryEntrySmsDraft,
  type NoticeManageItem,
} from '@jantrik/shared';
import { useSearchParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { Suspense } from 'react';
import { BroadcastComposer } from '@/components/notices/broadcast-composer';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * A new broadcast. From a notice (`?notice=<id>`), the text starts with the institute's name, a
 * colon and the notice's title, which the admin may change (P6-M). From a diary entry
 * (`?diary=<id>`, DI-3d, HW-14), it is aimed at the entry's section and says its class, subject,
 * kind and text, all of which the admin may change, with the broadcast's own preview, cost and
 * confirmation. Otherwise the text starts with the name only.
 */
export default function NewBroadcastPage() {
  return (
    <Suspense>
      <NewBroadcast />
    </Suspense>
  );
}

function NewBroadcast() {
  const params = useSearchParams();
  const noticeId = params.get('notice');
  const diaryId = params.get('diary');
  const { client, session } = useAuth();
  const { data: context } = useMeContext();
  const locale = useLocale() as Locale;
  const label = useLabel();
  const entry = useQuery({
    queryKey: ['diary', session?.tenant?.id, 'sms', diaryId],
    queryFn: () => client.api<DiaryEntrySmsDraft>(`/diary/entries/${diaryId}/sms`),
    enabled: Boolean(diaryId) && !noticeId,
    retry: false,
  });
  const notice = useQuery({
    queryKey: ['notices', session?.tenant?.id, 'manage', noticeId],
    queryFn: () => client.api<NoticeManageItem>(`/notices/manage/${noticeId}`),
    enabled: Boolean(noticeId),
  });
  if (!context || (noticeId && notice.isPending) || (diaryId && !noticeId && entry.isPending)) {
    return (
      <PageGate page="broadcasts">
        <Skeleton className="h-96" />
      </PageGate>
    );
  }
  const prefix = `${context.tenant.name}: `;
  const e = entry.data;
  const diaryBody = () => {
    if (!e) return prefix;
    const key = diaryKindLabelKey(e.kind) as keyof typeof DIARY_KIND_LABELS;
    const kind = label(key, DIARY_KIND_LABELS[key][locale === 'bn' ? 0 : 1]);
    const where = `${displayName(e.section.classLevel.nameBn, e.section.classLevel.nameEn, locale)} ${e.section.name}`;
    const subject = e.subject ? `${displayName(e.subject.nameBn, e.subject.nameEn, locale)}, ` : '';
    return `${prefix}${where} — ${subject}${kind}: ${e.body}`;
  };
  return (
    <PageGate page="broadcasts">
      <BroadcastComposer
        initialBody={notice.data ? `${prefix}${notice.data.title}` : diaryBody()}
        noticeId={notice.data?.id ?? null}
        initialTargets={
          e && !notice.data ? [{ classLevelId: e.classLevelId, sectionId: e.sectionId }] : []
        }
      />
    </PageGate>
  );
}
