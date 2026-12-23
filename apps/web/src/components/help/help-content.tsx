'use client';

import { formatDate } from '@jantrik/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import type { Locale } from '@/i18n/config';
import { fetchHelpPage, type HelpBlock, type HelpInline } from '@/lib/help/page';
import { isScreenHref } from '@/lib/help/screen-link.mjs';

const PAGE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LINK =
  'text-link focus-visible:ring-ring rounded-sm underline underline-offset-4 outline-none focus-visible:ring-2';

/**
 * A help page in the help sheet (help-button.tsx), drawn from its JSON tree with React elements
 * only: no HTML from the page ever reaches the screen. A link to another help page opens it here
 * ("Back" returns); a link to a screen goes there and closes the sheet. The page is Bangla in
 * either language (UG-2): English says so. Until a person has checked the page in the app, the
 * draft label sits under the title.
 */
export function HelpContent({ slug, onLeave }: { slug: string; onLeave: () => void }) {
  const t = useTranslations('shell.help');
  const tCommon = useTranslations('common');
  const locale = useLocale() as Locale;
  // The pages opened from this one's links, in order: "Back" walks back along them.
  const [trail, setTrail] = useState([slug]);
  const current = trail.at(-1) ?? slug;
  const query = useQuery({
    queryKey: ['help', 'page', current],
    queryFn: () => fetchHelpPage(current),
    staleTime: Infinity,
  });
  const page = query.data;

  // After "Back" or a link, the new page's title takes focus (and the sheet scrolls to it).
  const title = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    title.current?.focus();
  }, [current]);
  const go = (next: string[]) => {
    moved.current = true;
    setTrail(next);
  };

  return (
    <>
      <SheetHeader className="items-start gap-2 pe-14">
        {trail.length > 1 && (
          <Button
            variant="ghost"
            size="sm"
            className="-ms-2"
            onClick={() => go(trail.slice(0, -1))}
            data-testid="help-back"
          >
            <ArrowLeftIcon aria-hidden className="rtl:rotate-180" />
            {t('back')}
          </Button>
        )}
        <SheetTitle
          ref={title}
          tabIndex={-1}
          className="text-lg outline-none"
          lang={page ? 'bn' : undefined}
        >
          {page?.title ?? t('title')}
        </SheetTitle>
        {page &&
          (page.verified ? (
            <SheetDescription data-testid="help-verified">
              {t('verified', { date: formatDate(page.verified, locale, 'long') })}
            </SheetDescription>
          ) : (
            <SheetDescription render={<div />}>
              <Badge variant="warning" className="min-h-7 px-2.5 text-sm" data-testid="help-draft">
                <TriangleAlertIcon aria-hidden />
                {t('draft')}
              </Badge>
            </SheetDescription>
          ))}
        {page && locale !== 'bn' && (
          <p className="text-muted-foreground text-sm" data-testid="help-bangla-note">
            {t('banglaOnly')}
          </p>
        )}
      </SheetHeader>
      <div className="px-4 pb-8">
        {page ? (
          <article
            lang="bn"
            className="flex flex-col gap-3 leading-relaxed"
            data-testid="help-page"
          >
            <Blocks blocks={page.blocks} open={(next) => go([...trail, next])} leave={onLeave} />
          </article>
        ) : query.isError ? (
          <div role="alert" className="flex flex-col items-start gap-3">
            <p>{t('failed')}</p>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              {tCommon('retry')}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-muted-foreground">
            {t('loading')}
          </p>
        )}
      </div>
    </>
  );
}

interface Links {
  open: (page: string) => void;
  leave: () => void;
}

/** A page's blocks. Its `##` and `###` sit under the sheet's title (an h2): h3 and h4. */
function Blocks({ blocks, ...links }: { blocks: HelpBlock[] } & Links) {
  return blocks.map((block, i) => {
    switch (block?.t) {
      case 'h2':
        return (
          <h3 key={i} className="mt-3 text-base font-semibold first:mt-0">
            <Inline nodes={block.c} {...links} />
          </h3>
        );
      case 'h3':
        return (
          <h4 key={i} className="mt-1 font-semibold">
            <Inline nodes={block.c} {...links} />
          </h4>
        );
      case 'p':
        return (
          <p key={i}>
            <Inline nodes={block.c} {...links} />
          </p>
        );
      case 'ul':
      case 'ol': {
        const items = (Array.isArray(block.items) ? block.items : []).map((item, j) => (
          <li key={j} className="ps-1">
            {/* A link on its own (the "আরও দেখুন" list) is a full 44 px target on a phone. */}
            <Inline nodes={item} {...links} alone={Array.isArray(item) && item.length === 1} />
          </li>
        ));
        // Bangla numbers for the steps, as the app shows counts.
        return block.t === 'ol' ? (
          <ol key={i} start={block.start} className="list-[bengali] space-y-1.5 ps-6">
            {items}
          </ol>
        ) : (
          <ul key={i} className="list-disc space-y-1.5 ps-6">
            {items}
          </ul>
        );
      }
      default:
        return null;
    }
  });
}

/** Text as text (React escapes it), bold, and the two kinds of link; anything else is dropped. */
function Inline({
  nodes,
  open,
  leave,
  alone = false,
}: { nodes: HelpInline[]; alone?: boolean } & Links): ReactNode {
  if (!Array.isArray(nodes)) return null;
  const link = alone ? `${LINK} inline-flex min-h-(--control-h) items-center text-start` : LINK;
  return nodes.map((node, i) => {
    if (typeof node === 'string') return node;
    const inner = <Inline nodes={node?.c} open={open} leave={leave} />;
    switch (node?.t) {
      case 'b':
        return (
          <strong key={i} className="font-semibold">
            {inner}
          </strong>
        );
      case 'page':
        return PAGE.test(node.page) ? (
          <button key={i} type="button" className={link} onClick={() => open(node.page)}>
            {inner}
          </button>
        ) : (
          <span key={i}>{inner}</span>
        );
      case 'route':
        // The converter's own rule again: a screen of this app, never another host.
        return isScreenHref(node.href) ? (
          <Link key={i} href={node.href} className={link} onClick={leave}>
            {inner}
          </Link>
        ) : (
          <span key={i}>{inner}</span>
        );
      default:
        return null;
    }
  });
}
