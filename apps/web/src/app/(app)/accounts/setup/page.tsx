'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  ACCOUNT_KINDS,
  CASH_FLOW_CLASSES,
  cashFlowClassAllowed,
  defaultCashFlowClass,
  financialYearOf,
  formatDate,
  formatFinancialYear,
  formatMonthName,
  type AccountKind,
  type AccountView,
  type AccountsSetup,
} from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import {
  AccountsTabs,
  Money,
  accountKeys,
  useAccountsError,
  useAccountsRoles,
  useName,
  useSetup,
} from '@/components/accounts/kit';
import { PostingMaps } from '@/components/accounts/posting';
import { LoadError } from '@/components/fees/counter/kit';
import { SectionCard, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import {
  accountEdit,
  cashFlowChoice,
  closedRename,
  renameReducer,
  type AccountEditForm,
  type AccountNames,
  type NamesText,
} from '@/lib/accounts-chart';
import { financialYearEdit, lockDateEdit, monthChoice } from '@/lib/accounts-settings';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { canSee, navItem } from '@/lib/navigation';

/** OWNER/ADMIN only (AC-9); the lock date is the owner's (AC-7). The API refuses anyone else. */
export default function AccountsSetupPage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('accounts'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <AccountsTabs />
        <SetupScreen />
      </div>
    </ContextGate>
  );
}

/**
 * A write to the books' setup: the API answers with the new setup (or the funds), then refresh.
 * 409 STALE (an account changed meanwhile, review of #170) refreshes too; `onStale` then says so
 * where the person typed (their text kept), else a toast does.
 */
function useWrite() {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const describe = useAccountsError();
  const tCommon = useTranslations('accounts.common');
  return async (
    path: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    json?: object,
    onStale?: () => void,
  ): Promise<boolean> => {
    try {
      await client.api(path, { method, ...(json ? { json } : {}) });
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(tCommon('saved'));
      return true;
    } catch (error) {
      const stale = error instanceof ApiError && error.code === 'STALE';
      if (stale && onStale) onStale();
      else toast.error(describe(error));
      if (stale) await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      return false;
    }
  };
}

function SetupScreen() {
  const tCommon = useTranslations('accounts.common');
  const describe = useAccountsError();
  const setup = useSetup();
  if (setup.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  const s = setup.data;
  return (
    <div className="flex max-w-3xl flex-col gap-(--section-gap)" data-testid="accounts-setup">
      {s.settings ? <Settings setup={s} /> : <Start setup={s} />}
      {s.settings && <Opening setup={s} />}
      <Funds setup={s} />
      {s.settings && <PostingMaps setup={s} />}
      <Chart setup={s} />
    </div>
  );
}

/** Start the books on a day (copies the default chart if missing); once only. */
function Start({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.setup');
  const write = useWrite();
  const [date, setDate] = useState(`${setup.today.slice(0, 4)}-01-01`);
  const [saving, setSaving] = useState(false);
  return (
    <SectionCard id="accounts-start" title={t('startTitle')} hint={t('startHint')}>
      <TextField
        id="accounts-start-date"
        type="date"
        label={t('startDate')}
        value={date}
        max={setup.today}
        onChange={setDate}
      />
      <Button
        className="w-fit"
        disabled={saving || !date}
        data-testid="accounts-start"
        onClick={async () => {
          setSaving(true);
          await write('/accounts/setup/start', 'POST', { booksStartDate: date });
          setSaving(false);
        }}
      >
        {t('start')}
      </Button>
    </SectionCard>
  );
}

/** The books' start (while nothing is entered) and the lock date (the owner's). */
function Settings({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.setup');
  const locale = useLocale() as Locale;
  const { owns } = useAccountsRoles();
  const write = useWrite();
  const queryClient = useQueryClient();
  const settings = setup.settings!;
  const [lock, setLock] = useState(settings.lockDate ?? '');
  // Every settings write (the start month, phase 2 item 7c; the lock date's Save and Remove,
  // review round 2 of #170): one at a time, from the settings' updatedAt; a 409 STALE says so
  // here, with Reload, never silently.
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const year = financialYearOf(setup.today, settings.financialYearStartMonth);
  const save = async (body: object | null) => {
    if (!body || busy) return;
    setBusy(true);
    try {
      if (await write('/accounts/setup', 'PATCH', body, () => setStale(true))) setStale(false);
    } finally {
      setBusy(false);
    }
  };
  const chooseMonth = (value: string) => save(financialYearEdit(settings, monthChoice(value)));
  const reloadSettings = async () => {
    setBusy(true);
    try {
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      setStale(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SectionCard id="accounts-settings" title={t('settingsTitle')}>
      <p data-testid="accounts-start-date">
        {t('startedOn', { date: formatDate(settings.booksStartDate, locale, 'long') })}
      </p>
      <SelectField
        id="accounts-fy-start"
        label={t('fyStart')}
        hint={t('fyStartHint')}
        className="max-w-xs"
        value={String(settings.financialYearStartMonth)}
        disabled={busy}
        onChange={(v) => void chooseMonth(v)}
        options={Array.from({ length: 12 }, (_, i) => ({
          value: String(i + 1),
          label: formatMonthName(i + 1, locale),
        }))}
      />
      <p className="text-muted-foreground text-sm" data-testid="accounts-fy-now">
        {t('fyNow', {
          label: formatFinancialYear(year.label, locale),
          from: formatDate(year.start, locale, 'long'),
          to: formatDate(year.end, locale, 'long'),
        })}
      </p>
      {stale && (
        <Alert data-testid="accounts-settings-stale" className="max-w-xl">
          <AlertDescription className="text-foreground">{t('staleSettings')}</AlertDescription>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-1 w-fit"
            disabled={busy}
            onClick={() => void reloadSettings()}
          >
            {t('reload')}
          </Button>
        </Alert>
      )}
      <p className="text-muted-foreground text-sm">{t('lockHint')}</p>
      {owns ? (
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            id="accounts-lock-date"
            type="date"
            label={t('lockDate')}
            value={lock}
            min={settings.booksStartDate}
            max={setup.today}
            onChange={setLock}
          />
          <Button
            variant="outline"
            data-testid="accounts-lock-save"
            disabled={busy}
            onClick={() => void save(lockDateEdit(settings, lock))}
          >
            {t('lockSave')}
          </Button>
          {settings.lockDate && (
            <Button
              variant="ghost"
              data-testid="accounts-lock-remove"
              disabled={busy}
              onClick={() => {
                setLock('');
                void save(lockDateEdit(settings, ''));
              }}
            >
              {t('lockRemove')}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-sm">
          {settings.lockDate
            ? t('lockedUntil', { date: formatDate(settings.lockDate, locale, 'long') })
            : t('noLock')}{' '}
          {t('ownerOnly')}
        </p>
      )}
    </SectionCard>
  );
}

function Opening({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.setup');
  return (
    <SectionCard id="accounts-opening" title={t('openingTitle')} hint={t('openingHint')}>
      <p className="text-sm">{setup.openingVoucherId ? t('openingSet') : t('openingNone')}</p>
      <div className="flex flex-wrap gap-3">
        <Link
          href="/accounts/setup/opening"
          className="text-link text-sm font-medium"
          data-testid="accounts-opening-link"
        >
          {t('openingEdit')}
        </Link>
        {setup.openingVoucherId && (
          <Link
            href={`/accounts/vouchers/${setup.openingVoucherId}`}
            className="text-link text-sm font-medium"
          >
            {t('openingView')}
          </Link>
        )}
      </div>
    </SectionCard>
  );
}

/**
 * Names, in Bangla and (optionally) English, edited in place: its own fields from `initial`, or
 * the caller's (`value` and `onValueChange`: the chart's rename form, review round 2 of #175).
 * `stale`: the row changed since the form's copy was taken (409 STALE): what was typed stays, and
 * `onReload` moves it onto the latest copy. `busy`: a Save or a Reload is under way (both
 * buttons disabled, and a second submit is not sent). `saving`: a Save is under way (Cancel waits
 * for its reply, so a 409 STALE is always shown here; review round 3 of #175).
 */
function NamesEditor({
  idPrefix,
  initial,
  value,
  onValueChange,
  extra,
  stale = false,
  busy = false,
  saving = false,
  onReload,
  onSave,
  onCancel,
}: {
  idPrefix: string;
  initial?: AccountNames;
  value?: NamesText;
  onValueChange?: (names: NamesText) => void;
  extra?: ReactNode;
  stale?: boolean;
  busy?: boolean;
  saving?: boolean;
  onReload?: () => void;
  onSave: (names: AccountNames) => Promise<boolean>;
  onCancel: () => void;
}) {
  const t = useTranslations('accounts.setup');
  const tCommon = useTranslations('accounts.common');
  const [own, setOwn] = useState<NamesText>({
    nameBn: initial?.nameBn ?? '',
    nameEn: initial?.nameEn ?? '',
  });
  const names = value ?? own;
  const setNames = onValueChange ?? setOwn;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !names.nameBn.trim()) return;
    if (await onSave({ nameBn: names.nameBn.trim(), nameEn: names.nameEn.trim() || null })) {
      onCancel();
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 py-2" noValidate>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id={`${idPrefix}-bn`}
          label={t('nameBn')}
          value={names.nameBn}
          onChange={(nameBn) => setNames({ ...names, nameBn })}
          required
        />
        <TextField
          id={`${idPrefix}-en`}
          label={t('nameEn')}
          value={names.nameEn}
          onChange={(nameEn) => setNames({ ...names, nameEn })}
        />
        {extra}
      </div>
      {stale && (
        <Alert data-testid={`${idPrefix}-stale`}>
          <AlertDescription className="text-foreground">{t('staleEdit')}</AlertDescription>
          {onReload && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-1 w-fit"
              disabled={busy}
              onClick={onReload}
            >
              {t('reload')}
            </Button>
          )}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {tCommon('save')}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}

/** The funds: General always; a restricted fund (zakat) never transfers out; close an empty one. */
function Funds({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.setup');
  const tCommon = useTranslations('accounts.common');
  const name = useName();
  const write = useWrite();
  const [editing, setEditing] = useState<string | null>(null);
  const [nameBn, setNameBn] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [restricted, setRestricted] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!nameBn.trim()) return;
    const ok = await write('/accounts/funds', 'POST', {
      nameBn: nameBn.trim(),
      ...(nameEn.trim() ? { nameEn: nameEn.trim() } : {}),
      restricted,
    });
    if (ok) {
      setNameBn('');
      setNameEn('');
      setRestricted(false);
    }
  };
  return (
    <SectionCard id="accounts-funds" title={t('fundsTitle')} hint={t('fundsHint')}>
      <ul className="divide-y rounded-md border" data-testid="setup-funds">
        {setup.funds.map((f) => (
          <li key={f.id} className="flex flex-col px-3 py-2" data-testid="setup-fund">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={f.isActive ? '' : 'text-muted-foreground line-through'}>
                {name(f)}
                {f.isGeneral ? ` · ${t('general')}` : ''}
                {f.restricted ? ` · ${tCommon('restricted')}` : ''}
                {f.donationLinked ? ` · ${t('donationLinked')}` : ''}
                {(f.restricted || f.donationLinked) && f.paysSalaries
                  ? ` · ${t('paysSalaries')}`
                  : ''}
              </span>
              <span className="flex flex-wrap items-center gap-1">
                <Money paisa={f.moneyPaisa} className="me-2 font-semibold" />
                <Button size="sm" variant="ghost" onClick={() => setEditing(f.id)}>
                  {t('rename')}
                </Button>
                {!f.isGeneral && !f.restricted && f.isActive && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void write(`/accounts/funds/${f.id}`, 'PATCH', { restricted: true })
                    }
                  >
                    {t('restrict')}
                  </Button>
                )}
                {(f.restricted || f.donationLinked) && f.isActive && (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`fund-pays-salaries-${f.id}`}
                    aria-pressed={f.paysSalaries}
                    onClick={() =>
                      void write(`/accounts/funds/${f.id}`, 'PATCH', {
                        paysSalaries: !f.paysSalaries,
                      })
                    }
                  >
                    {f.paysSalaries ? t('stopSalaries') : t('paySalaries')}
                  </Button>
                )}
                {!f.isGeneral && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void write(`/accounts/funds/${f.id}`, 'PATCH', { isActive: !f.isActive })
                    }
                  >
                    {f.isActive ? t('close') : t('reopen')}
                  </Button>
                )}
              </span>
            </div>
            {editing === f.id && (
              <NamesEditor
                idPrefix={`fund-${f.id}`}
                initial={f}
                onCancel={() => setEditing(null)}
                onSave={(names) => write(`/accounts/funds/${f.id}`, 'PATCH', names)}
              />
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} className="flex flex-col gap-2" noValidate>
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            id="fund-new-bn"
            label={t('nameBn')}
            value={nameBn}
            onChange={setNameBn}
            required
          />
          <TextField id="fund-new-en" label={t('nameEn')} value={nameEn} onChange={setNameEn} />
        </div>
        <ToggleField
          id="fund-new-restricted"
          checked={restricted}
          onChange={setRestricted}
          label={t('restricted')}
          hint={t('restrictedHint')}
        />
        <Button type="submit" variant="outline" className="w-fit" data-testid="fund-add">
          {t('addFund')}
        </Button>
      </form>
    </SectionCard>
  );
}

/** The chart: accounts by kind and group; add, rename, deactivate a used one, delete an unused one. */
function Chart({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.setup');
  const tKinds = useTranslations('accounts.kinds');
  const name = useName();
  const write = useWrite();
  const { session } = useAuth();
  const queryClient = useQueryClient();
  // The rename form: its names and its base always of one snapshot (lib/accounts-chart.ts).
  const [rename, dispatch] = useReducer(renameReducer<AccountView>, closedRename<AccountView>());
  // Accounts with a write under way (a switch, a delete or a rename's Save): a double click is
  // never a second write from the same copy (STALE about the person's own click; review round 1
  // of #175).
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  // Rows whose "Cash flow" choice was 409 STALE (phase 2 item 7c): the message and Reload stay
  // until Reload or a choice that goes through, so a refused choice is never silent.
  const [cashFlowStale, setCashFlowStale] = useState<ReadonlySet<string>>(() => new Set());
  const markCashFlowStale = (id: string, stale: boolean) =>
    setCashFlowStale((was) => {
      const next = new Set(was);
      if (stale) next.add(id);
      else next.delete(id);
      return next;
    });
  const [code, setCode] = useState('');
  const [nameBn, setNameBn] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [kind, setKind] = useState<AccountKind>('EXPENSE');
  const [groupId, setGroupId] = useState('');
  const [book, setBook] = useState('');
  const [groupName, setGroupName] = useState('');
  const [groupKind, setGroupKind] = useState<AccountKind>('EXPENSE');
  const groupsOf = (k: AccountKind) => setup.groups.filter((g) => g.kind === k);
  /** The default rule's class (P2-7c.4): by the account's kind and its group's system key. */
  const defaultClassOf = (a: AccountView) =>
    defaultCashFlowClass({
      kind: a.kind,
      groupSystemKey: setup.groups.find((g) => g.id === a.groupId)?.systemKey ?? null,
    });

  const addAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !nameBn.trim()) return;
    const ok = await write('/accounts/chart', 'POST', {
      code: code.trim(),
      nameBn: nameBn.trim(),
      ...(nameEn.trim() ? { nameEn: nameEn.trim() } : {}),
      kind,
      ...(groupId ? { groupId } : {}),
      ...(kind === 'ASSET' && book ? { book } : {}),
    });
    if (ok) {
      setCode('');
      setNameBn('');
      setNameEn('');
    }
  };
  const addGroup = async (e: FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    if (await write('/accounts/groups', 'POST', { nameBn: groupName.trim(), kind: groupKind }))
      setGroupName('');
  };

  /** An edit from `base` (the copy shown): only what changed, with its `updatedAt`. */
  const edit = (base: AccountView, form: AccountEditForm, onStale?: () => void) => {
    const body = accountEdit(base, form);
    return body
      ? write(`/accounts/chart/${base.id}`, 'PATCH', body, onStale)
      : Promise.resolve(true);
  };
  /** One write of a row at a time (its buttons disabled meanwhile); a second is not sent (false). */
  const rowWrite = async (id: string, run: () => Promise<boolean>): Promise<boolean> => {
    if (pending.current.has(id)) return false;
    pending.current.add(id);
    setBusy(new Set(pending.current));
    try {
      return await run();
    } finally {
      pending.current.delete(id);
      setBusy(new Set(pending.current));
    }
  };
  /**
   * Reload of the rename form (snapshot `key`): the account as it is now, after the refetch. The
   * reducer takes it only if the form is still on that snapshot, and rebases the names as they are
   * when it lands (typing meanwhile kept) onto it, under a new key (the editor remounts).
   */
  const reload = async (key: number, id: string) => {
    dispatch({ type: 'reloadStart', key });
    await queryClient.invalidateQueries({ queryKey: ['accounts'] });
    const latest = queryClient
      .getQueryData<AccountsSetup>(accountKeys.setup(session?.tenant?.id))
      ?.accounts.find((x) => x.id === id);
    dispatch({ type: 'reloaded', key, latest: latest ?? null });
  };

  const renameEditor = (form: NonNullable<typeof rename.form>) => (
    <NamesEditor
      key={form.key}
      idPrefix={`account-${form.base.id}`}
      value={form.names}
      onValueChange={(names) => dispatch({ type: 'type', key: form.key, names })}
      stale={form.stale}
      busy={form.reloading || busy.has(form.base.id)}
      saving={form.saving}
      onReload={() => void reload(form.key, form.base.id)}
      onCancel={() => dispatch({ type: 'close', key: form.key })}
      onSave={(names) =>
        rowWrite(form.base.id, async () => {
          // The form stays open until the reply (review round 3 of #175).
          dispatch({ type: 'saveStart', key: form.key });
          try {
            return await edit(form.base, names, () => dispatch({ type: 'stale', key: form.key }));
          } finally {
            dispatch({ type: 'saveEnd', key: form.key });
          }
        })
      }
    />
  );

  const row = (a: AccountView) => (
    <li key={a.id} className="flex flex-col px-3 py-2" data-testid="setup-account">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={a.isActive ? '' : 'text-muted-foreground line-through'}>
          <span className="font-mono text-sm">{a.code}</span> · {name(a)}
          {a.book ? ` · ${t(`book.${a.book}`)}` : ''}
          {a.allowOverdraft ? ` · ${t('overdraft')}` : ''}
        </span>
        <span className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            // On the row already open this does nothing: the form stays on its own copy. Nor
            // while a rename's Save waits for its reply.
            disabled={rename.form?.saving ?? false}
            onClick={() => dispatch({ type: 'open', account: a })}
          >
            {t('rename')}
          </Button>
          {a.book === 'BANK' && a.systemKey !== 'MOBILE' && a.isActive && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="account-overdraft"
              disabled={busy.has(a.id)}
              onClick={() =>
                void rowWrite(a.id, () => edit(a, { allowOverdraft: !a.allowOverdraft }))
              }
            >
              {a.allowOverdraft ? t('stopOverdraft') : t('allowOverdraft')}
            </Button>
          )}
          {a.systemKey !== 'OPENING_BALANCE' && a.systemKey !== 'FUND_TRANSFERS' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy.has(a.id)}
              onClick={() => void rowWrite(a.id, () => edit(a, { isActive: !a.isActive }))}
            >
              {a.isActive ? t('deactivate') : t('activate')}
            </Button>
          )}
          {!a.used && !a.systemKey && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy.has(a.id)}
              onClick={() =>
                void rowWrite(a.id, async () => {
                  const deleted = await write(`/accounts/chart/${a.id}`, 'DELETE');
                  if (deleted) dispatch({ type: 'removed', id: a.id });
                  return deleted;
                })
              }
            >
              {t('delete')}
            </Button>
          )}
        </span>
      </div>
      {/* Phase 2 item 7c: where the account's cash movements sit in the cash flow statement. */}
      {cashFlowClassAllowed(a) && (
        <SelectField
          id={`account-${a.id}-cash-flow`}
          label={t('cashFlow')}
          className="max-w-xs"
          value={a.cashFlowClass ?? ''}
          disabled={busy.has(a.id)}
          // Only the class, with the row's updatedAt (#175's version check): 409 STALE says so here.
          onChange={(v) =>
            void rowWrite(a.id, async () => {
              const saved = await edit(a, { cashFlowClass: cashFlowChoice(v) }, () =>
                markCashFlowStale(a.id, true),
              );
              if (saved) markCashFlowStale(a.id, false);
              return saved;
            })
          }
          placeholder={t('cashFlowDefault', {
            name: t(`cashFlowClass.${defaultClassOf(a)}`),
          })}
          options={CASH_FLOW_CLASSES.map((c) => ({ value: c, label: t(`cashFlowClass.${c}`) }))}
        />
      )}
      {cashFlowStale.has(a.id) && (
        <Alert data-testid={`account-${a.id}-cash-flow-stale`} className="my-1 max-w-xl">
          <AlertDescription className="text-foreground">{t('staleCashFlow')}</AlertDescription>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-1 w-fit"
            disabled={busy.has(a.id)}
            onClick={() =>
              void rowWrite(a.id, async () => {
                await queryClient.invalidateQueries({ queryKey: ['accounts'] });
                markCashFlowStale(a.id, false);
                return true;
              })
            }
          >
            {t('reload')}
          </Button>
        </Alert>
      )}
      {rename.form?.base.id === a.id && renameEditor(rename.form)}
    </li>
  );

  return (
    <SectionCard id="accounts-chart" title={t('chartTitle')} hint={t('chartHint')}>
      {ACCOUNT_KINDS.map((k) => {
        const accounts = setup.accounts.filter((a) => a.kind === k);
        if (accounts.length === 0) return null;
        const groups = groupsOf(k);
        const loose = accounts.filter((a) => !a.groupId);
        return (
          <section key={k} className="flex flex-col gap-2" aria-labelledby={`chart-${k}`}>
            <h3 id={`chart-${k}`} className="font-semibold">
              {tKinds(k)}
            </h3>
            {groups.map((g) => {
              const inGroup = accounts.filter((a) => a.groupId === g.id);
              return (
                <div key={g.id} className="flex flex-col gap-1">
                  <p className="text-muted-foreground flex items-center justify-between gap-2 text-sm font-medium">
                    {name(g)}
                    {inGroup.length === 0 && !g.systemKey && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void write(`/accounts/groups/${g.id}`, 'DELETE')}
                      >
                        {t('delete')}
                      </Button>
                    )}
                  </p>
                  {inGroup.length > 0 && (
                    <ul className="divide-y rounded-md border">{inGroup.map(row)}</ul>
                  )}
                </div>
              );
            })}
            {loose.length > 0 && <ul className="divide-y rounded-md border">{loose.map(row)}</ul>}
          </section>
        );
      })}

      <form
        onSubmit={(e) => void addAccount(e)}
        className="flex flex-col gap-2 border-t pt-3"
        noValidate
      >
        <p className="font-medium">{t('addAccount')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            id="account-new-code"
            label={t('code')}
            hint={t('codeHint')}
            value={code}
            onChange={setCode}
            required
          />
          <SelectField
            id="account-new-kind"
            label={t('kind')}
            value={kind}
            onChange={(v) => {
              setKind(v as AccountKind);
              setGroupId('');
            }}
            options={ACCOUNT_KINDS.map((k) => ({ value: k, label: tKinds(k) }))}
          />
          <TextField
            id="account-new-bn"
            label={t('nameBn')}
            value={nameBn}
            onChange={setNameBn}
            required
          />
          <TextField id="account-new-en" label={t('nameEn')} value={nameEn} onChange={setNameEn} />
          <SelectField
            id="account-new-group"
            label={t('group')}
            value={groupId}
            onChange={setGroupId}
            placeholder={t('noGroup')}
            options={groupsOf(kind).map((g) => ({ value: g.id, label: name(g) }))}
          />
          {kind === 'ASSET' && (
            <SelectField
              id="account-new-book"
              label={t('bookLabel')}
              value={book}
              onChange={setBook}
              placeholder={t('notABook')}
              options={[
                { value: 'CASH', label: t('book.CASH') },
                { value: 'BANK', label: t('book.BANK') },
              ]}
            />
          )}
        </div>
        <Button type="submit" variant="outline" className="w-fit" data-testid="account-add">
          {t('addAccount')}
        </Button>
      </form>

      <form
        onSubmit={(e) => void addGroup(e)}
        className="flex flex-col gap-2 border-t pt-3"
        noValidate
      >
        <p className="font-medium">{t('addGroup')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <TextField
            id="group-new-bn"
            label={t('nameBn')}
            value={groupName}
            onChange={setGroupName}
            required
          />
          <SelectField
            id="group-new-kind"
            label={t('kind')}
            value={groupKind}
            onChange={(v) => setGroupKind(v as AccountKind)}
            options={ACCOUNT_KINDS.map((k) => ({ value: k, label: tKinds(k) }))}
          />
        </div>
        <Button type="submit" variant="outline" className="w-fit">
          {t('addGroup')}
        </Button>
      </form>
    </SectionCard>
  );
}
