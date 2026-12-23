'use client';

import { useQuery } from '@tanstack/react-query';
import { CircleHelpIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { fetchHelpRoutes, helpPageFor } from '@/lib/help/route-match';
import { onDemand, useOnDemand } from '@/lib/on-demand';

/**
 * The sheet's inside (fetching and drawing the page) loads with plain import() on the first
 * open, or when a pointer or focus reaches the button (lib/on-demand.ts): no screen's first load
 * carries it, and if it cannot load the sheet says so with "Try again".
 */
const content = onDemand(() => import('./help-content').then((m) => m.HelpContent));

/**
 * The top bar's "?" (docs/help/README.md → In the app): shown only on a screen that has a help
 * page, it opens that page in a sheet (full height and width on a phone).
 */
export function HelpButton() {
  const t = useTranslations('shell.help');
  const tCommon = useTranslations('common');
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const part = useOnDemand(content);
  // Fetched once (a small static file); if it fails, no screen shows the button.
  const routes = useQuery({
    queryKey: ['help', 'routes'],
    queryFn: fetchHelpRoutes,
    staleTime: Infinity,
  }).data;
  const slug = routes ? helpPageFor(pathname, routes) : null;
  if (!slug) return null;

  const Content = part.value;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) part.load();
      }}
    >
      <SheetTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full"
            aria-label={t('button')}
            title={t('button')}
            onPointerEnter={content.preload}
            onFocus={content.preload}
            data-testid="help-button"
          />
        }
      >
        <CircleHelpIcon aria-hidden className="size-5" />
      </SheetTrigger>
      <SheetContent
        side="right"
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        data-testid="help-sheet"
      >
        {Content ? (
          <Content key={slug} slug={slug} onLeave={() => setOpen(false)} />
        ) : (
          <div className="flex flex-col items-start gap-3 p-4 pe-14">
            <SheetTitle className="text-lg">{t('title')}</SheetTitle>
            {part.state === 'failed' ? (
              <div role="alert" className="flex flex-col items-start gap-3">
                <p>{t('failed')}</p>
                <Button variant="outline" size="sm" onClick={part.load}>
                  {tCommon('retry')}
                </Button>
              </div>
            ) : (
              <p role="status" className="text-muted-foreground">
                {t('loading')}
              </p>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
