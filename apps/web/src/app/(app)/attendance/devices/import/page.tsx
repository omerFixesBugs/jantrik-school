'use client';

import { LockIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { AttendanceTabs, isAdminRole } from '@/components/attendance/attendance-tabs';
import { LogImportScreen } from '@/components/devices/log-import';
import { PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { useMeContext } from '@/lib/hooks';

/** Import a device's attendance log file (OWNER and ADMIN, like the other devices screens). */
export default function DeviceLogImportPage() {
  const t = useTranslations('devices.import');
  const tDevices = useTranslations('devices.devices');
  const { data: context } = useMeContext();
  return (
    <PageGate page="attendance">
      <div className="flex flex-col gap-5">
        <AttendanceTabs active="devices" />
        {isAdminRole(context?.roles) ? (
          <Suspense fallback={<Skeleton className="rounded-card h-96" />}>
            <LogImportScreen />
          </Suspense>
        ) : (
          <>
            <h2 className="text-xl font-semibold sm:text-2xl">{t('title')}</h2>
            <Alert>
              <LockIcon aria-hidden />
              <AlertDescription>{tDevices('adminOnly')}</AlertDescription>
            </Alert>
          </>
        )}
      </div>
    </PageGate>
  );
}
