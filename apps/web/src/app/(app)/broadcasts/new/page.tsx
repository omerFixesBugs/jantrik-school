'use client';

import { useQuery } from '@tanstack/react-query';
import {
  DIARY_KIND_LABELS,
  diaryKindLabelKey,
  type DiaryEntrySmsDraft,
  type NoticeManageItem,
} from '@jantrik/shared';
import { useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { ArrowLeftIcon } from 'lucide-react';
import { BroadcastComposer } from '@/components/notices/broadcast-composer';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage, useLabel, useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';

/**
 * A new broadcast. From a notice (`?notice=<id>`), the text starts with the institute's name, a
 * colon and the notice's title, which the admin may change (P6-M). From a diary entry
 * (`?diary=<id>`, DI-3d, HW-14), it is aimed at the entry's section and says its class, subject,
 * kind and text, all of which the admin may change, with the broadcast's own preview, cost and
 * confirmation; an entry that cannot be read (withdrawn, gone, its section not in this year) says
 * so instead of opening a composer aimed at the whole institute. Otherwise the text starts with
 * the name only.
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
  const t = useTranslations('notices.broadcasts');
  const describe = useErrorMessage();
  const entry = useQuery({
    queryKey: ['diary', session?.tenant?.id, 'sms', diaryId],
    queryFn: () => client.api<DiaryEntrySmsDraft>(`/diary/entries/${diaryId}/sms`),
    enabled: Boolean(diaryId) && !noticeId,
    retry: false,
    // The composer reads its text once: always the entry as it is now (an edit or a withdrawal
    // since the last visit), never a cached copy; and no refetch under the admin's typing.
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const notice = useQuery({
    queryKey: ['notices', session?.tenant?.id, 'manage', noticeId],
    queryFn: () => client.api<NoticeManageItem>(`/notices/manage/${noticeId}`),
    enabled: Boolean(noticeId),
  });
  const fromDiary = Boolean(diaryId) && !noticeId;
  if (!context || (noticeId && notice.isPending) || (fromDiary && entry.isPending)) {
    return (
      <PageGate page="broadcasts">
        <Skeleton className="h-96" />
      </PageGate>
    );
  }
  if (fromDiary && entry.error && !entry.data) {
    const e = entry.error;
    const gone = e instanceof ApiError && [404, 409, 422].includes(e.status);
    return (
      <PageGate page="broadcasts">
        <div className="flex flex-col items-start gap-4" data-testid="broadcast-diary-error">
          <Alert variant="destructive">
            <AlertDescription>{gone ? t('diaryUnavailable') : describe(e)}</AlertDescription>
          </Alert>
          <ButtonLink variant="ghost" href="/broadcasts">
            <ArrowLeftIcon aria-hidden />
            {t('back')}
          </ButtonLink>
        </div>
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
