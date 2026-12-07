'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, formatTaka, type DonorView } from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  donationKeys,
  useDonationError,
  useDonationRoles,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { SectionCard, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';

export default function DonorsPage() {
  return (
    <PageGate page="donations">
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Donors />
      </div>
    </PageGate>
  );
}

/**
 * Donors (people who are not students, MD-8): search by name or a whole mobile number, add one;
 * OWNER/ADMIN edit. An accountant sees phones masked (MD-9).
 */
function Donors() {
  const t = useTranslations('donations.donors');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const { manages } = useDonationRoles();
  const describe = useDonationError();
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const term = q.trim();
  const donors = useQuery({
    queryKey: donationKeys.donors(tenantId, term),
    queryFn: () => client.api<DonorView[]>(`/donations/donors?q=${encodeURIComponent(term)}`),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['donations', 'donors'] });

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <SectionCard id="donors" title={t('title')}>
        <TextField
          id="donors-search"
          label={t('search')}
          value={q}
          onChange={setQ}
          autoComplete="off"
        />
        {donors.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : donors.isError ? (
          <LoadError message={`${tCommon('loadFailed')} ${describe(donors.error)}`} />
        ) : donors.data.length === 0 ? (
          <p className="text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="divide-y" data-testid="donors-list">
            {donors.data.map((d) => (
              <DonorRow key={d.id} donor={d} editable={manages} onSaved={refresh} />
            ))}
          </ul>
        )}
      </SectionCard>
      <NewDonor onCreated={refresh} />
      <p className="sr-only" aria-live="polite">
        {donors.data ? formatCount(donors.data.length, locale) : ''}
      </p>
    </div>
  );
}

function DonorRow({
  donor,
  editable,
  onSaved,
}: {
  donor: DonorView;
  editable: boolean;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations('donations.donors');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = useDonationError();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(donor.name);
  const [phone, setPhone] = useState(donor.phone ?? '');
  const [address, setAddress] = useState(donor.address ?? '');
  const [note, setNote] = useState(donor.note ?? '');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await client.api(`/donations/donors/${donor.id}`, {
        method: 'PATCH',
        json: { name, phone, address, note },
      });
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
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium break-words">{donor.name}</span>
          <span className="text-muted-foreground text-sm">
            {donor.phone && <span className="font-mono">{donor.phone} · </span>}
            {t('given', {
              count: formatCount(donor.donations.count, locale),
              total: formatTaka(donor.donations.totalPaisa, locale),
            })}
          </span>
          {(donor.chanda.pledges > 0 ||
            donor.chanda.duesPaisa > 0 ||
            donor.chanda.closedDuesPaisa > 0) && (
            <span className="text-sm" data-testid="donor-chanda">
              {donor.chanda.duesPaisa > 0
                ? t('chandaDues', { amount: formatTaka(donor.chanda.duesPaisa, locale) })
                : donor.chanda.pledges > 0
                  ? t('chandaRegular')
                  : null}
              {donor.chanda.closedDuesPaisa > 0 && (
                // A closed fund's dues: nobody can collect them (DC-33).
                <span className="text-muted-foreground" data-testid="donor-chanda-closed">
                  {donor.chanda.duesPaisa > 0 || donor.chanda.pledges > 0 ? ' · ' : ''}
                  {t('chandaClosedDues', {
                    amount: formatTaka(donor.chanda.closedDuesPaisa, locale),
                  })}
                </span>
              )}{' '}
              ·{' '}
              <Link href={`/donations/report?donor=${donor.id}`} className="text-link">
                {t('report')}
              </Link>
            </span>
          )}
        </div>
        {editable && (
          <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
            {t('edit')}
          </Button>
        )}
      </div>
      {editing && (
        <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
          <TextField
            id={`donor-${donor.id}-name`}
            label={t('name')}
            value={name}
            onChange={setName}
            required
          />
          <TextField
            id={`donor-${donor.id}-phone`}
            label={t('phone')}
            value={phone}
            onChange={setPhone}
            inputMode="tel"
          />
          <TextField
            id={`donor-${donor.id}-address`}
            label={t('address')}
            value={address}
            onChange={setAddress}
          />
          <TextField
            id={`donor-${donor.id}-note`}
            label={t('note')}
            value={note}
            onChange={setNote}
          />
          <Button size="sm" className="self-start" disabled={busy} onClick={() => void save()}>
            {t('save')}
          </Button>
        </div>
      )}
    </li>
  );
}

function NewDonor({ onCreated }: { onCreated: () => Promise<void> }) {
  const t = useTranslations('donations.donors');
  const { client } = useAuth();
  const describe = useDonationError();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await client.api('/donations/donors', { method: 'POST', json: { name, phone, address } });
      toast.success(t('created'));
      setName('');
      setPhone('');
      setAddress('');
      await onCreated();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SectionCard id="donor-new" title={t('add')}>
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <TextField
            id="new-donor-name"
            label={t('name')}
            value={name}
            onChange={setName}
            required
          />
          <TextField
            id="new-donor-phone"
            label={t('phone')}
            value={phone}
            onChange={setPhone}
            inputMode="tel"
          />
          <TextField
            id="new-donor-address"
            label={t('address')}
            value={address}
            onChange={setAddress}
            className="sm:col-span-2"
          />
        </div>
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy || name.trim() === ''} className="self-start">
          {t('add')}
        </Button>
      </SectionCard>
    </form>
  );
}
