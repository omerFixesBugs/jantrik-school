'use client';

import { useTranslations } from 'next-intl';
import { useLabel, useMeContext } from '@/lib/hooks';
import type { NavKey } from '@/lib/navigation';
import { binSeesAll } from '@/lib/recycle-bin-roles';

/**
 * Nav item text. Uses tenant labels, so a coaching centre reads "Course & Batch". The recycle bin
 * is "Items you deleted" for a teacher, who sees only those.
 */
export function useNavLabel() {
  const t = useTranslations('nav');
  const label = useLabel();
  const { data } = useMeContext();
  return (key: NavKey): string => {
    switch (key) {
      case 'students':
        return t('students', { student: label('student', 'Student') });
      case 'recycleBin':
        return !data || binSeesAll(data.roles) ? t('recycleBin') : t('recycleBinOwn');
      default:
        return t(key);
    }
  };
}
