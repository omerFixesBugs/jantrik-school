'use client';

import { isColorScheme, isDensity, type MeContext } from '@jantrik/shared';
import { Building2Icon, CircleHelpIcon, KeyRoundIcon, LogOutIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactElement } from 'react';
import { PersonAvatar } from '@/components/person-avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/lib/auth/auth-provider';
import { useDensity } from '@/lib/density';
import { isStaff, PASSWORD_PATH, primaryRole } from '@/lib/navigation';
import { clearRecents } from '@/lib/recents';
import { useTheme } from '@/lib/theme';

/**
 * The top bar's user menu: the person, layout, light/dark, help (under 390 px), password,
 * switching institute, logging out. The shell loads this file after the first screen
 * (app-shell.tsx → UserMenu) and hands over its button, `trigger`, which shows until then.
 */
export function UserMenu({
  context,
  name,
  onHelp,
  trigger,
}: {
  context: MeContext;
  /** The person's name as the shell shows it. */
  name: string;
  onHelp?: () => void;
  /** The menu's button, as the shell draws it (with its ref). */
  trigger: ReactElement;
}) {
  const t = useTranslations('shell');
  const tRoles = useTranslations('roles');
  const { client } = useAuth();
  const router = useRouter();
  const { density, setDensity } = useDensity();
  const { scheme, setScheme } = useTheme();
  const role = primaryRole(context.roles);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align="end" className="w-64">
        {/* Base UI: a menu label must live inside a group. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-3 px-2.5 py-2">
            <PersonAvatar name={name} size="lg" />
            <span className="flex min-w-0 flex-col">
              <span className="text-foreground truncate text-sm font-semibold">{name}</span>
              {role && <span className="truncate text-xs">{tRoles(role)}</span>}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={density}
          onValueChange={(value) => {
            if (isDensity(value)) setDensity(value);
          }}
        >
          <DropdownMenuLabel>{t('density')}</DropdownMenuLabel>
          <DropdownMenuRadioItem value="compact" data-testid="density-compact">
            {t('densityCompact')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="comfortable" data-testid="density-comfortable">
            {t('densityComfortable')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={scheme}
          onValueChange={(value) => {
            if (isColorScheme(value)) setScheme(value);
          }}
        >
          <DropdownMenuLabel>{t('colorScheme')}</DropdownMenuLabel>
          <DropdownMenuRadioItem value="LIGHT" data-testid="scheme-light">
            {t('schemeLight')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="DARK" data-testid="scheme-dark">
            {t('schemeDark')}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="SYSTEM" data-testid="scheme-system">
            {t('schemeSystem')}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {/* Under 390 px the bar has no room for "?": this screen's help page is here instead. */}
        {onHelp && (
          <DropdownMenuItem className="min-[390px]:hidden" onClick={onHelp} data-testid="menu-help">
            <CircleHelpIcon aria-hidden />
            {t('help.button')}
          </DropdownMenuItem>
        )}
        {/* Passwords are for staff (sprint 1 P1); guardians and students sign in with a code. */}
        {isStaff(context.roles) && (
          <DropdownMenuItem onClick={() => router.push(PASSWORD_PATH)} data-testid="menu-password">
            <KeyRoundIcon aria-hidden />
            {t('password')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => router.push('/select-institute')}>
          <Building2Icon aria-hidden />
          {t('switchInstitute')}
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => {
            // Office computers are shared: the palette's recent records go with the person.
            clearRecents();
            void client.logout();
          }}
          data-testid="logout"
        >
          <LogOutIcon aria-hidden />
          {t('logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
