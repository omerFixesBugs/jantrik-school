'use client';

import { useEffect, useState } from 'react';

// The browser's own QR reader (the Barcode Detection API: Chrome on Android, macOS and ChromeOS;
// not Windows, Linux or iOS), so the counter needs no scanning library. TypeScript's DOM types do
// not have it yet. Kept apart from the camera dialog, which loads only when it is opened.
export interface DetectedBarcode {
  rawValue: string;
}
export interface BarcodeReader {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
export interface BarcodeReaderClass {
  new (options: { formats: string[] }): BarcodeReader;
  getSupportedFormats?: () => Promise<string[]>;
}

export const readerClass = (): BarcodeReaderClass | null =>
  typeof window !== 'undefined' && 'BarcodeDetector' in window
    ? (window as unknown as { BarcodeDetector: BarcodeReaderClass }).BarcodeDetector
    : null;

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
