'use client';

import { verifyCodeFromScan } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

// The browser's own QR reader (the Barcode Detection API: Chrome on Android, not iOS Safari), so
// the counter needs no scanning library. TypeScript's DOM types do not have it yet.
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeReader {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
interface BarcodeReaderClass {
  new (options: { formats: string[] }): BarcodeReader;
  getSupportedFormats?: () => Promise<string[]>;
}

const readerClass = (): BarcodeReaderClass | null =>
  typeof window !== 'undefined' && 'BarcodeDetector' in window
    ? (window as unknown as { BarcodeDetector: BarcodeReaderClass }).BarcodeDetector
    : null;

/** How often a video frame is read while the camera is open. */
const READ_EVERY_MS = 200;

/**
 * Whether this browser can read an ID card's QR with the camera. False on the server and at
 * first, so the button appears only after hydration, and never where it could not work.
 */
export function useCanScanCards(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const Reader = readerClass();
    if (!Reader || !navigator.mediaDevices?.getUserMedia) return;
    let live = true;
    void (Reader.getSupportedFormats?.() ?? Promise.resolve(['qr_code']))
      .then((formats) => live && setCan(formats.includes('qr_code')))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return can;
}

/**
 * The camera, reading frames until one holds an ID card's QR (a verification URL); then it hands
 * the QR's text to `onScan` once and stops. The camera is released whenever the dialog closes.
 * A QR that is not a card's (a website, a payment) is ignored, and reading goes on.
 */
export function CardScannerDialog({
  onScan,
  onClose,
}: {
  onScan: (text: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('fees.counter.scan');
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<'denied' | 'failed' | null>(null);

  useEffect(() => {
    const Reader = readerClass();
    if (!Reader) return;
    const reader = new Reader({ formats: ['qr_code'] });
    let stream: MediaStream | null = null;
    let timer: number | undefined;
    let done = false;

    const read = async () => {
      if (done) return;
      const v = video.current;
      if (v && v.readyState >= 2) {
        try {
          const found = (await reader.detect(v)).find((b) => verifyCodeFromScan(b.rawValue));
          if (found && !done) {
            done = true;
            onScan(found.rawValue);
            return;
          }
        } catch {
          // A frame that cannot be read: the next one may be.
        }
      }
      if (!done) timer = window.setTimeout(() => void read(), READ_EVERY_MS);
    };

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then((s) => {
        if (done) {
          s.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = s;
        const v = video.current;
        if (v) {
          v.srcObject = s;
          v.play().catch(() => undefined);
        }
        void read();
      })
      .catch((error: unknown) => {
        if (!done) {
          setProblem(
            error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'failed',
          );
        }
      });

    return () => {
      done = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onScan]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="fees-card-scanner">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('hint')}</DialogDescription>
        </DialogHeader>
        {problem ? (
          <p role="alert" className="text-destructive text-sm">
            {t(problem)}
          </p>
        ) : (
          <video
            ref={video}
            muted
            playsInline
            aria-label={t('video')}
            className="aspect-square w-full rounded-lg bg-black object-cover"
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
