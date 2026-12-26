'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatCount,
  formatKioskPairCode,
  KIOSK_LOGIN_IDLE_DAYS,
  KIOSK_LOGIN_MAX,
  kioskLoginName,
  toBanglaDigits,
  type DeviceView,
  type KioskLoginList,
  type KioskLoginView,
  type KioskPairingStatus,
  type KioskPairingView,
} from '@jantrik/shared';
import {
  CircleCheckIcon,
  KeyRoundIcon,
  TabletSmartphoneIcon,
  TimerIcon,
  TimerOffIcon,
  UnlinkIcon,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { LoadError } from '@/components/fees/reports/kit';
import { TextField } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { ConfirmDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { deviceKeys } from '@/lib/devices/keys';
import { kioskLoginStateShown } from '@/lib/devices/kiosk-login-state';
import { useCountdown } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { Ascii, formatSeen, useDevicesError } from './kit';

/** While a code is pending its state is read this often, so its use shows up. */
const PAIRING_POLL_MS = 3_000;

/** The QR (the qrcode library) loads only when a code is shown. */
const QrCodeSvg = dynamic(() => import('@/components/documents/qr-code').then((m) => m.QrCodeSvg), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

/**
 * A card kiosk's tablet logins (phase 2 item 9c; docs/devices.md → Kiosk login): Pair a tablet (a
 * name, then a 12-character code, large, with its countdown, its link and QR; then when it was
 * used, or that it expired unused) and the logins with who paired each and when, when it was last
 * used and from where, and Revoke. OWNER/ADMIN (the devices screen). Mounted per opening, so a
 * code never outlives the dialog.
 */
export function KioskLoginsDialog({
  device,
  onOpenChange,
}: {
  device: DeviceView;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('devices.devices.kioskLogins');
  const locale = useLocale() as Locale;
  const devicesError = useDevicesError();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const key = deviceKeys.kioskLogins(session?.tenant?.id, device.id);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<KioskPairingView | null>(null);
  const [revoking, setRevoking] = useState<KioskLoginView | null>(null);

  const logins = useQuery({
    queryKey: key,
    queryFn: () => client.api<KioskLoginList>(`/attendance/devices/${device.id}/kiosk-logins`),
  });

  const message = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'KIOSK_LOGIN_LIMIT') {
      return t('limit', { max: formatCount(KIOSK_LOGIN_MAX, locale) });
    }
    if (e instanceof ApiError && e.code === 'KIOSK_LOGIN_REVOKED') return t('alreadyRevoked');
    return devicesError(e);
  };
  const makeCode = useMutation({
    mutationFn: (value: string) =>
      client.api<KioskPairingView>(`/attendance/devices/${device.id}/kiosk-pairing`, {
        method: 'POST',
        json: { name: value },
      }),
    onSuccess: (p) => {
      setPairing(p);
      setName('');
    },
    onError: (e) => toast.error(message(e)),
  });
  const revoke = useMutation({
    mutationFn: (login: KioskLoginView) =>
      client.api<KioskLoginView>(
        `/attendance/devices/${device.id}/kiosk-logins/${login.id}/revoke`,
        { method: 'POST' },
      ),
    onSuccess: (login) => {
      setRevoking(null);
      toast.success(t('revoked', { name: login.name }));
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (e) => {
      setRevoking(null);
      toast.error(message(e));
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const valid = kioskLoginName(name);
    if (valid === null) {
      setNameError(t('nameInvalid'));
      return;
    }
    setNameError(null);
    makeCode.mutate(valid);
  };

  return (
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          data-testid="kiosk-logins"
        >
          <DialogHeader>
            <DialogTitle>{t('title', { name: device.name })}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>

          {!device.isActive ? (
            <Alert>
              <AlertDescription>{t('switchedOff')}</AlertDescription>
            </Alert>
          ) : pairing ? (
            <PairingPanel
              device={device}
              pairing={pairing}
              onUsed={() => void queryClient.invalidateQueries({ queryKey: key })}
              onDone={() => setPairing(null)}
            />
          ) : (
            <form
              onSubmit={submit}
              className="flex flex-col gap-3 sm:flex-row sm:items-start"
              noValidate
              data-testid="kiosk-pairing-form"
            >
              <TextField
                id="kiosk-login-name"
                label={t('name')}
                value={name}
                onChange={(v) => {
                  setName(v);
                  setNameError(null);
                }}
                placeholder={t('namePlaceholder')}
                hint={t('nameHint')}
                error={nameError}
                required
                maxLength={60}
                className="flex-1"
                data-testid="kiosk-login-name"
              />
              <Button
                type="submit"
                className="sm:mt-6"
                disabled={makeCode.isPending}
                data-testid="kiosk-pair-make"
              >
                <KeyRoundIcon aria-hidden />
                {t('pair')}
              </Button>
            </form>
          )}

          <div className="flex flex-col gap-2">
            <h3 className="text-base font-semibold">{t('listTitle')}</h3>
            {logins.isPending ? (
              <Skeleton className="h-24 rounded-lg" />
            ) : logins.isError ? (
              <LoadError error={logins.error} onRetry={() => void logins.refetch()} />
            ) : logins.data.logins.length === 0 ? (
              <p className="text-muted-foreground">{t('none')}</p>
            ) : (
              <>
                <ul className="flex flex-col divide-y rounded-lg border">
                  {logins.data.logins.map((l) => {
                    const state = kioskLoginStateShown(l);
                    return (
                      <li
                        key={l.id}
                        className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center"
                        data-testid="kiosk-login"
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <TabletSmartphoneIcon
                              aria-hidden
                              className="text-muted-foreground size-4 shrink-0"
                            />
                            <span className="font-semibold break-words">{l.name}</span>
                            <Pill tone={state.tone}>
                              {t(state.label, {
                                days: formatCount(KIOSK_LOGIN_IDLE_DAYS, locale),
                              })}
                            </Pill>
                          </span>
                          <span className="text-muted-foreground text-sm">
                            {t('paired', {
                              name: displayUserName(l.createdBy, locale),
                              when: formatSeen(l.createdAt, locale),
                            })}
                          </span>
                          <span className="text-muted-foreground text-sm">
                            {l.lastUsedAt === null ? (
                              t('neverUsed')
                            ) : (
                              <>
                                {t('lastUsed', { when: formatSeen(l.lastUsedAt, locale) })}
                                {l.lastIp && (
                                  <>
                                    {' · '}
                                    <Ascii value={l.lastIp} mono className="break-all" />
                                  </>
                                )}
                              </>
                            )}
                          </span>
                          {l.revokedAt !== null && (
                            <span className="text-muted-foreground text-sm">
                              {l.revokedBy
                                ? t('revokedBy', {
                                    name: displayUserName(l.revokedBy, locale),
                                    when: formatSeen(l.revokedAt, locale),
                                  })
                                : // Revoked naming no one: the tablet paired again gave it up.
                                  t('revokedAuto', { when: formatSeen(l.revokedAt, locale) })}
                            </span>
                          )}
                        </div>
                        {l.revokedAt === null && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="self-start sm:self-center"
                            onClick={() => setRevoking(l)}
                            data-testid="kiosk-login-revoke"
                          >
                            <UnlinkIcon aria-hidden />
                            {t('revoke')}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {logins.data.truncated && (
                  <p className="text-muted-foreground text-sm">
                    {t('truncated', { count: formatCount(logins.data.logins.length, locale) })}
                  </p>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('revokeTitle', { name: revoking?.name ?? '' })}
        body={t('revokeBody')}
        confirmLabel={t('revoke')}
        pending={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking)}
      />
    </>
  );
}

/**
 * A code just made: large in three groups, its countdown, the link (`/kiosk/pair#<code>`: the
 * fragment never reaches a server) and its QR, until it is used (when, by which tablet), expires
 * unused or ends (a newer code, the kiosk changed). Its state is read while it is pending.
 */
function PairingPanel({
  device,
  pairing,
  onUsed,
  onDone,
}: {
  device: DeviceView;
  pairing: KioskPairingView;
  onUsed: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('devices.devices.kioskLogins');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const secondsLeft = useCountdown(Date.parse(pairing.expiresAt));
  const status = useQuery({
    queryKey: deviceKeys.kioskPairing(session?.tenant?.id, device.id, pairing.id),
    queryFn: () =>
      client.api<KioskPairingStatus>(
        `/attendance/devices/${device.id}/kiosk-pairing/${pairing.id}`,
      ),
    refetchInterval: (query) =>
      (query.state.data?.state ?? 'PENDING') === 'PENDING' ? PAIRING_POLL_MS : false,
  });
  const state = status.data?.state ?? 'PENDING';
  // Once, when the code turns used: the list then shows the new tablet.
  const used = useRef(onUsed);
  useEffect(() => {
    used.current = onUsed;
  });
  useEffect(() => {
    if (state === 'USED') used.current();
  }, [state]);
  const shown = formatKioskPairCode(pairing.code);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const link = `${origin}/kiosk/pair#${pairing.code}`;
  const linkText = `${origin.replace(/^https?:\/\//, '')}/kiosk/pair#${shown}`;
  const digits = (s: string) => (locale === 'bn' ? toBanglaDigits(s) : s);
  const left = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  const pending = state === 'PENDING' && secondsLeft > 0;

  return (
    <section
      className="bg-muted/40 flex flex-col items-center gap-3 rounded-lg border p-5 text-center"
      aria-live="polite"
      data-testid="kiosk-pairing-code"
      data-state={pending ? 'PENDING' : state === 'PENDING' ? 'EXPIRED' : state}
    >
      <p className="text-muted-foreground text-sm">{t('codeFor', { name: pairing.name })}</p>
      {pending ? (
        <>
          <span data-testid="kiosk-pairing-value">
            <Ascii
              value={shown}
              mono
              className="text-3xl font-semibold tracking-[0.12em] sm:text-4xl"
            />
          </span>
          <p className="text-muted-foreground inline-flex items-center gap-1.5 text-sm">
            <TimerIcon aria-hidden className="size-4" />
            {t('codeLeft', { time: digits(left) })}
          </p>
          <div
            className="size-40 overflow-hidden rounded-md border bg-white p-1"
            role="img"
            aria-label={t('qr')}
          >
            <QrCodeSvg value={link} />
          </div>
          <p className="max-w-prose text-sm">
            {t.rich('codeHow', {
              url: () => <Ascii value={linkText} mono className="font-semibold break-all" />,
            })}
          </p>
        </>
      ) : state === 'USED' && status.data?.usedAt ? (
        <p
          className="inline-flex items-center gap-1.5 font-medium"
          data-testid="kiosk-pairing-used"
        >
          <CircleCheckIcon aria-hidden className="text-success size-5 shrink-0" />
          {t('codeUsed', {
            time: formatSeen(status.data.usedAt, locale),
            name: status.data.login?.name ?? pairing.name,
          })}
        </p>
      ) : state === 'ENDED' ? (
        <p className="font-medium" data-testid="kiosk-pairing-ended">
          {t('codeEnded')}
        </p>
      ) : (
        <p
          className="inline-flex items-center gap-1.5 font-medium"
          data-testid="kiosk-pairing-expired"
        >
          <TimerOffIcon aria-hidden className="text-muted-foreground size-5 shrink-0" />
          {t('codeExpiredAt', { time: formatSeen(pairing.expiresAt, locale) })}
        </p>
      )}
      <Button variant="outline" onClick={onDone}>
        {t('done')}
      </Button>
    </section>
  );
}
