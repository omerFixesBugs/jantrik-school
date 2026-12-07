'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { HifzSettings } from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { SectionCard, ToggleField } from '@/components/form-kit';
import { useHifzSettings } from '@/components/hifz/queries';
import { ContextGate } from '@/components/page-gate';
import { SetupPage } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';
import { useErrorMessage } from '@/lib/hooks';

/**
 * Setup → হিফয (build program item 5, HR-10): whether guardians see their children's Hifz pages
 * (on by default). OWNER/ADMIN, while HIFZ is on.
 */
export default function HifzSettingsPage() {
  return (
    <SetupPage tab="hifz">
      <ContextGate allow={(ctx) => ctx.modules.includes('HIFZ')}>
        <Settings />
      </ContextGate>
    </SetupPage>
  );
}

function Settings() {
  const t = useTranslations('hifz.settings');
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const q = useHifzSettings();
  const save = useMutation({
    mutationFn: (guardianView: boolean) =>
      client.api<HifzSettings>('/hifz/settings', { method: 'PUT', json: { guardianView } }),
    onSuccess: (data) => {
      queryClient.setQueryData(['hifz-settings', session?.tenant?.id], data);
      // The guardian screens read the switch from the API's answer.
      void queryClient.invalidateQueries({ queryKey: ['hifz-student', session?.tenant?.id] });
      toast.success(t('saved'));
    },
    onError: (error) => toast.error(describe(error)),
  });
  return (
    <SectionCard id="setup-hifz" title={t('sectionTitle')}>
      {q.isPending ? (
        <Skeleton className="h-16" />
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{describe(q.error)}</AlertDescription>
        </Alert>
      ) : (
        <ToggleField
          id="hifz-guardian-view"
          checked={save.isPending ? (save.variables ?? q.data.guardianView) : q.data.guardianView}
          onChange={(on) => save.mutate(on)}
          label={t('guardianView')}
          hint={t('guardianViewHint')}
        />
      )}
    </SectionCard>
  );
}
