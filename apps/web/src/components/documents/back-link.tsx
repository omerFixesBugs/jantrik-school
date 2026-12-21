'use client';

import { ChevronLeftIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';

/**
 * "← Back" to where the person came from (the documents pages). Its own module, so a page that
 * needs only this (the requests list) does not load the leaving forms with it.
 */
export function BackLink({ label }: { label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.back()}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 self-start text-sm"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {label}
    </button>
  );
}
