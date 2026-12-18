'use client';

import { formatDate, type LockableModule } from '@jantrik/shared';
import { CheckCircle2Icon, SendIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useErrorMessage } from '@/lib/hooks';
import { useModuleRequests, useRequestTrial } from '@/lib/plan';

/**
 * What a person can do about a module the institute does not have (phase 2 item 1, P2-1.4): an
 * owner asks Jantrik for a trial (once; then "asked on <date>"), everyone else is told to ask the
 * owner. Asking only tells Jantrik: nothing is switched on.
 */
export function ModuleTrialAction({
  module,
  owner,
  align = 'start',
}: {
  module: LockableModule;
  owner: boolean;
  align?: 'start' | 'center';
}) {
  const t = useTranslations('modules');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const requests = useModuleRequests(owner);
  const ask = useRequestTrial();
  const center = align === 'center';

  if (!owner) {
    return (
      <p
        className={
          center ? 'text-muted-foreground max-w-md text-sm' : 'text-muted-foreground text-sm'
        }
      >
        {t('askOwner')}
      </p>
    );
  }
  if (requests.isPending) return <Skeleton className="h-9 w-40" />;
  const open = requests.data?.find((r) => r.module === module);
  if (open) {
    return (
      <p
        className={
          center
            ? 'flex max-w-md flex-col items-center gap-1 text-sm'
            : 'flex flex-col gap-0.5 text-sm'
        }
        data-testid={`trial-requested-${module}`}
      >
        <span className="text-success inline-flex items-center gap-1.5 font-medium">
          <CheckCircle2Icon aria-hidden className="size-4 shrink-0" />
          {t('requestedOn', { date: formatDate(new Date(open.requestedAt), locale, 'medium') })}
        </span>
        <span className="text-muted-foreground">{t('requestedText')}</span>
      </p>
    );
  }
  return (
    <Button
      variant={center ? 'default' : 'outline'}
      size={center ? 'default' : 'sm'}
      disabled={ask.isPending}
      onClick={() =>
        ask.mutate(module, {
          onSuccess: () => toast.success(t('requestSent')),
          onError: (e) => {
            // Asked already (another tab): the list now says when.
            if (e instanceof ApiError && e.code === 'TRIAL_ALREADY_REQUESTED') return;
            toast.error(describe(e));
          },
        })
      }
      data-testid={`request-trial-${module}`}
    >
      <SendIcon aria-hidden />
      {t('requestTrial')}
    </Button>
  );
}
