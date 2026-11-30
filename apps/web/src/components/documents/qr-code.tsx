'use client';

import QRCode from 'qrcode';
import { useMemo } from 'react';

/** Modules of quiet zone around the symbol (the box itself keeps the paper around it white). */
export const QR_QUIET = 2;

/**
 * The verification QR's module matrix (sprint 1 P9a, decision P9-D): byte mode, error correction
 * M, as `QRCode.create` makes it. Its address is WEB_PUBLIC_URL/v/<code>: for a base of up to 40
 * characters at most version 5 (37 × 37), which phone cameras read at 16 mm.
 */
export function qrMatrix(value: string): {
  size: number;
  version: number;
  dark: (x: number, y: number) => boolean;
} {
  const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const { size, data } = qr.modules;
  return { size, version: qr.version, dark: (x, y) => data[y * size + x] === 1 };
}

/** The SVG path of the dark modules, one unit square each, offset by the quiet zone. */
export function qrPath(value: string): { path: string; viewBox: number } {
  const m = qrMatrix(value);
  let path = '';
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (m.dark(x, y)) path += `M${x + QR_QUIET} ${y + QR_QUIET}h1v1h-1z`;
    }
  }
  return { path, viewBox: m.size + 2 * QR_QUIET };
}

/**
 * The QR drawn as an SVG of its matrix (no image, no address from data reaches the page as markup:
 * the path is built here from the modules). It fills its box.
 */
export function QrCodeSvg({ value }: { value: string }) {
  const { path, viewBox } = useMemo(() => qrPath(value), [value]);
  return (
    <svg
      data-doc-qr-svg=""
      data-value={value}
      viewBox={`0 0 ${viewBox} ${viewBox}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR"
      style={{ display: 'block', width: '100%', height: '100%', background: '#ffffff' }}
    >
      <path d={path} fill="#000000" />
    </svg>
  );
}
