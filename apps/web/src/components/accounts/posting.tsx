'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_PAYROLL_ACCOUNTS,
  POSTING_METHODS,
  formatDate,
  originalSource as originalSourceOf,
  formatTaka,
  type AccountView,
  type AccountsSetup,
  type DonationFundMapView,
  type FeeHeadMapView,
  type PayrollMapKind,
  type PostingMapInput,
  type PostingMapsView,
  type PostingRunView,
  type PostingStatusView,
} from '@jantrik/shared';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { SectionCard, SelectField } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { accountKeys, useAccountLabel, useAccountsError, useAccountsRoles, useName } from './kit';

const mapsKey = (tenant: string | undefined) => ['accounts', 'posting-maps', tenant] as const;

/**
 * What of the fees' and the donations' money is not in the books yet (build program item 3b):
 * events waiting for a run (counted up to 1 000: "more than 1 000"), and held ones with the
 * reason; "Post now" runs it (and tries the held ones again). Shown above the overview and every
 * report, and on paper as a note (the report says when money waits). On the
 * overview and a report (`fromReport`) it shows the status that came with the page's own answer
 * (posted first), never a read of its own that could be older; then a note of the last 30 days'
 * voids of money from before the books' start (posted from today's maps; on screen only).
 */
export function PostingBanner({ fromReport = false }: { fromReport?: boolean }) {
  const t = useTranslations('accounts.posting');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const { manages } = useAccountsRoles();
  const describe = useAccountsError();
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: accountKeys.postings(session?.tenant?.id),
    queryFn: () => client.api<PostingStatusView>('/accounts/postings'),
    enabled: !fromReport,
  });
  const sync = useMutation({
    mutationFn: () => client.api<PostingRunView>('/accounts/postings/sync', { method: 'POST' }),
    onSuccess: async (run) => {
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(t('ran', { posted: run.posted, held: run.heldCount }));
    },
    onError: (error) => toast.error(describe(error)),
  });
  const s = status.data;
  if (!s) return null;
  const preStart = s.preStartVoids ?? [];
  const note =
    preStart.length > 0 ? (
      <div
        className="text-muted-foreground flex flex-col gap-1 text-sm print:hidden"
        data-testid="posting-pre-start"
      >
        <p>{t('preStartVoids')}</p>
        <ul className="flex flex-col gap-0.5">
          {preStart.map((v) => (
            <li key={v.sourceKey}>
              {t('preStartVoid', {
                source: t(`sources.${originalSourceOf(v.source)}`),
                original: formatDate(v.originalDay, locale),
                day: formatDate(v.eventDay, locale),
                amount: formatTaka(v.amountPaisa, locale),
              })}
            </li>
          ))}
        </ul>
      </div>
    ) : null;
  if (s.waiting === 0 && s.heldCount === 0) return note;
  return (
    <>
      <div
        role="status"
        className="border-warning/40 bg-warning-soft rounded-card flex flex-col gap-2 border px-4 py-3 text-sm print:border-0 print:bg-transparent print:px-0"
        data-testid="posting-banner"
      >
        {s.waiting > 0 && (
          <p className="font-medium">
            {s.waitingMore
              ? t('waitingMore', { count: s.waiting })
              : t('waiting', { count: s.waiting })}
          </p>
        )}
        {s.heldCount > 0 && <p className="font-medium">{t('held', { count: s.heldCount })}</p>}
        {s.held.length > 0 && (
          <ul className="flex flex-col gap-1" data-testid="posting-held">
            {s.held.map((h) => (
              <li key={h.sourceKey}>
                {t(`sources.${h.source}`)} · {formatDate(h.eventDay, locale)} ·{' '}
                {formatTaka(h.amountPaisa, locale)} — {t(`reasons.${h.reason}`)}
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <Button
            size="sm"
            variant="outline"
            disabled={sync.isPending}
            onClick={() => sync.mutate()}
            data-testid="posting-sync"
          >
            {sync.isPending ? t('posting') : t('postNow')}
          </Button>
          {manages && s.held.some((h) => h.reason === 'MAPPING') && (
            <Link href="/accounts/setup#accounts-posting" className="underline">
              {t('toMaps')}
            </Link>
          )}
        </div>
      </div>
      {note}
    </>
  );
}

/** Setup (OWNER/ADMIN): where each method's, fee head's and donation fund's money goes. */
export function PostingMaps({ setup }: { setup: AccountsSetup }) {
  const t = useTranslations('accounts.posting');
  const { client, session } = useAuth();
  const describe = useAccountsError();
  const queryClient = useQueryClient();
  const name = useName();
  const label = useAccountLabel();
  const maps = useQuery({
    queryKey: mapsKey(session?.tenant?.id),
    queryFn: () => client.api<PostingMapsView>('/accounts/postings/maps'),
  });
  const [saving, setSaving] = useState<string | null>(null);
  const save = async (key: string, json: PostingMapInput) => {
    setSaving(key);
    try {
      await client.api('/accounts/postings/maps', { method: 'PUT', json });
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(t('saved'));
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setSaving(null);
    }
  };

  const open = (pred: (a: AccountView) => boolean) =>
    setup.accounts
      .filter((a) => a.isActive && pred(a))
      .map((a) => ({ value: a.id, label: label(a) }));
  const books = open((a) => a.book !== null);
  const income = open((a) => a.kind === 'INCOME');
  const expense = open((a) => a.kind === 'EXPENSE');
  const funds = setup.funds.filter((f) => f.isActive).map((f) => ({ value: f.id, label: name(f) }));

  return (
    <SectionCard id="accounts-posting" title={t('mapsTitle')} hint={t('mapsHint')}>
      {maps.isPending && <Skeleton className="h-40 w-full" aria-busy="true" />}
      {maps.isError && <p className="text-destructive text-sm">{describe(maps.error)}</p>}
      {maps.data && (
        <div className="flex flex-col gap-6" data-testid="posting-maps">
          <div className="flex flex-col gap-3">
            <h4 className="font-medium">{t('methods')}</h4>
            <div className="grid gap-3 sm:grid-cols-2">
              {POSTING_METHODS.map((method) => {
                const m = maps.data.methods.find((x) => x.method === method)!;
                return (
                  <SelectField
                    key={method}
                    id={`posting-method-${method}`}
                    label={t(`methodNames.${method}`)}
                    value={m.accountId}
                    disabled={saving !== null}
                    options={books}
                    onChange={(accountId) =>
                      void save(`method-${method}`, { kind: 'METHOD', method, accountId })
                    }
                  />
                );
              })}
            </div>
          </div>

          <IncomeRow
            id="posting-fines"
            title={t('fines')}
            accountId={maps.data.fines.accountId}
            fundId={maps.data.fines.fundId}
            income={income}
            funds={funds}
            disabled={saving !== null}
            onSave={(accountId, fundId) => save('fines', { kind: 'FEE_FINES', accountId, fundId })}
          />

          {maps.data.feeHeads.length > 0 && (
            <div className="flex flex-col gap-3">
              <h4 className="font-medium">{t('feeHeads')}</h4>
              {maps.data.feeHeads.map((h: FeeHeadMapView) => (
                <IncomeRow
                  key={h.feeHeadId}
                  id={`posting-head-${h.feeHeadId}`}
                  title={name(h)}
                  accountId={h.accountId}
                  fundId={h.fundId}
                  income={income}
                  funds={funds}
                  disabled={saving !== null}
                  onSave={(accountId, fundId) =>
                    save(h.feeHeadId, {
                      kind: 'FEE_HEAD',
                      feeHeadId: h.feeHeadId,
                      accountId,
                      fundId,
                    })
                  }
                />
              ))}
            </div>
          )}

          {maps.data.donationFunds.length > 0 && (
            <div className="flex flex-col gap-3">
              <h4 className="font-medium">{t('donationFunds')}</h4>
              {maps.data.donationFunds.map((f) => (
                <DonationRow
                  key={f.donationFundId}
                  map={f}
                  income={income}
                  expense={expense}
                  funds={setup.funds
                    .filter((x) => x.isActive && (!f.restricted || x.restricted))
                    .map((x) => ({ value: x.id, label: name(x) }))}
                  fundName={(id) => {
                    const x = setup.funds.find((y) => y.id === id);
                    return x ? name(x) : '';
                  }}
                  disabled={saving !== null}
                  onSave={(json) => save(f.donationFundId, json)}
                />
              ))}
            </div>
          )}

          {maps.data.payroll.components.length > 0 && (
            <PayrollMaps
              map={maps.data.payroll}
              setup={setup}
              disabled={saving !== null}
              onSave={save}
            />
          )}
        </div>
      )}
    </SectionCard>
  );
}

/** The two accounts 4c added to the default chart: missing from books started before (create or pick). */
const CREATABLE: Partial<Record<PayrollMapKind, keyof typeof DEFAULT_PAYROLL_ACCOUNTS>> = {
  PAYROLL_PAYABLE: 'SALARIES_PAYABLE',
  PAYROLL_DEDUCTIONS: 'SALARY_DEDUCTIONS',
};

/**
 * Payroll's maps (4c): its payable, staff advances and deductions accounts (each created from the
 * default chart when the books have none, or picked), and each earning's expense account.
 */
function PayrollMaps(props: {
  map: PostingMapsView['payroll'];
  setup: AccountsSetup;
  disabled: boolean;
  onSave: (key: string, json: PostingMapInput) => Promise<void>;
}) {
  const t = useTranslations('accounts.posting');
  const name = useName();
  const label = useAccountLabel();
  const describe = useAccountsError();
  const { client } = useAuth();
  const [creating, setCreating] = useState(false);
  const open = (pred: (a: AccountView) => boolean) =>
    props.setup.accounts
      .filter((a) => a.isActive && pred(a))
      .map((a) => ({ value: a.id, label: label(a) }));
  const fits: Record<PayrollMapKind, Options> = {
    PAYROLL_PAYABLE: open((a) => a.kind === 'LIABILITY'),
    PAYROLL_ADVANCES: open((a) => a.kind === 'ASSET' && a.book === null),
    PAYROLL_DEDUCTIONS: open((a) => a.kind === 'INCOME' || a.kind === 'LIABILITY'),
  };
  const expense = open((a) => a.kind === 'EXPENSE');
  const disabled = props.disabled || creating;
  const create = async (kind: PayrollMapKind) => {
    const d = DEFAULT_PAYROLL_ACCOUNTS[CREATABLE[kind]!];
    setCreating(true);
    try {
      const group = props.setup.groups.find((g) => g.systemKey === d.group);
      const setup = await client.api<AccountsSetup>('/accounts/chart', {
        method: 'POST',
        json: {
          code: d.code,
          nameBn: d.nameBn,
          nameEn: d.nameEn,
          kind: d.kind,
          groupId: group?.id ?? null,
        },
      });
      const made = setup.accounts.find((a) => a.code === d.code);
      if (made) await props.onSave(kind, { kind, accountId: made.id });
    } catch (error) {
      toast.error(describe(error));
    } finally {
      setCreating(false);
    }
  };
  return (
    <div className="flex flex-col gap-3" data-testid="posting-payroll">
      <h4 className="font-medium">{t('payroll')}</h4>
      <p className="text-muted-foreground text-sm">{t('payrollHint')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {props.map.accounts.map((a) => (
          <div key={a.kind} className="flex flex-col gap-2">
            <SelectField
              id={`posting-${a.kind}`}
              label={t(`payrollKinds.${a.kind}`)}
              value={a.accountId ?? ''}
              placeholder={t('chooseAccount')}
              disabled={disabled}
              options={fits[a.kind]}
              onChange={(accountId) =>
                accountId !== '' && void props.onSave(a.kind, { kind: a.kind, accountId })
              }
            />
            {a.accountId === null && CREATABLE[a.kind] && (
              <Button
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled}
                data-testid={`posting-create-${a.kind}`}
                onClick={() => void create(a.kind)}
              >
                {t('createAccount', {
                  code: DEFAULT_PAYROLL_ACCOUNTS[CREATABLE[a.kind]!].code,
                  name: name(DEFAULT_PAYROLL_ACCOUNTS[CREATABLE[a.kind]!]),
                })}
              </Button>
            )}
          </div>
        ))}
      </div>
      <h5 className="text-sm font-medium">{t('payrollComponents')}</h5>
      <div className="grid gap-3 sm:grid-cols-2">
        {props.map.components.map((c) => (
          <SelectField
            key={c.componentId}
            id={`posting-component-${c.componentId}`}
            label={name(c)}
            value={c.accountId ?? ''}
            placeholder={t('chooseAccount')}
            disabled={disabled}
            options={expense}
            onChange={(accountId) =>
              accountId !== '' &&
              void props.onSave(c.componentId, {
                kind: 'PAYROLL_COMPONENT',
                componentId: c.componentId,
                accountId,
              })
            }
          />
        ))}
      </div>
    </div>
  );
}

type Options = { value: string; label: string }[];

function IncomeRow(props: {
  id: string;
  title: string;
  accountId: string;
  fundId: string;
  income: Options;
  funds: Options;
  disabled: boolean;
  onSave: (accountId: string, fundId: string) => Promise<void>;
}) {
  const t = useTranslations('accounts.posting');
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2" data-testid={props.id}>
      <legend className="mb-1 text-sm font-medium">{props.title}</legend>
      <SelectField
        id={`${props.id}-account`}
        label={t('incomeAccount')}
        value={props.accountId}
        disabled={props.disabled}
        options={props.income}
        onChange={(v) => void props.onSave(v, props.fundId)}
      />
      <SelectField
        id={`${props.id}-fund`}
        label={t('fund')}
        value={props.fundId}
        disabled={props.disabled}
        options={props.funds}
        onChange={(v) => void props.onSave(props.accountId, v)}
      />
    </fieldset>
  );
}

function DonationRow(props: {
  map: DonationFundMapView;
  income: Options;
  expense: Options;
  funds: Options;
  fundName: (id: string) => string;
  disabled: boolean;
  onSave: (json: PostingMapInput) => Promise<void>;
}) {
  const t = useTranslations('accounts.posting');
  const name = useName();
  const f = props.map;
  const id = `posting-fund-${f.donationFundId}`;
  const [fundId, setFundId] = useState('');
  const save = (next: { accountId?: string; payoutAccountId?: string; fundId?: string }) =>
    props.onSave({
      kind: 'DONATION_FUND',
      donationFundId: f.donationFundId,
      accountId: next.accountId ?? f.accountId,
      payoutAccountId: next.payoutAccountId ?? f.payoutAccountId,
      ...(f.fundId ? {} : next.fundId ? { fundId: next.fundId } : {}),
    });
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2" data-testid={id}>
      <legend className="mb-1 text-sm font-medium">{name(f)}</legend>
      <SelectField
        id={`${id}-account`}
        label={t('incomeAccount')}
        value={f.accountId}
        disabled={props.disabled || !f.fundId}
        options={props.income}
        onChange={(v) => void save({ accountId: v })}
      />
      <SelectField
        id={`${id}-payout`}
        label={t('payoutAccount')}
        value={f.payoutAccountId}
        disabled={props.disabled || !f.fundId}
        options={props.expense}
        onChange={(v) => void save({ payoutAccountId: v })}
      />
      {f.fundId ? (
        <p className="text-muted-foreground text-sm sm:col-span-2">
          {t('linked', { fund: props.fundName(f.fundId) })}
        </p>
      ) : (
        <div className="flex flex-col gap-2 sm:col-span-2">
          <p className="text-muted-foreground text-sm">{t('notLinked')}</p>
          <div className="flex flex-wrap items-end gap-2">
            <SelectField
              id={`${id}-fund`}
              label={t('fund')}
              value={fundId}
              placeholder={t('chooseFund')}
              disabled={props.disabled}
              options={props.funds}
              onChange={setFundId}
            />
            <Button
              size="sm"
              disabled={props.disabled || !fundId}
              onClick={() => void save({ fundId })}
            >
              {t('link')}
            </Button>
          </div>
        </div>
      )}
    </fieldset>
  );
}
