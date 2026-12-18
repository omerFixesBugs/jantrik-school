'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LibraryNotice } from '@/components/library/kit';
import { MemberView } from '@/components/library/member-view';
import { PageGate } from '@/components/page-gate';
import { idParam } from '@/lib/admission-leads';

/** A student member's page (P2-4.6): the id from the address, checked before any call. */
export default function LibraryStudentPage() {
  return (
    <PageGate page="library">
      <Member />
    </PageGate>
  );
}

function Member() {
  const t = useTranslations('library.member');
  const id = idParam(useParams<{ id: string }>().id);
  return id ? (
    <MemberView kind="STUDENT" id={id} />
  ) : (
    <LibraryNotice>{t('notFound')}</LibraryNotice>
  );
}
