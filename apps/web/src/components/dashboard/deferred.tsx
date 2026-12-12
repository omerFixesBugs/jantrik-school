'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * Renders its children once they come near the viewport (charts below the fold), a sized
 * skeleton until then, so the first screen's work is only the first screen. `onVisible` starts
 * the data the children need.
 */
export function Deferred({
  height,
  children,
  onVisible,
}: {
  height: number;
  children: ReactNode;
  onVisible?: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Without IntersectionObserver (old browsers) everything renders at once.
  const [near, setNear] = useState(
    () => typeof window !== 'undefined' && !('IntersectionObserver' in window),
  );
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          observer.disconnect();
          setNear(true);
        }
      },
      { rootMargin: '400px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (near) onVisible?.();
  }, [near, onVisible]);
  return near ? (
    <>{children}</>
  ) : (
    <div ref={ref}>
      <Skeleton className="rounded-card w-full" style={{ height }} />
    </div>
  );
}
