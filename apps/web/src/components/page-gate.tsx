'use client';

import type { MeContext, ModuleKey } from '@jantrik/shared';
import { ArrowLeftIcon, HammerIcon, LockIcon, type LucideIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { useMeContext } from '@/lib/hooks';
import {
  canSee,
  lockedModule,
  managerGate,
  navItem,
  withNeeds,
  type NavKey,
} from '@/lib/navigation';

// A module the institute does not have (phase 2 item 1): its own code, loaded only then.
const LockedModule = dynamic(
  () => import('@/components/plan/locked-module').then((m) => m.LockedModule),
  { loading: () => null },
);

/** Centered message with an icon tile and a way back. The page title is in the top bar. */
function Notice({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  const t = useTranslations('comingSoon');
  return (
    <div className="bg-card flex flex-col items-center gap-3 rounded-xl border px-6 py-14 text-center shadow-xs">
      <span className="bg-primary-soft text-primary-ink flex size-14 items-center justify-center rounded-2xl">
        <Icon aria-hidden className="size-7" />
      </span>
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="text-muted-foreground max-w-md">{text}</p>
      <ButtonLink variant="outline" className="mt-2" href="/dashboard">
        <ArrowLeftIcon aria-hidden />
        {t('back')}
      </ButtonLink>
    </div>
  );
}

/**
 * Hides a page the institute hasn't enabled or the user may not use. The API enforces it too. A
 * page whose module is all that is missing says so, with what the module does (LockedModule).
 * `needs`: modules the page needs besides its item's (withNeeds).
 */
export function PageGate({
  page,
  needs,
  children,
}: {
  page: NavKey;
  needs?: ModuleKey[];
  children: ReactNode;
}) {
  const item = withNeeds(navItem(page), needs);
  return (
    <ContextGate allow={(ctx) => canSee(item, ctx)} locked={(ctx) => lockedModule(item, ctx)}>
      {children}
    </ContextGate>
  );
}

/**
 * PageGate for an OWNER/ADMIN page under an item that more roles open (managerGate): the item's
 * module and a manager; a manager without the module sees the locked-module page.
 */
export function ManagerPageGate({ page, children }: { page: NavKey; children: ReactNode }) {
  return <ContextGate {...managerGate(page)}>{children}</ContextGate>;
}

/**
 * PageGate for a page outside the sidebar (e.g. the password page): `allow` decides; `locked`
 * names the module that is all the person lacks, if that is why.
 */
export function ContextGate({
  allow,
  locked,
  children,
}: {
  allow: (ctx: MeContext) => boolean;
  locked?: (ctx: MeContext) => ModuleKey | null;
  children: ReactNode;
}) {
  const t = useTranslations('notAvailable');
  const { data } = useMeContext();
  if (!data) return null;
  if (!allow(data)) {
    const missing = locked?.(data);
    if (missing) return <LockedModule module={missing} context={data} />;
    return <Notice icon={LockIcon} title={t('title')} text={t('text')} />;
  }
  return <>{children}</>;
}

/** Placeholder for modules that are not built yet. */
export function ComingSoon({ title }: { title: string }) {
  const t = useTranslations('comingSoon');
  const tCommon = useTranslations('common');
  return <Notice icon={HammerIcon} title={`${title}: ${tCommon('comingSoon')}`} text={t('text')} />;
}
