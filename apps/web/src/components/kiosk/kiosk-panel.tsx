'use client';

import { formatCount, formatIdentifier, formatTime, type KioskConfig } from '@jantrik/shared';
import {
  BanIcon,
  CircleHelpIcon,
  CircleXIcon,
  CloudUploadIcon,
  HourglassIcon,
  LoaderCircleIcon,
  LogInIcon,
  LogOutIcon,
  RepeatIcon,
  ScanLineIcon,
  type LucideIcon,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { initials } from '@/components/person-avatar';
import type { Locale } from '@/i18n/config';
import type { KioskShown } from '@/lib/kiosk/controller';
import type { KioskPanelKind, KioskPanelTone, KioskPanelView } from '@/lib/kiosk/panel';
import { cn } from '@/lib/utils';

/*
 * The kiosk's large panel and its list of the last taps (phase 2 item 9, P2-9.6): colour, icon
 * and words together, never colour alone. What a tap shows comes from lib/kiosk/panel.ts.
 */

const ICON: Record<KioskPanelKind, LucideIcon> = {
  IN: LogInIcon,
  OUT: LogOutIcon,
  REPEAT: RepeatIcon,
  UNKNOWN_CARD: CircleHelpIcon,
  NOT_ACTIVE: BanIcon,
  REFUSED: CircleXIcon,
  SENDING: LoaderCircleIcon,
  QUEUED: CloudUploadIcon,
  SLOW_DOWN: HourglassIcon,
  FULL: CircleXIcon,
};

/** The panel's fill and ink: the pills' tested pairs (docs/design.md → Components). */
const SOFT: Record<KioskPanelTone, string> = {
  success: 'bg-success-soft text-success border-success/30',
  info: 'bg-info-soft text-info border-info/30',
  neutral: 'bg-muted text-foreground border-border',
  warning: 'bg-warning-soft text-warning border-warning/30',
  destructive: 'bg-destructive-soft text-destructive border-destructive/30',
};

type Labels = KioskConfig['labels'];

const personName = (p: { name: string; nameBn: string | null }, locale: Locale) =>
  locale === 'bn' ? (p.nameBn ?? p.name) : p.name;

/** The words of a panel: what happened, with the time or the card's last digits. */
export function usePanelWords() {
  const t = useTranslations('devices.kiosk.outcome');
  const locale = useLocale() as Locale;
  return (v: KioskPanelView): string => {
    const time = v.at ? formatTime(v.at, locale) : '';
    const last4 = formatIdentifier(v.last4 ?? '');
    switch (v.kind) {
      case 'IN':
        return t('inAt', { time });
      case 'OUT':
        return t('outAt', { time });
      case 'REPEAT':
        return t('REPEAT', { time });
      case 'UNKNOWN_CARD':
      case 'QUEUED':
      case 'FULL':
        return t(v.kind, { last4 });
      case 'SLOW_DOWN':
        return t('SLOW_DOWN', { seconds: formatCount(v.retryAfter ?? 60, locale) });
      case 'REFUSED':
        return v.reason ? t(`reason.${v.reason}`, { last4 }) : t('REFUSED');
      case 'NOT_ACTIVE':
      case 'SENDING':
        return t(v.kind);
    }
  };
}

/** Fetches a photo by its ticket: the person's kiosk route or a kiosk login's (9c). */
export type KioskPhotoLoader = (ticket: string) => Promise<Blob>;

/** The tapped student's photo by its ticket (120 seconds), else their initials. */
function Face({
  photo,
  name,
  ticket,
}: {
  photo: KioskPhotoLoader;
  name: string;
  ticket: string | null;
}) {
  const t = useTranslations('devices.kiosk.person');
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!ticket) return;
    let gone = false;
    let made: string | null = null;
    photo(ticket)
      .then((blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      setUrl(null);
      if (made) URL.revokeObjectURL(made);
    };
  }, [photo, ticket]);
  const box =
    'size-36 shrink-0 overflow-hidden rounded-3xl border-4 border-current/20 bg-card sm:size-44 lg:size-52';
  return url ? (
    // An object URL of a photo already fetched: next/image has nothing to optimise here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt={t('photo', { name })}
      className={cn(box, 'object-cover')}
      data-testid="kiosk-photo"
    />
  ) : (
    <span
      className={cn(box, 'text-foreground flex items-center justify-center text-6xl font-semibold')}
      aria-hidden
      data-testid="kiosk-initials"
    >
      {initials(name)}
    </span>
  );
}

/** Class, section and roll in the institute's words (its labels, else ours). */
function StudentFacts({
  labels,
  classLevel,
  section,
  roll,
}: {
  labels: Labels;
  classLevel: { nameBn: string; nameEn: string } | null;
  section: string | null;
  roll: number | null;
}) {
  const t = useTranslations('devices.kiosk.person');
  const locale = useLocale() as Locale;
  const word = (key: keyof Labels, fallback: string) => labels[key]?.[locale] ?? fallback;
  const facts = [
    classLevel && {
      key: 'class',
      label: word('class_level', t('classLevel')),
      value: locale === 'bn' ? classLevel.nameBn : classLevel.nameEn,
    },
    section && { key: 'section', label: word('section', t('section')), value: section },
    roll !== null && {
      key: 'roll',
      label: word('roll', t('roll')),
      value: formatIdentifier(roll),
    },
  ].filter((f): f is { key: string; label: string; value: string } => Boolean(f));
  if (facts.length === 0) return null;
  return (
    <dl className="flex flex-wrap gap-x-8 gap-y-2" data-testid="kiosk-facts">
      {facts.map((f) => (
        <div key={f.key} className="flex flex-col">
          <dt className="text-sm opacity-80">{f.label}</dt>
          <dd className="text-foreground text-2xl font-semibold lg:text-3xl">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The large panel: the latest tap, or "tap your card" while waiting. */
export function KioskPanel({
  shown,
  photo,
  labels,
}: {
  shown: KioskShown | null;
  /** Stable (one per kiosk): a new one fetches the photo shown again. */
  photo: KioskPhotoLoader;
  labels: Labels;
}) {
  const t = useTranslations('devices.kiosk');
  const tRoles = useTranslations('roles');
  const locale = useLocale() as Locale;
  const words = usePanelWords();
  if (!shown) {
    return (
      <div
        className="bg-card rounded-card shadow-card flex h-full flex-col items-center justify-center gap-6 border p-8 text-center"
        data-testid="kiosk-panel"
        data-kind="WAITING"
      >
        <span className="bg-primary-soft text-primary-ink flex size-28 items-center justify-center rounded-3xl lg:size-36">
          <ScanLineIcon aria-hidden className="size-14 lg:size-20" />
        </span>
        <p className="text-4xl font-semibold lg:text-6xl">{t('prompt')}</p>
        <p className="text-muted-foreground text-xl lg:text-2xl">{t('promptHint')}</p>
      </div>
    );
  }
  const v = shown.view;
  const Icon = ICON[v.kind];
  const p = v.person;
  const name = p ? personName(p, locale) : null;
  return (
    <div
      key={shown.id}
      className={cn(
        'rounded-card flex h-full flex-col justify-center gap-6 border-2 p-6 sm:p-10',
        'motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-200',
        SOFT[v.tone],
      )}
      data-testid="kiosk-panel"
      data-kind={v.kind}
    >
      <div className="flex items-center gap-4">
        <Icon
          aria-hidden
          className={cn(
            'size-12 shrink-0 lg:size-16',
            v.kind === 'SENDING' && 'motion-safe:animate-spin',
          )}
        />
        <p className="text-3xl leading-tight font-bold lg:text-5xl" data-testid="kiosk-outcome">
          {words(v)}
        </p>
      </div>
      {p && name && (
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center">
          <Face photo={photo} name={name} ticket={p.kind === 'STUDENT' ? p.photo : null} />
          <div className="flex min-w-0 flex-col gap-3">
            <p
              className="text-foreground text-4xl leading-tight font-bold break-words lg:text-6xl"
              data-testid="kiosk-name"
            >
              {name}
            </p>
            {p.kind === 'STUDENT' ? (
              <StudentFacts
                labels={labels}
                classLevel={p.classLevel}
                section={p.section}
                roll={p.roll}
              />
            ) : (
              p.roles.length > 0 && (
                <p className="text-foreground text-2xl font-semibold lg:text-3xl">
                  {p.roles.map((r) => tRoles(r)).join(', ')}
                </p>
              )
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** The last taps, newest first, each for ten seconds. */
export function KioskRecent({ recent }: { recent: KioskShown[] }) {
  const t = useTranslations('devices.kiosk');
  const locale = useLocale() as Locale;
  const words = usePanelWords();
  return (
    <section
      aria-labelledby="kiosk-recent"
      className="bg-card rounded-card shadow-card flex min-h-0 flex-col gap-3 border p-4"
    >
      <h2 id="kiosk-recent" className="text-muted-foreground text-sm font-medium">
        {t('recent')}
      </h2>
      <ol className="flex flex-col gap-2" data-testid="kiosk-recent">
        {recent.map((r) => {
          const Icon = ICON[r.view.kind];
          const p = r.view.person;
          return (
            <li
              key={r.id}
              className={cn(
                'flex items-center gap-3 rounded-xl border px-3 py-2',
                SOFT[r.view.tone],
              )}
            >
              <Icon aria-hidden className="size-5 shrink-0" />
              <span className="flex min-w-0 flex-col">
                {p && (
                  <span className="text-foreground truncate font-semibold">
                    {personName(p, locale)}
                  </span>
                )}
                <span className="truncate text-sm">{words(r.view)}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
