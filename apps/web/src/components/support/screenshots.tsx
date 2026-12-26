'use client';

import {
  SUPPORT_LIMITS,
  SUPPORT_SCREENSHOT_ACCEPT,
  formatCount,
  type FileRef,
} from '@jantrik/shared';
import { ImageIcon, ImagePlusIcon, XIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import { useAuthedImageState } from '@/lib/authed-image';
import { idPart } from '@/lib/documents/ids';
import {
  checkScreenshots,
  screenshotsLeft,
  type ScreenshotProblem,
} from '@/lib/support-screenshots';

// Support screenshots (7b, the owner's decision of 20 Dec 2026): up to SUPPORT_LIMITS.screenshots
// images a ticket, PNG, JPEG or WebP, 5 MB each, kept private (read with the token through the
// ticket's own route, never a public address).

const MB = SUPPORT_LIMITS.screenshotBytes / 1024 / 1024;

/**
 * Choose screenshots for a new ticket or a reply, up to what the ticket has left. They are sent as
 * chosen (the server re-encodes them and decides by their bytes); a choice past the limit, over
 * 5 MB or not an image is refused here with words, before anything is sent.
 */
export function ScreenshotPicker({
  files,
  onChange,
  attached,
  disabled,
}: {
  files: readonly File[];
  onChange: (files: File[]) => void;
  /** Screenshots the ticket has already (0 for a new one). */
  attached: number;
  disabled?: boolean;
}) {
  const t = useTranslations('support.screenshots');
  const locale = useLocale() as Locale;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [problem, setProblem] = useState<ScreenshotProblem | null>(null);
  const left = screenshotsLeft(attached);
  const limit = formatCount(SUPPORT_LIMITS.screenshots, locale);
  const mb = formatCount(MB, locale);

  const add = (chosen: File[]) => {
    const next = [...files, ...chosen];
    const found = checkScreenshots(next, attached);
    setProblem(found);
    if (!found) onChange(next);
  };

  return (
    <div className="flex flex-col gap-2" data-testid="support-screenshots">
      <p className="text-sm font-medium">{t('label')}</p>
      <p id={`${id}-hint`} className="text-muted-foreground text-sm">
        {left === 0
          ? t('full', { limit })
          : t('hint', { limit, mb, left: formatCount(left - files.length, locale) })}
      </p>
      {files.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid="support-screenshots-chosen">
          {files.map((f, i) => (
            <li key={`${i}-${f.name}`} className="flex min-h-11 items-center gap-2 text-sm">
              <ImageIcon aria-hidden className="text-muted-foreground size-4 shrink-0" />
              <span className="min-w-0 truncate" dir="auto">
                {f.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={t('remove', { name: f.name })}
                onClick={() => {
                  setProblem(null);
                  onChange(files.filter((_, j) => j !== i));
                }}
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {problem && (
        <p
          role="alert"
          className="text-destructive text-sm"
          data-testid="support-screenshots-problem"
        >
          {t(`problem.${problem}`, { limit, mb })}
        </p>
      )}
      <input
        ref={input}
        type="file"
        multiple
        accept={SUPPORT_SCREENSHOT_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="support-screenshots-input"
        onChange={(e) => {
          const chosen = [...(e.target.files ?? [])];
          e.target.value = ''; // the same file can be chosen again after a refusal
          if (chosen.length > 0) add(chosen);
        }}
      />
      {left - files.length > 0 && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={disabled}
          aria-describedby={`${id}-hint`}
          onClick={() => input.current?.click()}
          data-testid="support-screenshots-add"
        >
          <ImagePlusIcon aria-hidden />
          {t('add')}
        </Button>
      )}
    </div>
  );
}

const shotPath = (ticketId: string, fileId: string) =>
  `/support/tickets/${idPart(ticketId)}/screenshots/${idPart(fileId)}`;

/** A message's screenshots: thumbnails read with the token, each opening the whole image. */
export function ScreenshotThumbs({
  ticketId,
  shots,
}: {
  ticketId: string;
  shots: readonly FileRef[];
}) {
  const [open, setOpen] = useState<number | null>(null);
  if (shots.length === 0) return null;
  const shown = open === null ? undefined : shots[open];
  return (
    <>
      <ul className="flex flex-wrap gap-2" data-testid="support-message-screenshots">
        {shots.map((s, i) => (
          <li key={s.id}>
            <Thumb path={shotPath(ticketId, s.id)} shot={s} n={i + 1} onOpen={() => setOpen(i)} />
          </li>
        ))}
      </ul>
      {shown && open !== null && (
        <ShotDialog
          path={shotPath(ticketId, shown.id)}
          shot={shown}
          n={open + 1}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

function Thumb({
  path,
  shot,
  n,
  onOpen,
}: {
  path: string;
  shot: FileRef;
  n: number;
  onOpen: () => void;
}) {
  const t = useTranslations('support.screenshots');
  const locale = useLocale() as Locale;
  const { url } = useAuthedImageState(path, shot.id);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('open', { n: formatCount(n, locale) })}
      className="bg-muted focus-visible:ring-ring flex size-20 items-center justify-center overflow-hidden rounded-md border outline-none focus-visible:ring-3"
      data-testid="support-screenshot-thumb"
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- an authenticated blob URL
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        <ImageIcon aria-hidden className="text-muted-foreground size-5" />
      )}
    </button>
  );
}

function ShotDialog({
  path,
  shot,
  n,
  onClose,
}: {
  path: string;
  shot: FileRef;
  n: number;
  onClose: () => void;
}) {
  const t = useTranslations('support.screenshots');
  const locale = useLocale() as Locale;
  const { url, settled } = useAuthedImageState(path, shot.id);
  const title = t('title', { n: formatCount(n, locale) });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl" data-testid="support-screenshot-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- an authenticated blob URL
          <img
            src={url}
            alt={title}
            width={shot.width}
            height={shot.height}
            className="h-auto max-h-[75vh] w-full rounded-md object-contain"
          />
        ) : (
          <p className="text-muted-foreground text-sm">{settled ? t('failed') : t('loading')}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
