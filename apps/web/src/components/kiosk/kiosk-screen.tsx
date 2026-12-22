'use client';

import { useQuery } from '@tanstack/react-query';
import { formatCount, formatTime, type KioskConfig } from '@jantrik/shared';
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  CloudOffIcon,
  CloudUploadIcon,
  HourglassIcon,
  LogOutIcon,
  ScanLineIcon,
  WifiIcon,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { Pill } from '@/components/kit/pill';
import { LanguageToggle } from '@/components/language-toggle';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';
import { KioskController, type KioskState } from '@/lib/kiosk/controller';
import { monotonicNow, otherAccountsWaiting, queueKey, readQueue } from '@/lib/kiosk/queue';
import { CardReader } from '@/lib/kiosk/reader';
import { makeAudio, playTone } from '@/lib/kiosk/tones';
import { cn } from '@/lib/utils';
import { KioskPanel, KioskRecent, type KioskPhotoLoader } from './kiosk-panel';

/*
 * The card kiosk (phase 2 item 9, P2-9.6, P2-9.9, P2-9.17; docs/devices.md → Card kiosk): full
 * screen without the app's shell. Start (a gesture: full screen and sound need one), then every
 * read of the USB reader goes through the reader check and the controller (lib/kiosk), which
 * queues it on this computer and sends it.
 */

/** Holding the corner this long asks whether to leave. */
const HOLD_MS = 3_000;

interface Loaded {
  config: KioskConfig;
  sentAt: number;
  receivedAt: number;
}

export function KioskScreen({ deviceId }: { deviceId: string }) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const userId = session?.user.id;
  const loaded = useQuery({
    queryKey: ['attendance-kiosk-config', tenantId, deviceId],
    queryFn: async (): Promise<Loaded> => {
      // By the clock that never steps: the controller keeps tap times on it.
      const sentAt = monotonicNow();
      const config = await client.api<KioskConfig>(`/attendance/kiosk/${deviceId}/config`);
      return { config, sentAt, receivedAt: monotonicNow() };
    },
    enabled: Boolean(tenantId),
    // Read once per opening: the controller corrects the clock from then on.
    staleTime: Infinity,
    refetchOnReconnect: false,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  const [kiosk, setKiosk] = useState<KioskController | null>(null);
  const router = useRouter();
  const t = useTranslations('devices.kiosk');
  const kioskId = loaded.data?.config.kiosk.id;
  const photo = useCallback(
    (ticket: string) => client.download(`/attendance/kiosk/${kioskId}/photo/${ticket}`),
    [client, kioskId],
  );

  useEffect(() => {
    if (!kiosk) return;
    kiosk.start();
    return () => kiosk.dispose();
  }, [kiosk]);

  const start = () => {
    if (!loaded.data || !userId || !tenantId) return;
    const { config, sentAt, receivedAt } = loaded.data;
    // Inside the click: browsers allow sound and full screen only after a gesture.
    const audio = makeAudio();
    setKiosk(
      new KioskController({
        api: client.api.bind(client),
        userId,
        tenantId,
        deviceId: config.kiosk.id,
        cardFormat: config.cardFormat,
        serverTime: config.serverTime,
        sentAt,
        receivedAt,
        play: (sound) => playTone(audio, sound),
        // The card format changed: the name, direction and words are read again too.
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
        onLeave={() => router.push('/attendance/kiosk')}
      />
    );
  }
  const notFound = loaded.error instanceof ApiError && loaded.error.status === 404;
  return (
    <StartScreen
      loaded={loaded.data?.config ?? null}
      error={loaded.error}
      refused={notFound ? t('start.notFound') : null}
      back={
        <ButtonLink variant="link" href="/attendance/kiosk">
          <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
          {t('start.back')}
        </ButtonLink>
      }
      pending={loaded.isPending}
      queued={
        userId && tenantId && loaded.data
          ? readQueue(queueKey(userId, tenantId, loaded.data.config.kiosk.id)).taps.length
          : 0
      }
      otherQueued={
        userId && tenantId && loaded.data
          ? otherAccountsWaiting(userId, tenantId, loaded.data.config.kiosk.id)
          : 0
      }
      onStart={start}
      onRetry={() => void loaded.refetch()}
    />
  );
}

/** Before Start: the kiosk, what waits on this computer, and Start (or why it cannot open). */
export function StartScreen({
  loaded,
  error,
  refused,
  back,
  pending,
  queued,
  otherQueued,
  onStart,
  onRetry,
}: {
  loaded: KioskConfig | null;
  error: unknown;
  /** The load was refused for good (switched off, not paired): this text, no retry. */
  refused: string | null;
  /** Below the card: the way back (a person's), or another way on (a kiosk login's). */
  back: ReactNode;
  pending: boolean;
  queued: number;
  /** Taps another account left here for this kiosk: only they can send them. */
  otherQueued: number;
  onStart: () => void;
  onRetry: () => void;
}) {
  const t = useTranslations('devices.kiosk');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  return (
    <main className="flex min-h-svh flex-1 items-center justify-center p-6">
      <div
        data-slot="card"
        className="bg-card rounded-card shadow-card flex w-full max-w-xl flex-col items-center gap-5 border p-8 text-center"
        data-testid="kiosk-start"
      >
        <span className="bg-primary-soft text-primary-ink flex size-16 items-center justify-center rounded-2xl">
          <ScanLineIcon aria-hidden className="size-8" />
        </span>
        {pending ? (
          <Skeleton className="h-8 w-64" />
        ) : loaded ? (
          <>
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold">{loaded.kiosk.name}</h1>
              <p className="text-muted-foreground">
                {[loaded.kiosk.gate, t(`direction.${loaded.kiosk.direction}`)]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <p className="text-muted-foreground max-w-md">{t('start.text')}</p>
            {queued > 0 && (
              <Pill tone="info">
                <CloudUploadIcon aria-hidden className="size-3.5" />
                {t('start.queued', { count: formatCount(queued, locale) })}
              </Pill>
            )}
            {otherQueued > 0 && (
              <Pill tone="warning" className="whitespace-normal">
                <CloudUploadIcon aria-hidden className="size-3.5" />
                {t('start.otherQueued', { count: formatCount(otherQueued, locale) })}
              </Pill>
            )}
            <Button
              size="lg"
              className="h-14 px-10 text-lg"
              onClick={onStart}
              data-testid="kiosk-start-button"
            >
              {t('start.start')}
            </Button>
          </>
        ) : (
          <Alert variant="destructive" className="text-start">
            <CircleAlertIcon aria-hidden />
            <AlertDescription className="flex flex-col gap-3">
              {refused ?? `${t('start.loadFailed')} ${describe(error)}`}
              {refused === null && (
                <Button variant="outline" className="w-fit" onClick={onRetry}>
                  {t('start.retry')}
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {back}
      </div>
    </main>
  );
}

/** The clock in the corner, a tick a second. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** The screen stays on while the kiosk runs; taken again when the tab is shown. */
function useWakeLock() {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const take = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (gone) void l.release().catch(() => undefined);
          else lock = l;
        })
        .catch(() => undefined);
    };
    take();
    document.addEventListener('visibilitychange', take);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', take);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}

/** The kiosk at work: the reader, the panel, the last taps, and the corner to leave by. */
export function KioskRunning({
  kiosk,
  config,
  photo,
  onLeave,
  login = false,
}: {
  kiosk: KioskController;
  config: KioskConfig;
  photo: KioskPhotoLoader;
  /** After the leave dialog (full screen already left). */
  onLeave: () => void;
  /** A kiosk login (9c): when it stops for its login, it says to pair the tablet again. */
  login?: boolean;
}) {
  const t = useTranslations('devices.kiosk');
  const locale = useLocale() as Locale;
  const state = useSyncExternalStore(kiosk.subscribe, kiosk.getSnapshot, kiosk.getSnapshot);
  const [reader] = useState(() => new CardReader());
  const [leaving, setLeaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const now = useNow();
  useWakeLock();

  // The reader is a keyboard: every key on the page goes through the reader check. Its keys
  // never type into or press anything else (a tap during the leave dialog cannot confirm it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const readerEnter = e.key === 'Enter' && reader.pending(e.timeStamp);
      const read = reader.key(e.key, e.timeStamp);
      if ([...e.key].length === 1 || readerEnter) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (read !== null) kiosk.read(read);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [kiosk, reader]);

  // Focus stays on the hidden input (no on-screen keyboard: inputMode none), except in the dialog.
  useEffect(() => {
    if (leaving) return;
    const focus = () => {
      const input = inputRef.current;
      if (input && document.activeElement !== input) input.focus({ preventScroll: true });
    };
    focus();
    const id = setInterval(focus, 1_000);
    return () => clearInterval(id);
  }, [leaving]);

  const leave = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    onLeave();
  };

  return (
    <div
      className="bg-background flex h-svh flex-col gap-3 overflow-hidden p-3 sm:gap-4 sm:p-4 lg:p-6"
      data-testid="kiosk"
    >
      <input
        ref={inputRef}
        readOnly
        inputMode="none"
        aria-label={t('prompt')}
        className="sr-only"
        data-testid="kiosk-input"
      />
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <LeaveCorner onHeld={() => setLeaving(true)} />
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="truncate text-lg font-semibold">{config.kiosk.name}</p>
          <p className="text-muted-foreground truncate text-sm">
            {[config.kiosk.gate, t(`direction.${config.kiosk.direction}`)]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <StatusPills state={state} now={now} />
        <time
          className="text-2xl font-semibold tabular-nums lg:text-3xl"
          dateTime={new Date(now).toISOString()}
        >
          {formatTime(new Date(now), locale)}
        </time>
        <LanguageToggle disabled={!state.online} title={t('language')} />
      </header>
      {state.stopped && (
        <Alert variant="destructive" data-testid="kiosk-stopped">
          <CircleAlertIcon aria-hidden />
          <AlertDescription>
            {login && state.stopped === 'HALTED'
              ? t('login.stopped')
              : t(`stopped.${state.stopped}`)}
          </AlertDescription>
        </Alert>
      )}
      {state.dropped > 0 && (
        <Alert data-testid="kiosk-dropped">
          <CircleAlertIcon aria-hidden />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {t('status.dropped', { count: formatCount(state.dropped, locale) })}
            <Button size="sm" variant="outline" onClick={() => kiosk.clearDropped()}>
              {t('status.droppedClear')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div
        className={cn(
          'grid min-h-0 flex-1 gap-3 sm:gap-4',
          // Landscape (1366×768, 1280×800): the last taps beside the panel; portrait (800×1280):
          // below it.
          'grid-rows-[minmax(0,1fr)_auto] landscape:grid-cols-[minmax(0,1fr)_minmax(15rem,22rem)] landscape:grid-rows-1',
        )}
      >
        <div className="min-h-0" aria-live="polite">
          <KioskPanel shown={state.panel} photo={photo} labels={config.labels} />
        </div>
        <KioskRecent recent={state.recent} />
      </div>
      <Dialog open={leaving} onOpenChange={setLeaving}>
        <DialogContent data-testid="kiosk-leave-dialog">
          <DialogHeader>
            <DialogTitle>{t('leave.title')}</DialogTitle>
            <DialogDescription>{t('leave.text')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLeaving(false)}>
              {t('leave.cancel')}
            </Button>
            <Button onClick={leave} data-testid="kiosk-leave-confirm">
              <LogOutIcon aria-hidden />
              {t('leave.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Online or not, what waits to be sent, and a pause after too many unknown cards. */
function StatusPills({ state, now }: { state: KioskState; now: number }) {
  const t = useTranslations('devices.kiosk.status');
  const locale = useLocale() as Locale;
  const paused =
    state.pausedUntil !== null && state.pausedUntil > now
      ? Math.ceil((state.pausedUntil - now) / 1000)
      : 0;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="kiosk-status">
      {state.online ? (
        <Pill tone="success">
          <WifiIcon aria-hidden className="size-3.5" />
          {t('online')}
        </Pill>
      ) : (
        <Pill tone="warning">
          <CloudOffIcon aria-hidden className="size-3.5" />
          {t('offline')}
        </Pill>
      )}
      {state.queued > 0 && (
        <Pill tone="info">
          <CloudUploadIcon aria-hidden className="size-3.5" />
          <span data-testid="kiosk-queued">
            {t('queued', { count: formatCount(state.queued, locale) })}
          </span>
        </Pill>
      )}
      {paused > 0 && (
        <Pill tone="warning">
          <HourglassIcon aria-hidden className="size-3.5" />
          {t('paused', { seconds: formatCount(paused, locale) })}
        </Pill>
      )}
    </div>
  );
}

/**
 * The way out: hold this corner for three seconds, then confirm. A quick touch does nothing, so
 * a student cannot leave the kiosk by accident.
 */
function LeaveCorner({ onHeld }: { onHeld: () => void }) {
  const t = useTranslations('devices.kiosk.leave');
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      aria-label={t('corner')}
      title={t('hint')}
      className={cn(
        'relative flex size-12 shrink-0 touch-none items-center justify-center rounded-full border select-none',
        'text-muted-foreground focus-visible:ring-ring outline-none focus-visible:ring-2',
      )}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setHolding(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setHolding(false);
          onHeld();
        }, HOLD_MS);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onContextMenu={(e) => e.preventDefault()}
      data-testid="kiosk-leave-corner"
    >
      <svg aria-hidden viewBox="0 0 48 48" className="absolute inset-0 size-full -rotate-90">
        <circle
          cx="24"
          cy="24"
          r="22"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeDasharray="138.2"
          strokeDashoffset={holding ? 0 : 138.2}
          className="text-primary"
          style={{
            transition: holding ? `stroke-dashoffset ${HOLD_MS}ms linear` : 'none',
          }}
        />
      </svg>
      <LogOutIcon aria-hidden className="size-5 rtl:rotate-180" />
    </button>
  );
}
