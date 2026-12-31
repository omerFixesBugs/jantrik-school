'use client';

import { toBanglaDigits, type MeContext } from '@jantrik/shared';
import {
  Building2Icon,
  CalendarDaysIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  HouseIcon,
  LockIcon,
  MenuIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SunIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from 'react';
import { toast } from 'sonner';
import { AppCommands, PaletteButton } from '@/components/app-commands';
import { Logo } from '@/components/brand';
import { HelpButton, useHelpPage } from '@/components/help/help-button';
import { LanguageToggle } from '@/components/language-toggle';
import { PersonAvatar } from '@/components/person-avatar';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import type { Activation } from '@/components/user-menu';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { DensityProvider } from '@/lib/density';
import { ThemeProvider, useTheme } from '@/lib/theme';
import { useLabel } from '@/lib/hooks';
import { displayUserName } from '@/lib/names';
import { useNavLabel } from '@/lib/nav-label';
import {
  canSee,
  NAV_GROUPS,
  NAV_ITEMS,
  navItemForPath,
  PASSWORD_PATH,
  primaryRole,
} from '@/lib/navigation';
import { onDemand, whenIdle } from '@/lib/on-demand';
import { NoticeUnreadBadge } from '@/components/notices/notice-unread-badge';
import { LeaveBadge } from '@/components/staff-leave/leave-badge';
import { cn } from '@/lib/utils';

const COLLAPSED_KEY = 'jantrik.sidebar.collapsed';

/**
 * The user menu's code (the menu, its positioning and keyboard handling, its items: about 30 KB
 * gzipped) is not in any page's first load (docs/design.md → Performance budget). It loads with
 * plain import() (lib/on-demand.ts) once the browser is idle after the first screen, or as soon
 * as a pointer or focus reaches the button; until then the same button stands in for it.
 */
const userMenuPart = onDemand(() => import('@/components/user-menu'));

/** The menu once its code is here, and what the stand-in hands over to its button. */
interface LoadedMenu {
  part: NonNullable<typeof userMenuPart.value>;
  /** The stand-in had the focus. */
  focus: boolean;
  replay?: Activation;
}

/** The stand-in's bookkeeping between events (none of it is drawn). */
interface StandIn {
  /** An activation waiting for the code, and what ends the wait (3 s, a press or focus elsewhere). */
  waiting?: Activation;
  watch?: AbortController;
  giveUp?: number;
  /**
   * The pointerdown of a press on it that has not clicked yet (kept after a drag off or a scroll,
   * until the next click), and the key behind a keyboard click.
   */
  down?: PointerEvent;
  key?: string;
  /** Activations in a row that the code failed to load for. */
  failures: number;
}

/** "শিক্ষাবর্ষ ২০২৬" / "Session 2026" — year names are dates, so Bangla digits in Bangla. */
function useYearText(context: MeContext): string | null {
  const t = useTranslations('shell');
  const locale = useLocale();
  const label = useLabel();
  const year = context.academicYear;
  if (!year) return null;
  return t('academicYear', {
    label: label('academic_year', 'Academic Year'),
    name: locale === 'bn' ? toBanglaDigits(year.name) : year.name,
  });
}

/** The sidebar's links: pills, the active one in the accent (docs/design.md → App shell). */
function NavLinks({
  context,
  collapsed,
  onNavigate,
}: {
  context: MeContext;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const t = useTranslations('navGroups');
  const tShell = useTranslations('shell');
  const pathname = usePathname();
  const navLabel = useNavLabel();
  const visible = NAV_ITEMS.filter((item) => canSee(item, context));
  // The visible item the page belongs to (the longest match: a follow-up page is not /admission's).
  const activeKey = navItemForPath(pathname, visible)?.key;
  return (
    <div className="flex flex-col gap-4">
      {NAV_GROUPS.map((group) => {
        const items = visible.filter((i) => i.group === group);
        if (items.length === 0) return null;
        const headingId = `nav-group-${group}`;
        return (
          <div
            key={group}
            role="group"
            aria-labelledby={headingId}
            className="flex flex-col gap-0.5"
          >
            <span
              id={headingId}
              className={cn(
                'text-sidebar-muted px-3 pb-1 text-xs font-medium',
                collapsed && 'sr-only',
              )}
            >
              {t(group)}
            </span>
            <ul className="flex flex-col gap-0.5">
              {items.map((item) => {
                const active = item.key === activeKey;
                const text = navLabel(item.key);
                return (
                  <li key={item.key}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      title={collapsed ? text : undefined}
                      className={cn(
                        'relative flex min-h-(--control-h) items-center gap-3 rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
                        'focus-visible:ring-sidebar-ring outline-none focus-visible:ring-2',
                        collapsed && 'justify-center px-0',
                        active
                          ? 'bg-sidebar-primary text-sidebar-primary-foreground'
                          : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                      )}
                    >
                      <item.icon aria-hidden className="size-4.5 shrink-0" />
                      <span className={cn('min-w-0 flex-1 truncate', collapsed && 'sr-only')}>
                        {text}
                      </span>
                      {item.key === 'notices' && (
                        <NoticeUnreadBadge active={active} collapsed={collapsed} />
                      )}
                      {item.key === 'leave' && <LeaveBadge active={active} collapsed={collapsed} />}
                      {item.soon && (
                        <span
                          className={cn(
                            'rounded-full border px-1.5 text-xs leading-5 font-normal',
                            // On the active pill, its own text colour (the muted one fails on it).
                            active
                              ? 'border-sidebar-primary-foreground/40 text-sidebar-primary-foreground'
                              : 'text-sidebar-muted border-sidebar-border',
                            collapsed && 'sr-only',
                          )}
                        >
                          {tShell('soon')}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/** Which institute you are working in: always visible, so nobody edits the wrong one. */
function InstituteCard({
  context,
  collapsed,
  testIds,
}: {
  context: MeContext;
  collapsed?: boolean;
  testIds?: boolean;
}) {
  const t = useTranslations('shell');
  const locale = useLocale() as Locale;
  const type =
    locale === 'bn' ? context.tenant.instituteType.nameBn : context.tenant.instituteType.nameEn;
  return (
    <div
      className={cn('flex items-center gap-3 px-1', collapsed && 'justify-center px-0')}
      title={collapsed ? context.tenant.name : undefined}
    >
      <span className="bg-sidebar-accent text-primary-ink flex size-9 shrink-0 items-center justify-center rounded-md">
        <Building2Icon aria-hidden className="size-4.5" />
      </span>
      <div className={cn('flex min-w-0 flex-col', collapsed && 'sr-only')}>
        <span className="sr-only">{t('institute')}: </span>
        <span
          className="text-sidebar-foreground truncate text-sm leading-snug font-semibold"
          data-testid={testIds ? 'institute-name' : undefined}
        >
          {context.tenant.name}
        </span>
        <span className="text-sidebar-muted truncate text-xs">{type}</span>
      </div>
    </div>
  );
}

function UserCard({ context, collapsed }: { context: MeContext; collapsed?: boolean }) {
  const t = useTranslations('roles');
  const locale = useLocale() as Locale;
  const { session } = useAuth();
  const name = displayUserName(session?.user, locale);
  const role = primaryRole(context.roles);
  return (
    <div className={cn('flex items-center gap-3 px-1', collapsed && 'justify-center px-0')}>
      <PersonAvatar name={name} />
      <div className={cn('flex min-w-0 flex-col leading-tight', collapsed && 'sr-only')}>
        <span className="text-sidebar-foreground truncate text-sm font-medium">{name}</span>
        {role && <span className="text-sidebar-muted truncate text-xs">{t(role)}</span>}
      </div>
    </div>
  );
}

function SidebarBody({
  context,
  collapsed,
  onNavigate,
  testIds,
}: {
  context: MeContext;
  collapsed?: boolean;
  onNavigate?: () => void;
  testIds?: boolean;
}) {
  const t = useTranslations('shell');
  return (
    <>
      <nav aria-label={t('navigation')} className="flex-1 overflow-y-auto px-2.5 py-3">
        <NavLinks context={context} collapsed={collapsed} onNavigate={onNavigate} />
      </nav>
      <div className="border-sidebar-border bg-sidebar flex flex-col gap-3 border-t p-3">
        <InstituteCard context={context} collapsed={collapsed} testIds={testIds} />
        <UserCard context={context} collapsed={collapsed} />
      </div>
    </>
  );
}

/** Light or dark in one tap (System is in the user menu): phones outdoors switch to light. */
function SchemeToggle() {
  const t = useTranslations('shell');
  const { mode, setScheme } = useTheme();
  const toDark = mode === 'light';
  const label = toDark ? t('schemeToDark') : t('schemeToLight');
  return (
    <Button
      variant="ghost"
      size="icon"
      // Phones: in the user menu (the top bar keeps room for the page title).
      className="hidden rounded-full sm:inline-flex"
      onClick={() => setScheme(toDark ? 'DARK' : 'LIGHT')}
      aria-label={label}
      title={label}
      data-testid="scheme-toggle"
    >
      {toDark ? (
        <MoonIcon aria-hidden className="size-4.5" />
      ) : (
        <SunIcon aria-hidden className="size-4.5" />
      )}
    </Button>
  );
}

/**
 * The user menu's button, and the menu once its code is here (`userMenuPart`). Before that the
 * same button stands in: a pointer or focus on it starts the load, and a tap, Enter, Space or an
 * arrow key opens the menu as soon as it arrives, the way that press would have opened it (the
 * menu's own button takes over the focus and gets the same press, user-menu.tsx → takeOver). The
 * wait shows on the button after a moment and is given up after 3 s, or on a press or focus
 * elsewhere. If the code cannot load, a press says so (from the second failure in a row with a
 * reload: a release may have removed the old code), and the next one tries again.
 */
function UserMenu({
  context,
  onHelp,
  trigger,
}: {
  context: MeContext;
  onHelp?: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const t = useTranslations('shell');
  const locale = useLocale() as Locale;
  const { session } = useAuth();
  const name = displayUserName(session?.user, locale);
  const [loaded, setLoaded] = useState<LoadedMenu | null>(() =>
    userMenuPart.value ? { part: userMenuPart.value, focus: false } : null,
  );
  // An activation waits: aria-busy, and a ring around the avatar after 300 ms (`wait-ring`).
  const [busy, setBusy] = useState(false);
  // The code is here, and the swap waits for a press or the focus to end (`data-ready`).
  const [ready, setReady] = useState(false);
  const standIn = useRef<StandIn>({ failures: 0 });

  /** Ends a wait: the code is here, or the person has moved on. */
  const stop = useCallback(() => {
    const s = standIn.current;
    s.waiting = undefined;
    s.watch?.abort();
    window.clearTimeout(s.giveUp);
    setBusy(false);
  }, []);
  const settle = useCallback(() => {
    const part = userMenuPart.value;
    const button = trigger.current;
    if (!part || !button) return;
    const { waiting: replay, down } = standIn.current;
    const focus = document.activeElement === button;
    // The swap remounts the button. With nothing to replay it waits while a press is on it (its
    // click would be lost) or while it has the focus (Tab passing by, Space held down): a click
    // or key on it, its blur, or the next pointer on it settles it. A replay goes at once: its
    // click, or its key, ended the press.
    if (!replay && (focus || down)) {
      setReady(true);
      return;
    }
    stop();
    setLoaded((was) => was ?? { part, focus, replay });
  }, [stop, trigger]);
  const load = useCallback(() => {
    // Once the code is here the stand-in goes for good, so every failure counted is one in a row.
    userMenuPart.load().then(settle, () => {
      const s = standIn.current;
      if (!s.waiting) return; // an idle, hover or focus load, or a wait given up: the next try loads
      stop();
      s.failures += 1;
      const reload = { label: t('menuReload'), onClick: () => window.location.reload() };
      toast.error(t('menuFailed'), s.failures > 1 ? { action: reload } : undefined);
    });
  }, [settle, stop, t]);
  useEffect(() => (loaded ? undefined : whenIdle(load)), [loaded, load]);
  useEffect(() => stop, [stop]);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (loaded && button) loaded.part.takeOver(button, loaded.focus, loaded.replay);
  }, [loaded, trigger]);

  /** Waits for the code to open the menu as `activation` would have. */
  const activate = (activation: Activation) => {
    const s = standIn.current;
    stop();
    s.waiting = activation;
    setBusy(true);
    const watch = new AbortController();
    s.watch = watch;
    const elsewhere = (e: Event) => {
      if (!(e.target instanceof Node && trigger.current?.contains(e.target))) stop();
    };
    for (const type of ['pointerdown', 'focusin']) {
      window.addEventListener(type, elsewhere, { capture: true, signal: watch.signal });
    }
    s.giveUp = window.setTimeout(stop, 3000);
    load();
  };

  // The stand-in looks and reads like the menu's button (closed), and loads the menu.
  const standInProps: ComponentProps<'button'> | undefined = loaded
    ? undefined
    : {
        'aria-haspopup': 'menu',
        'aria-expanded': false,
        'aria-busy': busy || undefined,
        onPointerEnter: load,
        onFocus: load,
        onBlur: settle,
        onPointerDown: (e) => {
          standIn.current.down = e.nativeEvent;
          load();
        },
        onKeyDown: (e) => {
          standIn.current.key = e.key === 'Enter' || e.key === ' ' ? e.key : undefined;
          if (e.key === 'Escape') stop(); // as on the menu: nothing opens
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            activate({ by: 'arrow', key: e.key });
          }
        },
        onClick: (e) => {
          const s = standIn.current;
          const { down } = s;
          s.down = undefined; // the press has clicked
          // No detail: a click without a pointer (Enter, Space, a screen reader), as Base UI reads it.
          activate(
            e.detail ? { by: 'pointer', down, click: e.nativeEvent } : { by: 'click', key: s.key },
          );
        },
      };
  const button = (
    <Button
      ref={trigger}
      variant="ghost"
      className="wait-ring min-w-(--control-h) gap-2 rounded-full ps-1 pe-1 sm:pe-2.5"
      aria-label={t('userMenu')}
      data-ready={!loaded && ready ? '' : undefined}
      data-testid="user-menu"
      {...standInProps}
    >
      <PersonAvatar name={name} size="sm" className="size-7 data-[size=sm]:size-7" />
      <span className="hidden max-w-36 truncate text-sm font-medium xl:inline">{name}</span>
      <ChevronDownIcon aria-hidden className="text-muted-foreground hidden sm:block" />
    </Button>
  );
  if (!loaded) return button;
  return <loaded.part.UserMenu context={context} name={name} onHelp={onHelp} trigger={button} />;
}

/**
 * A read-only institute (its exit's access has ended, docs/exit.md): its owners may read and
 * download the full data export, nothing else. On every page; the dashboard shows the dates. A
 * lapsed self-serve trial (self-serve step 4a) says the free trial ended, and links to /billing,
 * where its owners choose their plan (self-serve step 5a, SS-5a.11); an invoice not paid in time
 * (step 5c, SS-5c.11) says so, and links to /billing to pay it.
 */
function ReadOnlyStrip({ context }: { context: MeContext }) {
  const kind = context.readOnlyKind;
  const t = useTranslations('shell');
  return (
    <div
      className="border-warning/40 bg-warning-soft flex items-start gap-3 rounded-xl border px-4 py-3 text-sm"
      role="status"
      data-testid="read-only-strip"
    >
      <LockIcon aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
      <span>
        {kind === 'TRIAL_LAPSED'
          ? t('readOnlyTrial')
          : kind === 'UNPAID'
            ? t('readOnlyUnpaid')
            : t('readOnly')}{' '}
        <Link href="/setup/export" className="text-link underline-offset-4 hover:underline">
          {t('readOnlyExport')}
        </Link>
        {kind === 'TRIAL_LAPSED' && context.selfServe && (
          <>
            {' · '}
            <Link href="/billing" className="text-link underline-offset-4 hover:underline">
              {t('readOnlyChoosePlan')}
            </Link>
          </>
        )}
        {kind === 'UNPAID' && context.selfServe && (
          <>
            {' · '}
            <Link href="/billing" className="text-link underline-offset-4 hover:underline">
              {t('readOnlyPay')}
            </Link>
          </>
        )}
      </span>
    </div>
  );
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The institute app's frame. Applies the signed-in person's density (lib/density.tsx). `bare`
 * (the card kiosk): the person's look without the sidebar, top bar or palette.
 */
export function AppShell({
  context,
  bare = false,
  children,
}: {
  context: MeContext;
  bare?: boolean;
  children: ReactNode;
}) {
  const { session } = useAuth();
  return (
    <DensityProvider
      key={session?.user.id ?? 'none'}
      userId={session?.user.id ?? 'none'}
      role={primaryRole(context.roles)}
    >
      <ThemeProvider key={session?.user.id ?? 'none'} appearance={context.appearance}>
        {bare ? children : <Shell context={context}>{children}</Shell>}
      </ThemeProvider>
    </DensityProvider>
  );
}

function Shell({ context, children }: { context: MeContext; children: ReactNode }) {
  const t = useTranslations('shell');
  const tGroups = useTranslations('navGroups');
  const tNav = useTranslations('nav');
  const pathname = usePathname();
  const navLabel = useNavLabel();
  const yearText = useYearText(context);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const helpPage = useHelpPage();
  // The help sheet belongs to the screen it was opened on: open only while that screen is shown,
  // so Back (or any other way off the screen) closes it. Once left, it is forgotten, so it never
  // opens by itself later, not even on coming back to that screen.
  const [helpAt, setHelpAt] = useState<string | null>(null);
  if (helpAt !== null && helpAt !== pathname) setHelpAt(null);
  const helpOpen = helpAt === pathname;
  const setHelpOpen = (open: boolean) => setHelpAt(open ? pathname : null);
  const userMenu = useRef<HTMLButtonElement>(null);
  // AppShell only renders in the browser (it needs the session), so reading storage here is safe.
  const [collapsed, setCollapsed] = useState(readCollapsed);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  };

  const current = navItemForPath(pathname);
  const title = current ? navLabel(current.key) : pathname === PASSWORD_PATH ? t('password') : '';

  return (
    <div className="flex min-h-svh w-full">
      {/* Keyboard users skip the sidebar and the top bar (about a dozen stops) on every page. */}
      <a
        href="#main"
        className="bg-card text-foreground focus-visible:ring-ring sr-only z-50 rounded-md text-sm font-medium focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:px-3 focus-visible:py-2 focus-visible:ring-2"
      >
        {t('skipToContent')}
      </a>
      {/* The sidebar on desktop, a floating card on the canvas (the drawer on phones, below). */}
      <aside
        className={cn(
          'sticky top-0 hidden h-svh shrink-0 py-3 ps-3 transition-[width] duration-200 ease-out lg:block',
          collapsed ? 'w-19' : 'w-65',
        )}
      >
        <div className="bg-sidebar text-sidebar-foreground rounded-card shadow-card girih flex h-full flex-col overflow-hidden border">
          <div
            className={cn(
              'border-sidebar-border flex h-(--topbar-h) shrink-0 items-center gap-2 border-b px-4',
              collapsed && 'justify-center px-0',
            )}
          >
            <Link
              href="/dashboard"
              className="focus-visible:ring-sidebar-ring rounded-md outline-none focus-visible:ring-2"
            >
              <Logo compact={collapsed} onBoard />
            </Link>
          </div>
          <SidebarBody context={context} collapsed={collapsed} testIds />
          <div className={cn('bg-sidebar px-2.5 pb-2.5', collapsed && 'flex justify-center')}>
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                // aria-expanded marks the sidebar's state, not an open menu: no ghost-button fill.
                'text-sidebar-muted hover:bg-sidebar-accent aria-expanded:text-sidebar-muted focus-visible:ring-sidebar-ring focus-visible:ring-offset-sidebar w-full justify-start hover:text-sidebar-accent-foreground aria-expanded:bg-transparent',
                collapsed && 'w-auto',
              )}
              onClick={toggleCollapsed}
              aria-label={collapsed ? t('expand') : t('collapse')}
              aria-expanded={!collapsed}
              title={collapsed ? t('expand') : undefined}
            >
              {collapsed ? (
                <PanelLeftOpenIcon aria-hidden className="size-4.5" />
              ) : (
                <>
                  <PanelLeftCloseIcon aria-hidden className="size-4.5" />
                  {t('collapse')}
                </>
              )}
            </Button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="bg-background/90 sticky top-0 z-20 flex h-(--topbar-h) items-center gap-2 px-3 sm:px-6">
          <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
            <SheetTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  className="lg:hidden"
                  aria-label={t('openMenu')}
                >
                  <MenuIcon aria-hidden className="size-5" />
                </Button>
              }
            />
            <SheetContent
              side="left"
              className="bg-sidebar text-sidebar-foreground flex w-[84%] max-w-80 flex-col gap-0 border-0 p-0 data-[side=left]:border-r-0"
            >
              <div className="border-sidebar-border flex h-(--topbar-h) shrink-0 items-center border-b px-4">
                <SheetTitle render={<div />}>
                  <Logo onBoard />
                </SheetTitle>
              </div>
              <SidebarBody context={context} onNavigate={() => setDrawerOpen(false)} />
            </SheetContent>
          </Sheet>

          <div className="flex min-w-0 flex-1 flex-col justify-center">
            {current && current.key !== 'dashboard' && (
              <nav aria-label={t('breadcrumb')} className="hidden sm:block">
                <ol className="text-muted-foreground flex items-center gap-1 text-xs">
                  <li>
                    <Link
                      href="/dashboard"
                      className="hover:text-foreground focus-visible:ring-ring flex items-center gap-1 rounded outline-none focus-visible:ring-2"
                    >
                      <HouseIcon aria-hidden className="size-3.5" />
                      {tNav('dashboard')}
                    </Link>
                  </li>
                  <li aria-hidden>
                    <ChevronRightIcon className="size-3.5 rtl:rotate-180" />
                  </li>
                  <li>{tGroups(current.group)}</li>
                </ol>
              </nav>
            )}
            <h1 className="truncate text-lg leading-tight font-semibold">{title}</h1>
            {/* Phone: the year sits under the title (no room on the right). */}
            {yearText && (
              // One line: on a very narrow screen it ends in "…" instead of wrapping over the title.
              // No icon here: its room goes to the year's number.
              <span className="text-muted-foreground mt-0.5 w-fit max-w-full min-w-0 truncate text-xs whitespace-nowrap md:hidden">
                {yearText}
              </span>
            )}
          </div>

          {/* This screen's help page, where it has one. Right after the title, so its arrival
              (the route index loads after the shell) moves nothing else in the bar. */}
          {helpPage && (
            <HelpButton
              slug={helpPage}
              open={helpOpen}
              onOpenChange={setHelpOpen}
              menu={userMenu}
            />
          )}
          <PaletteButton onClick={() => setPaletteOpen(true)} />
          {yearText && (
            // A fact, not a control: plain text, so it never looks clickable.
            <span
              className="text-muted-foreground hidden shrink-0 items-center gap-1.5 text-sm md:inline-flex"
              data-testid="academic-year"
            >
              <CalendarDaysIcon aria-hidden className="size-4" />
              {yearText}
            </span>
          )}
          <SchemeToggle />
          <LanguageToggle />
          <UserMenu
            context={context}
            onHelp={helpPage ? () => setHelpOpen(true) : undefined}
            trigger={userMenu}
          />
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="flex w-full max-w-[1760px] flex-1 flex-col gap-(--section-gap) px-4 py-(--section-gap) outline-none sm:px-6"
        >
          {context.readOnly && <ReadOnlyStrip context={context} />}
          {children}
        </main>
      </div>
      <AppCommands context={context} open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}

export function ShellSkeleton() {
  return (
    <div className="flex min-h-svh w-full" aria-busy="true">
      <div className="hidden h-svh w-65 shrink-0 py-3 ps-3 lg:block">
        <div className="bg-sidebar rounded-card shadow-card flex h-full flex-col border">
          <div className="border-sidebar-border flex h-(--topbar-h) items-center border-b px-4">
            <Skeleton className="bg-sidebar-accent h-8 w-36" />
          </div>
          <div className="flex flex-col gap-2 p-3">
            <Skeleton className="bg-sidebar-accent h-(--control-h) w-full rounded-full" />
            <Skeleton className="bg-sidebar-accent h-(--control-h) w-full rounded-full" />
            <Skeleton className="bg-sidebar-accent h-(--control-h) w-full rounded-full" />
          </div>
        </div>
      </div>
      <div className="flex flex-1 flex-col">
        <div className="flex min-h-(--topbar-h) items-center gap-3 px-4 sm:px-6">
          <Skeleton className="h-7 w-48" />
        </div>
        <div className="flex w-full max-w-[1760px] flex-col gap-(--section-gap) px-4 py-(--section-gap) sm:px-6">
          <Skeleton className="h-10 w-72" />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Skeleton className="rounded-card h-32" />
            <Skeleton className="rounded-card h-32" />
            <Skeleton className="rounded-card h-32" />
            <Skeleton className="rounded-card h-32" />
            <Skeleton className="rounded-card h-32" />
          </div>
        </div>
      </div>
    </div>
  );
}
