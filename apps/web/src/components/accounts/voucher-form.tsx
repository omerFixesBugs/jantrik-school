'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  SYSTEM_ACCOUNTS,
  VOUCHER_TYPES,
  checkVoucher,
  formatTaka,
  voucherTotals,
  type AccountsSetup,
  type LineDraft,
  type VoucherSide,
  type VoucherType,
  type VoucherView,
} from '@jantrik/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { MoneyField } from '@/components/fees/money-field';
import { SectionCard, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { SegmentedControl } from '@/components/kit/segmented-control';
import { Button } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';
import { LockNote, useAccountLabel, useAccountsError, useName } from './kit';

interface LineState {
  key: string;
  accountId: string;
  fundId: string;
  side: VoucherSide;
  amount: number | null;
  note: string;
}

const HIDDEN_KEYS: string[] = [SYSTEM_ACCOUNTS.openingBalance, SYSTEM_ACCOUNTS.fundTransfers];

const emptyLine = (side: VoucherSide, fundId: string, accountId = ''): LineState => ({
  key: randomId(),
  accountId,
  fundId,
  side,
  amount: null,
  note: '',
});

/**
 * A voucher by hand. A receipt, a payment or a contra is two fields of accounts, a fund and an
 * amount (the lines follow from the type); "several lines" (and every journal) shows each line:
 * account, fund, debit or credit, amount. The shared rules check it before it is sent (each fund
 * balances, the type's rule), so the API's refusal is rare; its words are the same.
 */
export function VoucherForm({
  setup,
  initialType,
}: {
  setup: AccountsSetup;
  initialType: VoucherType;
}) {
  const t = useTranslations('accounts.voucher');
  const tCommon = useTranslations('accounts.common');
  const tErrors = useTranslations('accounts.errors');
  const tTypes = useTranslations('accounts.types');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = useAccountsError();
  const label = useAccountLabel();
  const name = useName();

  const general = setup.funds.find((f) => f.isGeneral)?.id ?? '';
  const cash = setup.accounts.find((a) => a.systemKey === SYSTEM_ACCOUNTS.cash)?.id ?? '';
  const [type, setType] = useState<VoucherType>(initialType);
  const [several, setSeveral] = useState(initialType === 'JOURNAL');
  const [date, setDate] = useState(setup.today);
  const [narration, setNarration] = useState('');
  // The simple form's fields.
  const [book, setBook] = useState(cash);
  const [other, setOther] = useState('');
  const [fund, setFund] = useState(general);
  const [amount, setAmount] = useState<number | null>(null);
  // The lines (several lines, or a journal).
  const [lines, setLines] = useState<LineState[]>([
    emptyLine('DEBIT', general),
    emptyLine('CREDIT', general),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);

  const active = setup.accounts.filter(
    (a) => a.isActive && !HIDDEN_KEYS.includes(a.systemKey ?? ''),
  );
  const books = active.filter((a) => a.book);
  const others = active.filter((a) => !a.book);
  const funds = setup.funds.filter((f) => f.isActive);
  const accountOptions = (list: typeof active) =>
    list.map((a) => ({ value: a.id, label: label(a) }));
  const fundOptions = funds.map((f) => ({
    value: f.id,
    label: `${name(f)} · ${formatTaka(f.moneyPaisa, locale)}`,
  }));
  const simple = !several && type !== 'JOURNAL';

  const draft = (): LineDraft[] => {
    if (!simple) {
      return lines.map((l) => ({
        accountId: l.accountId,
        fundId: l.fundId,
        side: l.side,
        amountPaisa: l.amount ?? 0,
      }));
    }
    const paisa = amount ?? 0;
    // A receipt: money into the book; a payment: out of it; a contra: from one book to another.
    const debit = type === 'RECEIPT' ? book : other;
    const credit = type === 'RECEIPT' ? other : book;
    return [
      { accountId: debit, fundId: fund, side: 'DEBIT', amountPaisa: paisa },
      { accountId: credit, fundId: fund, side: 'CREDIT', amountPaisa: paisa },
    ];
  };

  const rules = new Map(
    setup.accounts.map((a) => [
      a.id,
      { id: a.id, kind: a.kind, book: a.book, systemKey: a.systemKey, isActive: a.isActive },
    ]),
  );
  const current = draft();
  const totals = voucherTotals(current);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const body = current.map((l, i) => ({
      ...l,
      ...(!simple && lines[i]!.note.trim() ? { note: lines[i]!.note.trim() } : {}),
    }));
    if (!narration.trim() || body.some((l) => !l.accountId || !l.fundId || l.amountPaisa <= 0)) {
      setError(tCommon('required'));
      return;
    }
    const check = checkVoucher({ type, lines: body, accounts: rules });
    if (!check.ok) {
      setError(tErrors(check.problem, { balance: '', fund: '', date: '' }));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const v = await client.api<VoucherView>('/accounts/vouchers', {
        method: 'POST',
        json: {
          type,
          date,
          narration: narration.trim(),
          lines: body,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      await queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.success(t('saved', { number: v.number }));
      router.push(`/accounts/vouchers/${v.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      if (err instanceof ApiError && err.status === 400) setError(tCommon('required'));
      else setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  const setLine = (key: string, patch: Partial<LineState>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex max-w-3xl flex-col gap-(--gap)"
      noValidate
    >
      <SectionCard id="voucher-head" title={t('title')}>
        <div className="-mx-1 max-w-full overflow-x-auto px-1 py-0.5">
          <SegmentedControl
            label={t('type')}
            value={type}
            onChange={(v) => {
              setType(v);
              setOther('');
              if (v === 'JOURNAL') setSeveral(true);
            }}
            options={VOUCHER_TYPES.map((v) => ({ value: v, label: tTypes(v) }))}
            testId="voucher-type"
          />
        </div>
        <p className="text-muted-foreground text-sm">{t(`typeHint.${type}`)}</p>
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <TextField
            id="voucher-date"
            type="date"
            label={t('date')}
            value={date}
            max={setup.today}
            min={setup.settings?.booksStartDate}
            onChange={setDate}
            required
          />
        </div>
        <LockNote settings={setup.settings} />
        <TextField
          id="voucher-narration"
          label={t('narration')}
          hint={t('narrationHint')}
          value={narration}
          onChange={setNarration}
          required
        />
        {type !== 'JOURNAL' && (
          <ToggleField
            id="voucher-several"
            checked={several}
            onChange={setSeveral}
            label={t('several')}
            hint={t('severalHint')}
          />
        )}
      </SectionCard>

      {simple ? (
        <SectionCard id="voucher-simple" title={t('money')}>
          <div className="grid gap-(--gap) sm:grid-cols-2">
            <SelectField
              id="voucher-book"
              label={type === 'RECEIPT' ? t('into') : t('from')}
              value={book}
              onChange={setBook}
              placeholder="—"
              options={accountOptions(books)}
              required
            />
            <SelectField
              id="voucher-other"
              label={
                type === 'RECEIPT' ? t('receivedFor') : type === 'PAYMENT' ? t('paidFor') : t('to')
              }
              value={other}
              onChange={setOther}
              placeholder="—"
              options={accountOptions(
                type === 'CONTRA' ? books.filter((a) => a.id !== book) : others,
              )}
              required
            />
            <SelectField
              id="voucher-fund"
              label={t('fund')}
              value={fund}
              onChange={setFund}
              placeholder="—"
              options={fundOptions}
              required
            />
            <MoneyField
              id="voucher-amount"
              label={t('amount')}
              valuePaisa={amount}
              onChange={setAmount}
              required
              testId="voucher-amount"
            />
          </div>
        </SectionCard>
      ) : (
        <SectionCard
          id="voucher-lines"
          title={t('lines')}
          hint={t('linesHint')}
          actions={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLines((ls) => [...ls, emptyLine('DEBIT', general)])}
              disabled={lines.length >= 50}
              data-testid="voucher-add-line"
            >
              <PlusIcon aria-hidden />
              {t('addLine')}
            </Button>
          }
        >
          <ol className="flex flex-col gap-3">
            {lines.map((l, i) => (
              <li key={l.key} className="rounded-md border p-3" data-testid="voucher-line">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{t('lineNo', { n: i + 1 })}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                    disabled={lines.length <= 2}
                    aria-label={t('removeLine', { n: i + 1 })}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
                <div className="grid gap-(--gap) sm:grid-cols-2">
                  <SelectField
                    id={`line-${l.key}-account`}
                    label={t('account')}
                    value={l.accountId}
                    onChange={(v) => setLine(l.key, { accountId: v })}
                    placeholder="—"
                    options={accountOptions(active)}
                    required
                  />
                  <SelectField
                    id={`line-${l.key}-fund`}
                    label={t('fund')}
                    value={l.fundId}
                    onChange={(v) => setLine(l.key, { fundId: v })}
                    placeholder="—"
                    options={fundOptions}
                    required
                  />
                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium" aria-hidden>
                      {t('side')}
                    </span>
                    <SegmentedControl
                      label={t('side')}
                      value={l.side}
                      onChange={(v) => setLine(l.key, { side: v })}
                      options={[
                        { value: 'DEBIT', label: t('debit') },
                        { value: 'CREDIT', label: t('credit') },
                      ]}
                    />
                  </div>
                  <MoneyField
                    id={`line-${l.key}-amount`}
                    label={t('amount')}
                    valuePaisa={l.amount}
                    onChange={(v) => setLine(l.key, { amount: v })}
                    required
                  />
                  <TextField
                    id={`line-${l.key}-note`}
                    label={t('note')}
                    value={l.note}
                    onChange={(v) => setLine(l.key, { note: v })}
                    className="sm:col-span-2"
                  />
                </div>
              </li>
            ))}
          </ol>
          <dl className="grid gap-2 text-sm sm:grid-cols-3" data-testid="voucher-totals">
            <div>
              <dt className="text-muted-foreground">{t('debits')}</dt>
              <dd className="font-semibold tabular-nums">
                {formatTaka(totals.debitPaisa, locale)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('credits')}</dt>
              <dd className="font-semibold tabular-nums">
                {formatTaka(totals.creditPaisa, locale)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t('difference')}</dt>
              <dd
                className={`font-semibold tabular-nums ${totals.debitPaisa !== totals.creditPaisa ? 'text-destructive' : ''}`}
              >
                {formatTaka(Math.abs(totals.debitPaisa - totals.creditPaisa), locale)}
              </dd>
            </div>
          </dl>
        </SectionCard>
      )}

      {error && (
        <p className="text-destructive" role="alert" data-testid="voucher-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="voucher-submit">
        {saving ? tCommon('saving') : t('submit')}
      </Button>
    </form>
  );
}
