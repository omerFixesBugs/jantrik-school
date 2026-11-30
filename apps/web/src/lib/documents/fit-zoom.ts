'use client';

import { useEffect, useState, type RefCallback } from 'react';

// A page's screen scale (sprint 1 P8). Its own module, with no texts, so the exam print pages
// (sprint 1 P9b: admit cards, report cards) use it without the documents' messages.

/** CSS pixels per millimetre (96 dpi). */
export const PX_PER_MM = 96 / 25.4;

/**
 * A screen scale (CSS zoom, at most 1) so a page `widthMm` wide fits its container: an A4 sheet
 * on a 390 px phone. Print ignores it (globals.css sets zoom 1 on paper).
 */
export function useFitZoom(widthMm: number): [RefCallback<HTMLElement>, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    if (!el) return;
    const fit = () => {
      const available = el.clientWidth;
      if (available > 0) setZoom(Math.min(1, available / (widthMm * PX_PER_MM)));
    };
    // The observer reports the first size as soon as it starts.
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, widthMm]);
  return [setEl, zoom];
}
