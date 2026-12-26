'use client';

import { useQuery } from '@tanstack/react-query';
import type { KioskLoginConfig } from '@jantrik/shared';
import { LinkIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { ApiError, SignedOutError } from '@/lib/api/errors';
import { KioskController } from '@/lib/kiosk/controller';
import { kioskLoginApi } from '@/lib/kiosk/login-api';
import { monotonicNow, queueKey, readQueue } from '@/lib/kiosk/queue';
import { makeAudio, playTone } from '@/lib/kiosk/tones';
import { KioskRunning, StartScreen } from './kiosk-screen';

/*
 * The card kiosk on a paired tablet (phase 2 item 9c; docs/devices.md → Kiosk login): the same
 * screen as a person's kiosk (KioskRunning), run by the tablet's own login (its cookie) instead
 * of anyone's session: /api/kiosk, no app shell, no account. Not paired, revoked or its kiosk
 * switched off: it says so and links to /kiosk/pair.
 */

interface Loaded {
  config: KioskLoginConfig;
  sentAt: number;
  receivedAt: number;
}

/**
 * The login's own queue on this tablet (taps queued under it go only under it): the login stands
 * for the person, and for the institute too (one login is one institute's; the page never learns
 * the institute's id, the cookie holds it).
 */
const ownerOf = (config: KioskLoginConfig) => `login-${config.login.id}`;
const LOGIN_TENANT = 'login';

export function KioskLoginScreen() {
  const t = useTranslations('devices.kiosk');
  const loaded = useQuery({
    queryKey: ['kiosk-login-config'],
    queryFn: async (): Promise<Loaded> => {
      const sentAt = monotonicNow();
      const config = await kioskLoginApi.api<KioskLoginConfig>('/kiosk/config');
      return { config, sentAt, receivedAt: monotonicNow() };
    },
    staleTime: Infinity,
    refetchOnReconnect: false,
    retry: (count, error) =>
      !(error instanceof SignedOutError) &&
      !(error instanceof ApiError && error.status < 500) &&
      count < 2,
  });
  const [kiosk, setKiosk] = useState<KioskController | null>(null);
  const photo = useCallback(
    (ticket: string) => kioskLoginApi.download(`/kiosk/photo/${ticket}`),
    [],
  );

  useEffect(() => {
    if (!kiosk) return;
    kiosk.start();
    return () => kiosk.dispose();
  }, [kiosk]);

  const start = () => {
    if (!loaded.data) return;
    const { config, sentAt, receivedAt } = loaded.data;
    const audio = makeAudio();
    setKiosk(
      new KioskController({
        api: kioskLoginApi.api,
        userId: ownerOf(config),
        tenantId: LOGIN_TENANT,
        deviceId: config.kiosk.id,
        base: '/kiosk',
        cardFormat: config.cardFormat,
        serverTime: config.serverTime,
        sentAt,
        receivedAt,
        play: (sound) => playTone(audio, sound),
        onConfigChange: () => void loaded.refetch(),
      }),
    );
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      void document.documentElement
        .requestFullscreen({ navigationUI: 'hide' })
        .catch(() => undefined);
    }
  };

  if (kiosk && loaded.data) {
    return (
      <KioskRunning
        kiosk={kiosk}
        config={loaded.data.config}
        photo={photo}
        // Back to Start: the tablet stays on this page (it has nowhere else to go).
        onLeave={() => setKiosk(null)}
        login
      />
    );
  }
  const error = loaded.error;
  const refused =
    error instanceof SignedOutError
      ? t('login.notPaired')
      : error instanceof ApiError && error.status === 404
        ? t('start.notFound')
        : error instanceof ApiError && error.status === 403
          ? t('login.forbidden')
          : null;
  const config = loaded.data?.config;
  return (
    <StartScreen
      loaded={config ?? null}
      error={error}
      refused={refused}
      back={
        config ? (
          <p className="text-muted-foreground text-sm" data-testid="kiosk-login-name">
            {t('login.tablet', { name: config.login.name })}
          </p>
        ) : (
          <ButtonLink variant="link" href="/kiosk/pair" data-testid="kiosk-pair-link">
            <LinkIcon aria-hidden />
            {t('login.pair')}
          </ButtonLink>
        )
      }
      pending={loaded.isPending}
      queued={
        config ? readQueue(queueKey(ownerOf(config), LOGIN_TENANT, config.kiosk.id)).taps.length : 0
      }
      otherQueued={0}
      onStart={start}
      onRetry={() => void loaded.refetch()}
    />
  );
}
