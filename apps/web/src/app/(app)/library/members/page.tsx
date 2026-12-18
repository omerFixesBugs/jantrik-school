'use client';

import { useTranslations } from 'next-intl';
import { SectionCard } from '@/components/form-kit';
import { BackLink, LibraryNotice, useLibraryAccess } from '@/components/library/kit';
import { MemberSearch } from '@/components/library/member-search';
import { PageGate } from '@/components/page-gate';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * The library's members (P2-4.6): every active student enrolled this year and every active staff
 * member, found by name, student number, or class, section and roll; each opens their page.
 */
export default function MembersPage() {
  return (
    <PageGate page="library">
      <Members />
    </PageGate>
  );
}

function Members() {
  const t = useTranslations('library.member');
  const tc = useTranslations('library.common');
  const access = useLibraryAccess();
  if (access.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!access.data?.circulate) return <LibraryNotice>{t('keepersOnly')}</LibraryNotice>;
  return (
    <div className="flex flex-col gap-5">
      <BackLink href="/library" label={tc('back')} />
      <SectionCard id="members-find" title={t('findTitle')} hint={t('findHint')}>
        <MemberSearch id="members-search" byClass />
      </SectionCard>
    </div>
  );
}
