'use client';

import { useParams } from 'next/navigation';
import { KioskScreen } from '@/components/kiosk/kiosk-screen';
import { PageGate } from '@/components/page-gate';

/** The card kiosk itself (P2-9.6): full screen, without the app's shell (lib/kiosk/bare.ts). */
export default function KioskPage() {
  const { deviceId } = useParams<{ deviceId: string }>();
  return (
    <PageGate page="kiosk">
      <KioskScreen deviceId={deviceId} />
    </PageGate>
  );
}
