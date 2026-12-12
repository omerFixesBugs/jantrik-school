'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DONATION_FUND_KINDS,
  formatCount,
  mustBeRestricted,
  type DonationFundKind,
  type DonationFundsResponse,
  type DonationFundView,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { CollectorsSection } from '@/components/donations/collectors-section';
import {
  DonationsTabs,
  RestrictedBadge,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { SectionCard, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { canSee, navItem } from '@/lib/navigation';

/** Funds setup: OWNER/ADMIN only (MD-15); the API refuses anyone else too. */
export default function DonationsSetupPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('donations'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Setup />
      </div>
    </ContextGate>
  );
}

/**
 * The funds: the usual ones by one button, new ones (kind, names, receipt prefix, restricted),
 * renaming, closing and reopening, making one restricted (for good: MD-4). The kind and prefix
 * never change.
 */
function Setup() {
  const t = useTranslations('donations.setup');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [busy, setBusy] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['donations'] });

  if (funds.isPending) return <Skeleton className="h-96 w-full" />;
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const createDefaults = async () => {
    setBusy(true);
    try {
      const { created } = await client.api<{ created: number }>('/donations/funds/defaults', {
        method: 'POST',
      });
      toast.success(t('defaultsCreated', { count: formatCount(created, locale) }));
      await refresh();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard
        id="donation-funds"
        title={t('title')}
        hint={t('hint')}
        actions={
          funds.data.missingDefaults > 0 ? (
            <Button
              onClick={() => void createDefaults()}
              disabled={busy}
              data-testid="funds-defaults"
            >
              {t('createDefaults')}
            </Button>
          ) : undefined
        }
      >
        <ul className="divide-y" data-testid="funds-list">
          {funds.data.funds.map((f) => (
            <FundRow key={f.id} fund={f} onSaved={refresh} />
          ))}
        </ul>
      </SectionCard>
      <NewFund onCreated={refresh} />
      <CollectorsSection />
    </div>
  );
}

function FundRow({ fund, onSaved }: { fund: DonationFundView; onSaved: () => Promise<void> }) {
  const t = useTranslations('donations.setup');
  const tCommon = useTranslations('donations.common');
  const tKind = useTranslations('donations.kind');
  const { client } = useAuth();
  const describe = useDonationError();
  const name = useFundName();
  const [editing, setEditing] = useState(false);
  const [nameBn, setNameBn] = useState(fund.nameBn);
  const [nameEn, setNameEn] = useState(fund.nameEn ?? '');
  const [busy, setBusy] = useState(false);
  const patch = async (body: object) => {
    setBusy(true);
    try {
      await client.api(`/donations/funds/${fund.id}`, { method: 'PATCH', json: body });
      toast.success(t('saved'));
      setEditing(false);
      await onSaved();
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 py-3" data-testid={`fund-row-${fund.receiptPrefix}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium break-words">{name(fund)}</span>
          <span className="text-muted-foreground text-sm">
            {tKind(fund.kind)} · <span className="font-mono">{fund.receiptPrefix}</span>
            {!fund.isActive && <> · {tCommon('inactive')}</>}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {fund.restricted && <RestrictedBadge />}
          <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
            {t('edit')}
          </Button>
        </div>
      </div>
      {editing && (
        <div className="flex flex-col gap-3 rounded-md border p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              id={`fund-${fund.id}-bn`}
              label={t('nameBn')}
              value={nameBn}
              onChange={setNameBn}
              required
            />
            <TextField
              id={`fund-${fund.id}-en`}
              label={t('nameEn')}
              value={nameEn}
              onChange={setNameEn}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void patch({ nameBn, nameEn })}>
              {t('save')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void patch({ isActive: !fund.isActive })}
            >
              {fund.isActive ? t('close') : t('reopen')}
            </Button>
            {fund.restricted ? (
              <span className="text-muted-foreground self-center text-sm">
                {t('restrictedLocked')}
              </span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void patch({ restricted: true })}
              >
                {t('makeRestricted')}
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

function NewFund({ onCreated }: { onCreated: () => Promise<void> }) {
  const t = useTranslations('donations.setup');
  const tKind = useTranslations('donations.kind');
  const { client } = useAuth();
  const describe = useDonationError();
  const [kind, setKind] = useState<DonationFundKind>('OTHER');
  const [nameBn, setNameBn] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [prefix, setPrefix] = useState('');
  const [restricted, setRestricted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = mustBeRestricted(kind);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await client.api('/donations/funds', {
        method: 'POST',
        json: { kind, nameBn, nameEn, receiptPrefix: prefix, restricted: locked || restricted },
      });
      toast.success(t('created'));
      setNameBn('');
      setNameEn('');
      setPrefix('');
      setRestricted(false);
      await onCreated();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SectionCard id="donation-new-fund" title={t('newFund')}>
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <SelectField
            id="fund-kind"
            label={t('kind')}
            value={kind}
            onChange={(v) => setKind(v as DonationFundKind)}
            options={DONATION_FUND_KINDS.map((k) => ({ value: k, label: tKind(k) }))}
          />
          <TextField
            id="fund-prefix"
            label={t('prefix')}
            hint={t('prefixHint')}
            value={prefix}
            onChange={setPrefix}
            required
            autoComplete="off"
            className="font-mono"
          />
          <TextField
            id="fund-name-bn"
            label={t('nameBn')}
            value={nameBn}
            onChange={setNameBn}
            required
          />
          <TextField id="fund-name-en" label={t('nameEn')} value={nameEn} onChange={setNameEn} />
        </div>
        <ToggleField
          id="fund-restricted"
          checked={locked || restricted}
          onChange={(v) => !locked && setRestricted(v)}
          label={t('restricted')}
          hint={locked ? t('restrictedLocked') : undefined}
        />
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy} className="self-start">
          {t('create')}
        </Button>
      </SectionCard>
    </form>
  );
}
