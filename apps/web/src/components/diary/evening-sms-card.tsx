'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  eveningTimeAllowed,
  formatCount,
  formatTaka,
  type DiaryEveningEstimate,
  type DiarySettingsView,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { TimeField } from '@/components/attendance/time-field';
import { SettingRow, Switch } from '@/components/fees/setup/kit';
import { SectionCard } from '@/components/form-kit';
import { Pill } from '@/components/kit/pill';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { inputDigits, normalizeTime } from '@/lib/attendance/time-input';
import { useAuth } from '@/lib/auth/auth-provider';
import { diaryKeys } from './queries';

/**
 * The evening SMS (diary item 11, DI-3a, HW-13): off by default; its monthly cost is shown, and
 * shown again for confirmation, before it can be switched on; confirming saves at once. Switching
 * off and a new time wait for Save. The draft keeps the version it started from, so a change saved
 * meanwhile elsewhere is a conflict, never overwritten. OWNER/ADMIN (the overview page).
 */
type Draft = { eveningSms: boolean; eveningTime: string; baseVersion: number };

export function EveningSmsCard() {
  const t = useTranslations('diary.evening');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: diaryKeys.settings(tenantId),
    queryFn: () => client.api<DiarySettingsView>('/diary/settings'),
    enabled: !!tenantId,
  });
  const estimate = useQuery({
    queryKey: diaryKeys.estimate(tenantId),
    queryFn: () => client.api<DiaryEveningEstimate>('/diary/settings/estimate'),
    enabled: !!tenantId,
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  if (settings.isPending || estimate.isPending) {
    return <Skeleton className="rounded-card h-48" />;
  }
  if (settings.isError || estimate.isError) {
    return (
      <SectionCard id="diary-evening" title={t('title')}>
        <p className="text-destructive">{t('loadError')}</p>
      </SectionCard>
    );
  }
  const saved = settings.data;
  const e = estimate.data;
  const form: Draft = draft ?? {
    eveningSms: saved.eveningSms,
    eveningTime: inputDigits(saved.eveningTime, locale),
    baseVersion: saved.version,
  };
  const time = normalizeTime(form.eveningTime);
  const timeOk = eveningTimeAllowed(time);
  const changed = form.eveningSms !== saved.eveningSms || time !== saved.eveningTime;
  const n = (v: number) => formatCount(v, locale);
  const taka = (paisa: number) => formatTaka(paisa, locale);

  const save = async (eveningSms: boolean) => {
    setSaving(true);
    setMessage(null);
    try {
      const next = await client.api<DiarySettingsView>('/diary/settings', {
        method: 'PUT',
        json: { eveningSms, eveningTime: time, baseVersion: form.baseVersion },
      });
      queryClient.setQueryData(diaryKeys.settings(tenantId), next);
      setDraft(null);
      setMessage(t('saved'));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      if (code === 'VERSION_CONFLICT') {
        await settings.refetch();
        setDraft(null);
        setMessage(t('conflict'));
      } else {
        setMessage(t(code === 'QUIET_HOURS' ? 'quietHours' : 'saveError'));
      }
    } finally {
      setSaving(false);
    }
  };

  const cost = (
    <ul className="flex flex-col gap-1 text-sm" data-testid="diary-evening-estimate">
      <li>
        {t('estimatePhones', {
          phones: n(e.phones),
          days: n(e.workingDays),
          n: e.phones,
        })}
      </li>
      <li className="font-medium">
        {t('estimateCost', {
          one: n(e.sms.one),
          two: n(e.sms.two),
          oneTaka: taka(e.costPaisa.one),
          twoTaka: taka(e.costPaisa.two),
        })}
      </li>
      {e.withoutPhone > 0 && (
        <li className="text-muted-foreground">
          {t('withoutPhone', { count: n(e.withoutPhone), n: e.withoutPhone })}
        </li>
      )}
    </ul>
  );

  return (
    <SectionCard id="diary-evening" title={t('title')} hint={t('hint')}>
      <div className="flex flex-col gap-4">
        <SettingRow id="diary-evening-switch-row" label={t('switchLabel')} hint={t('switchHint')}>
          <Switch
            id="diary-evening-switch"
            checked={form.eveningSms}
            onChange={(on) => {
              setMessage(null);
              // Switching on asks again, with the cost.
              if (on) setConfirming(true);
              else setDraft({ ...form, eveningSms: false });
            }}
            labelledBy="diary-evening-switch-row-label"
            describedBy="diary-evening-switch-row-hint"
            testId="diary-evening-switch"
          />
        </SettingRow>
        <TimeField
          id="diary-evening-time"
          label={t('timeLabel')}
          hint={t('timeHint')}
          value={form.eveningTime}
          onChange={(eveningTime) => setDraft({ ...form, eveningTime })}
          error={timeOk ? undefined : t('quietHours')}
        />
        <SettingRow id="diary-evening-cost-row" label={t('costLabel')} hint={t('costHint')}>
          <div className="flex flex-col gap-2">
            {cost}
            {e.fits ? (
              <Pill tone="success">{t('fits', { phones: n(e.phones), cap: n(e.eveningCap) })}</Pill>
            ) : (
              <Pill tone="warning">
                {t('overCap', { phones: n(e.phones), cap: n(e.eveningCap) })}
              </Pill>
            )}
          </div>
        </SettingRow>
        <div className="flex items-center justify-end gap-3">
          {message && (
            <p role="status" className="text-muted-foreground text-sm">
              {message}
            </p>
          )}
          <Button
            onClick={() => void save(form.eveningSms)}
            disabled={!changed || !timeOk || saving}
            data-testid="diary-evening-save"
          >
            {t('save')}
          </Button>
        </div>
      </div>
      {confirming && (
        <Dialog open onOpenChange={(open) => !open && setConfirming(false)}>
          <DialogContent data-testid="diary-evening-confirm">
            <DialogHeader>
              <DialogTitle>{t('confirmTitle')}</DialogTitle>
              <DialogDescription>{t('confirmBody')}</DialogDescription>
            </DialogHeader>
            {cost}
            {!e.fits && (
              <Pill tone="warning">
                {t('overCap', { phones: n(e.phones), cap: n(e.eveningCap) })}
              </Pill>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirming(false)}>
                {t('cancel')}
              </Button>
              <Button
                onClick={() => {
                  setConfirming(false);
                  void save(true);
                }}
                disabled={!timeOk || saving}
                data-testid="diary-evening-confirm-on"
              >
                {t('confirmOn')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </SectionCard>
  );
}
