'use client';

import { useMutation } from '@tanstack/react-query';
import {
  HIK_HTTPS_PORT,
  formatCount,
  hikPath,
  type DeviceList,
  type DeviceView,
  type HikCredentials,
} from '@jantrik/shared';
import { KeyRoundIcon, TriangleAlertIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { hikDroppedRows, hikHttpsOffered } from '@/lib/devices/hikvision';
import { useDevicesError, useInvalidateDevices } from './kit';
import { CopyRow, GuideStatus, guideValue } from './setup-guide';

/**
 * How to point a Hikvision terminal at us (phase 2 item 10a, P2-10.12), Bangla first: the server,
 * the ports and, right after the terminal was added or got a new key, its URL with the key, its
 * user name and its password, shown this once (Jantrik keeps only their hashes). Later the guide
 * offers "new key" instead: the old key stops at once. Below the steps, the events the terminal
 * sent that were not punches, per code (P2-10.19).
 */
export function HikSetupGuide({
  device,
  setup,
  credentials,
  onCredentials,
  onOpenChange,
}: {
  device: DeviceView | null;
  setup: DeviceList['setup'];
  /** This device's credentials, only while just made; null afterwards. */
  credentials: HikCredentials | null;
  onCredentials: (deviceId: string, credentials: HikCredentials) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('devices.devices.hikGuide');
  const tGuide = useTranslations('devices.devices.guide');
  const locale = useLocale() as Locale;
  const message = useDevicesError();
  const invalidate = useInvalidateDevices();
  const { client } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const renew = useMutation({
    mutationFn: (d: DeviceView) =>
      client.api<HikCredentials>(`/attendance/devices/${d.id}/hik-key`, { method: 'POST' }),
    onSuccess: (c, d) => {
      setConfirming(false);
      invalidate();
      onCredentials(d.id, c);
      toast.success(t('newKeyDone'));
    },
    onError: (e) => toast.error(message(e)),
  });

  // HTTPS on 443 only for a domain name: an IP address gets no public certificate.
  const https = hikHttpsOffered(setup.host);
  const steps: ReactNode[] = device
    ? [
        t('step1'),
        t.rich('step2', { v: guideValue }),
        t.rich('step3', { host: setup.host, v: guideValue }),
        https
          ? t.rich('step4', {
              https: String(HIK_HTTPS_PORT),
              http: String(setup.port),
              v: guideValue,
            })
          : t.rich('step4HttpOnly', { http: String(setup.port), v: guideValue }),
        t.rich('step5', { v: guideValue }),
        t('step6'),
        t.rich('step7', { v: guideValue }),
        ...(device.direction === 'BOTH' ? [t.rich('step8Both', { v: guideValue })] : []),
        t.rich('step9', { v: guideValue }),
        t('step10'),
      ]
    : [];
  const dropped = device ? hikDroppedRows(device.hikDropped) : [];

  return (
    <>
      <Sheet open={device !== null} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
          data-testid="hik-guide"
        >
          <SheetHeader className="pe-12">
            <SheetTitle className="text-lg">{t('title', { name: device?.name ?? '' })}</SheetTitle>
            <SheetDescription>{t('description')}</SheetDescription>
          </SheetHeader>
          {device && (
            <div className="flex flex-col gap-5 px-4 pb-6">
              <div aria-live="polite">
                <GuideStatus device={device} hik />
              </div>

              {credentials && (
                <div
                  className="bg-warning-soft flex items-start gap-3 rounded-lg px-3 py-3"
                  data-testid="hik-once"
                >
                  <TriangleAlertIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium">{t('onceTitle')}</span>
                    <span className="text-muted-foreground text-sm">{t('onceBody')}</span>
                  </div>
                </div>
              )}

              <dl className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 rounded-lg border p-3">
                <CopyRow label={tGuide('server')} text={setup.host} testId="hik-host" />
                {https && (
                  <CopyRow
                    label={t('httpsPort')}
                    text={String(HIK_HTTPS_PORT)}
                    testId="hik-https"
                  />
                )}
                <CopyRow label={t('httpPort')} text={String(setup.port)} testId="hik-http" />
                {credentials && (
                  <>
                    <CopyRow label={t('url')} text={hikPath(credentials.key)} testId="hik-url" />
                    <CopyRow label={t('user')} text={credentials.user} testId="hik-user" />
                    <CopyRow
                      label={t('password')}
                      text={credentials.password}
                      testId="hik-password"
                    />
                  </>
                )}
              </dl>

              {!credentials && (
                <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="hik-hidden">
                  <p className="text-sm">{t('hiddenBody')}</p>
                  <div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirming(true)}
                      data-testid="hik-new-key"
                    >
                      <KeyRoundIcon aria-hidden />
                      {t('newKey')}
                    </Button>
                  </div>
                </div>
              )}

              <ol className="flex flex-col gap-3">
                {steps.map((step, i) => (
                  <li key={i} className="flex gap-3">
                    <span
                      aria-hidden
                      className="bg-primary-soft text-primary-ink font-numeric flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold"
                    >
                      {formatCount(i + 1, locale)}
                    </span>
                    <span className="min-w-0 pt-0.5 leading-relaxed">{step}</span>
                  </li>
                ))}
              </ol>

              {dropped.length > 0 && (
                <section className="flex flex-col gap-2" data-testid="hik-dropped">
                  <h3 className="font-semibold">{t('droppedTitle')}</h3>
                  <p className="text-muted-foreground text-sm">{t('droppedHint')}</p>
                  <table className="w-full text-sm">
                    <caption className="sr-only">{t('droppedTitle')}</caption>
                    <thead>
                      <tr className="text-muted-foreground border-b text-start">
                        <th scope="col" className="py-1.5 text-start font-medium">
                          {t('droppedEvent')}
                        </th>
                        <th scope="col" className="py-1.5 text-end font-medium">
                          {t('droppedCount')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {dropped.map((row) => (
                        <tr key={row.code} className="border-b last:border-0">
                          <td className="py-1.5">
                            {row.kind === 'access'
                              ? t('droppedAccess', { code: row.code })
                              : row.kind === 'event'
                                ? t('droppedType', { type: row.type })
                                : t(`dropped${row.kind}`)}
                          </td>
                          <td className="font-numeric py-1.5 text-end">
                            {formatCount(row.count, locale)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('newKeyTitle', { name: device?.name ?? '' })}
        body={t('newKeyBody')}
        confirmLabel={t('newKeyConfirm')}
        pending={renew.isPending}
        onConfirm={() => device && renew.mutate(device)}
      />
    </>
  );
}
