'use client';

import { useQuery } from '@tanstack/react-query';
import { CircleHelpIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, type RefObject } from 'react';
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
 * This screen's help page, or null. The route index is fetched once (a small static file); if
 * it fails, no screen has a page. Never retried: a build without pages answers 404 every time.
 */
export function useHelpPage(): string | null {
  const pathname = usePathname();
  const routes = useQuery({
    queryKey: ['help', 'routes'],
    queryFn: fetchHelpRoutes,
    staleTime: Infinity,
    retry: false,
  }).data;
  return routes ? helpPageFor(pathname, routes) : null;
}

/**
 * The top bar's "?" and its sheet (docs/help/README.md → In the app), for a screen that has a
 * help page. The sheet fills a phone. Under 390 px the "?" leaves the bar (the title keeps its
 * room) and the user menu's "সাহায্য" opens the same sheet: hence `open` from the shell, and
 * `menu`, where focus goes back to when the sheet closes then.
 */
export function HelpButton({
  slug,
  open,
  onOpenChange,
  menu,
}: {
  slug: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  menu: RefObject<HTMLElement | null>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const t = useTranslations('shell.help');
  const tCommon = useTranslations('common');
  const part = useOnDemand(content);
  const { load } = part;
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const Content = part.value;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger
        render={
          <Button
            ref={trigger}
            variant="ghost"
            size="icon"
            className="rounded-full max-[389px]:hidden"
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
        // Back to "?", or to the user menu when "?" is not in the bar.
        finalFocus={() => (trigger.current?.offsetParent ? true : (menu.current ?? true))}
        data-testid="help-sheet"
      >
        {Content ? (
          <Content key={slug} slug={slug} onLeave={() => onOpenChange(false)} />
        ) : (
          <div className="flex flex-col items-start gap-3 p-4 pe-14">
            <SheetTitle className="text-lg">{t('title')}</SheetTitle>
            {part.state === 'failed' ? (
              <div role="alert" className="flex flex-col items-start gap-3">
                <p>{t('failed')}</p>
                <Button variant="outline" size="sm" onClick={load}>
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
