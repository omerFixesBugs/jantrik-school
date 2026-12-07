'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCount, type CollectorView, type StaffMember } from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useCollectorName, useCollectors } from '@/components/donations/chanda-kit';
import { useDonationError } from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';

/**
 * Chanda collectors (build program item 6, DC-3), OWNER/ADMIN: a staff member, or a named person
 * without an account (the usual field collector). Who a collector is never changes; a named
 * person's name may be corrected; one who stops is made inactive (never deleted), after their
 * books are back.
 */
export function CollectorsSection() {
  const t = useTranslations('donations.collectors');
  const tCommon = useTranslations('donations.common');
  const describe = useDonationError();
  const queryClient = useQueryClient();
  const collectors = useCollectors();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['donations'] });
  return (
    <SectionCard id="donation-collectors" title={t('title')} hint={t('hint')}>
      {collectors.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : collectors.isError ? (
        <LoadError
          message={`${tCommon('loadFailed')} ${describe(collectors.error)}`}
          onRetry={() => void collectors.refetch()}
        />
      ) : collectors.data.length === 0 ? (
        <p className="text-muted-foreground">{t('none')}</p>
      ) : (
        <ul className="divide-y" data-testid="collectors-list">
          {collectors.data.map((c) => (
            <CollectorRow key={c.id} collector={c} onSaved={refresh} />
          ))}
        </ul>
      )}
      <NewCollector existing={collectors.data ?? []} onCreated={refresh} />
    </SectionCard>
  );
}

function CollectorRow({
  collector: c,
  onSaved,
}: {
  collector: CollectorView;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations('donations.collectors');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const describe = useDonationError();
  const name = useCollectorName();
  const [editing, setEditing] = useState(false);
  const [newName, setNewName] = useState(c.name);
  const [busy, setBusy] = useState(false);
  const patch = async (body: object) => {
    setBusy(true);
    try {
      await client.api(`/donations/collectors/${c.id}`, { method: 'PATCH', json: body });
      toast.success(t('saved'));
      setEditing(false);
      await onSaved();
    } catch (error) {
      toast.error(
        error instanceof ApiError && error.code === 'NAME_TAKEN' ? t('nameTaken') : describe(error),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex flex-col gap-2 py-3" data-testid="collector-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium break-words">{name(c)}</span>
          <span className="text-muted-foreground text-sm">
            {t(c.kind === 'STAFF' ? 'staff' : 'named')} ·{' '}
            {t('load', {
              pledges: formatCount(c.pledges, locale),
              books: formatCount(c.booksHeld, locale),
            })}
            {!c.isActive && <> · {t('inactive')}</>}
          </span>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
          {t('edit')}
        </Button>
      </div>
      {editing && (
        <div className="flex flex-col gap-3 rounded-md border p-3">
          {c.kind === 'NAMED' && (
            <TextField
              id={`collector-${c.id}-name`}
              label={t('name')}
              value={newName}
              onChange={setNewName}
              required
            />
          )}
          <div className="flex flex-wrap gap-2">
            {c.kind === 'NAMED' && (
              <Button
                size="sm"
                disabled={busy || newName.trim() === ''}
                onClick={() => void patch({ name: newName })}
              >
                {t('save')}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void patch({ isActive: !c.isActive })}
            >
              {c.isActive ? t('deactivate') : t('activate')}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function NewCollector({
  existing,
  onCreated,
}: {
  existing: CollectorView[];
  onCreated: () => Promise<void>;
}) {
  const t = useTranslations('donations.collectors');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = useDonationError();
  const [kind, setKind] = useState<'NAMED' | 'STAFF'>('NAMED');
  const [name, setName] = useState('');
  const [userId, setUserId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const staff = useQuery({
    queryKey: ['donations', 'staff', session?.tenant?.id],
    queryFn: () => client.api<StaffMember[]>('/staff'),
    enabled: kind === 'STAFF',
  });
  const taken = new Set(existing.map((c) => c.userId).filter(Boolean));
  const staffOptions = (staff.data ?? [])
    .filter((s) => s.status === 'ACTIVE' && !taken.has(s.userId))
    .map((s) => ({ value: s.userId, label: pick(locale, { nameBn: s.nameBn, nameEn: s.name }) }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (kind === 'NAMED' ? name.trim() === '' : !userId) {
      setError(tCommon('required'));
      return;
    }
    setBusy(true);
    try {
      await client.api('/donations/collectors', {
        method: 'POST',
        json: kind === 'NAMED' ? { name } : { userId },
      });
      toast.success(t('created'));
      setName('');
      setUserId('');
      await onCreated();
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      className="flex flex-col gap-(--gap) rounded-md border p-3"
    >
      <p className="font-medium">{t('add')}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('add')}>
        {(['NAMED', 'STAFF'] as const).map((k) => (
          <ChoiceChip
            key={k}
            type="radio"
            name="collector-kind"
            checked={kind === k}
            onChange={() => {
              setKind(k);
              setError(null);
            }}
          >
            {t(k === 'STAFF' ? 'staff' : 'named')}
          </ChoiceChip>
        ))}
      </div>
      {kind === 'NAMED' ? (
        <TextField
          id="collector-name"
          label={t('name')}
          hint={t('nameHint')}
          value={name}
          onChange={setName}
          required
        />
      ) : (
        <SelectField
          id="collector-staff"
          label={t('staffMember')}
          value={userId}
          onChange={setUserId}
          placeholder={t('chooseStaff')}
          options={staffOptions}
          required
        />
      )}
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy} className="self-start" data-testid="collector-add">
        {t('add')}
      </Button>
    </form>
  );
}
