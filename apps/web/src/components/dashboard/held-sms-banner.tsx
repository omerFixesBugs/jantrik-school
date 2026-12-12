'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, type SendHeldSmsResult, type SmsDailyStatus } from '@jantrik/shared';
import { MessageSquareWarningIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';

/**
 * SMS held back today by the daily cap: the admin can send them anyway (after confirming).
 * The API re-checks each student is still absent; anything not sent today expires at midnight.
 */
export function HeldSmsBanner() {
  const t = useTranslations('dashboard');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const key = ['sms-today', session?.tenant?.id];
  const status = useQuery({
    queryKey: key,
    queryFn: () => client.api<SmsDailyStatus>('/attendance/sms/today'),
  });
  const send = useMutation({
    mutationFn: () =>
      client.api<SendHeldSmsResult>('/attendance/sms/held/send', { method: 'POST' }),
    onSuccess: (r) => {
      setOpen(false);
      const n = {
        queued: formatCount(r.queued, locale),
        cancelled: formatCount(r.cancelled, locale),
      };
      toast.success(r.cancelled > 0 ? t('heldDoneCancelled', n) : t('heldDone', n));
      if (r.stillHeld > 0 && r.platformLimit !== null) {
        toast.warning(
          t('heldPlatformLimit', {
            held: formatCount(r.stillHeld, locale),
            limit: formatCount(r.platformLimit, locale),
          }),
        );
      }
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(`${t('heldFailed')} ${describe(e)}`),
  });
  const held = status.data?.held ?? 0;
  if (held === 0) return null;
  const count = formatCount(held, locale);
  return (
    <div
      className="border-warning/40 bg-warning-soft flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      id="held-sms"
      data-testid="held-sms"
    >
      <div className="flex min-w-0 gap-3">
        <MessageSquareWarningIcon aria-hidden className="text-warning mt-0.5 size-5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium">{t('heldTitle', { count })}</span>
          <span className="text-muted-foreground text-sm">
            {t('heldText', { cap: formatCount(status.data!.cap, locale) })}
          </span>
        </div>
      </div>
      <Button variant="outline" className="shrink-0" onClick={() => setOpen(true)}>
        {t('heldSend')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="held-confirm">
          <DialogHeader>
            <DialogTitle>{t('heldConfirmTitle', { count, n: held })}</DialogTitle>
            <DialogDescription>{t('heldConfirmBody')}</DialogDescription>
          </DialogHeader>
          <dl className="bg-muted/50 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-lg px-3 py-2 text-sm">
            <dt className="text-muted-foreground">{t('heldConfirmMessages')}</dt>
            <dd className="font-numeric text-end font-medium" data-testid="held-confirm-count">
              {t('heldConfirmMessagesValue', { count })}
            </dd>
            <dt className="text-muted-foreground">{t('heldConfirmSegments')}</dt>
            <dd className="font-numeric text-end font-medium" data-testid="held-confirm-segments">
              {t('heldConfirmSegmentsValue', {
                segments: formatCount(status.data!.heldSegments, locale),
                n: status.data!.heldSegments,
              })}
            </dd>
          </dl>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('heldConfirmNo')}
            </Button>
            <Button onClick={() => send.mutate()} disabled={send.isPending}>
              {t('heldConfirmYes')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
