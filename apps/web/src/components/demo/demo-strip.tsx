import { FlaskConicalIcon } from 'lucide-react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

/**
 * On every page of the demo server (docs/deploy-demo.md): it is a demo, it resets at night and
 * nothing real leaves it. Rendered on the server, so its texts never reach the browser's bundle.
 */
export async function DemoStrip() {
  const t = await getTranslations('demo');
  return (
    <div
      role="note"
      data-testid="demo-strip"
      className="border-warning/40 bg-warning-soft flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b px-4 py-1.5 text-center text-sm"
    >
      <span className="flex items-center gap-2">
        <FlaskConicalIcon aria-hidden className="text-warning size-4 shrink-0" />
        {t('strip')}
      </span>
      <span className="flex gap-3">
        <Link href="/demo" className="text-link font-medium underline-offset-4 hover:underline">
          {t('stripTry')}
        </Link>
        <Link
          href="/demo/inbox"
          className="text-link font-medium underline-offset-4 hover:underline"
        >
          {t('stripInbox')}
        </Link>
      </span>
    </div>
  );
}
