'use client';

import { LockIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { isAdminRole } from '@/components/attendance/attendance-tabs';
import { AssignScreen } from '@/components/kiosk/assign-screen';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useMeContext } from '@/lib/hooks';

/** Tap to assign (P2-9.17): owners and admins give cards by tapping them on the reader. */
export default function KioskAssignPage() {
  const t = useTranslations('devices.kiosk');
  const { deviceId } = useParams<{ deviceId: string }>();
  const { data: context } = useMeContext();
  return (
    <PageGate page="kiosk">
      {isAdminRole(context?.roles) ? (
        <AssignScreen deviceId={deviceId} />
      ) : (
        <div className="flex flex-col gap-5">
          <h2 className="text-xl font-semibold sm:text-2xl">{t('picker.assign')}</h2>
          <Alert>
            <LockIcon aria-hidden />
            <AlertDescription>{t('assign.adminOnly')}</AlertDescription>
          </Alert>
        </div>
      )}
    </PageGate>
  );
}
