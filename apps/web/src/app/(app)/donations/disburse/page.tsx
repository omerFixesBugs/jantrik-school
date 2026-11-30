'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatTaka,
  type DonationFundsResponse,
  type FundDisbursementView,
  type StudentsPage,
} from '@jantrik/shared';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import {
  DonationsTabs,
  RestrictedBadge,
  donationKeys,
  useDonationError,
  useFundName,
} from '@/components/donations/kit';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { ContextGate } from '@/components/page-gate';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError, NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { pick } from '@/lib/fees';
import { canSee, navItem } from '@/lib/navigation';
import { randomId } from '@/lib/uuid';

/** OWNER/ADMIN only (MD-15); the API refuses anyone else too. */
export default function DisbursePage() {
  return (
    <ContextGate
      allow={(ctx) =>
        canSee(navItem('donations'), ctx) &&
        (ctx.roles.includes('OWNER') || ctx.roles.includes('ADMIN'))
      }
    >
      <div className="flex flex-col gap-(--section-gap)">
        <DonationsTabs />
        <Suspense>
          <DisburseForm />
        </Suspense>
      </div>
    </ContextGate>
  );
}

type Beneficiary = 'student' | 'name' | 'none';

/**
 * Pay out of a fund: amount, purpose and who received it. A restricted fund (zakat, lillah)
 * pays a named person only (MD-12); no fund pays more than it holds (MD-13).
 */
function DisburseForm() {
  const t = useTranslations('donations.disburse');
  const tCommon = useTranslations('donations.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const describe = useDonationError();
  const name = useFundName();
  const funds = useQuery({
    queryKey: donationKeys.funds(tenantId),
    queryFn: () => client.api<DonationFundsResponse>('/donations/funds'),
  });
  const [fundId, setFundId] = useState(params.get('fund') ?? '');
  const [amount, setAmount] = useState<number | null>(null);
  const [purpose, setPurpose] = useState('');
  const [who, setWho] = useState<Beneficiary>('student');
  const [q, setQ] = useState('');
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [beneficiaryName, setBeneficiaryName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef<string | null>(null);
  const term = q.trim();
  const students = useQuery({
    queryKey: ['donations', 'students', tenantId, term],
    queryFn: () =>
      client.api<StudentsPage>(`/students?q=${encodeURIComponent(term)}&pageSize=8&status=ACTIVE`),
    enabled: who === 'student' && !student && term.length >= 2,
  });

  if (funds.isPending) return <Skeleton className="h-96 w-full max-w-xl" />;
  if (funds.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(funds.error)}`}
        onRetry={() => void funds.refetch()}
      />
    );
  }
  const open = funds.data.funds.filter((f) => f.isActive);
  const fund = open.find((f) => f.id === fundId);
  const options = (
    fund?.restricted ? ['student', 'name'] : ['student', 'name', 'none']
  ) as Beneficiary[];
  const choice: Beneficiary = options.includes(who) ? who : 'student';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!fund || amount === null || amount <= 0 || purpose.trim() === '') {
      setError(tCommon('required'));
      return;
    }
    if (choice === 'student' && !student) {
      setError(t('restrictedNeedsName'));
      return;
    }
    if (choice === 'name' && beneficiaryName.trim() === '') {
      setError(t('restrictedNeedsName'));
      return;
    }
    requestId.current ??= randomId();
    setSaving(true);
    try {
      const row = await client.api<FundDisbursementView>('/donations/disbursements', {
        method: 'POST',
        json: {
          fundId: fund.id,
          amountPaisa: amount,
          purpose,
          studentId: choice === 'student' ? student!.id : null,
          beneficiaryName: choice === 'name' ? beneficiaryName : null,
          note,
          clientRequestId: requestId.current,
        },
      });
      requestId.current = null;
      await queryClient.invalidateQueries({ queryKey: ['donations'] });
      toast.success(t('done', { amount: formatTaka(row.amountPaisa, locale), fund: name(fund) }));
      router.push(`/donations/funds/${fund.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      if (err instanceof ApiError && err.status === 400) setError(tCommon('required'));
      else setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex max-w-xl flex-col gap-(--gap)"
      noValidate
    >
      <SectionCard id="donation-disburse" title={t('title')}>
        <SelectField
          id="disburse-fund"
          label={t('fund')}
          value={fundId}
          onChange={setFundId}
          placeholder="—"
          options={open.map((f) => ({
            value: f.id,
            label: `${name(f)} · ${formatTaka(f.balancePaisa, locale)}`,
          }))}
          required
        />
        {fund?.restricted && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <RestrictedBadge />
            <span className="text-muted-foreground">{t('restrictedNeedsName')}</span>
          </p>
        )}
        <MoneyField
          id="disburse-amount"
          label={t('amount')}
          valuePaisa={amount}
          onChange={setAmount}
          required
        />
        <TextField
          id="disburse-purpose"
          label={t('purpose')}
          hint={t('purposeHint')}
          value={purpose}
          onChange={setPurpose}
          required
        />
      </SectionCard>

      <SectionCard id="donation-beneficiary" title={t('beneficiary')}>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('beneficiary')}>
          {options.map((o) => (
            <ChoiceChip
              key={o}
              type="radio"
              name="beneficiary"
              checked={choice === o}
              onChange={() => setWho(o)}
            >
              {t(o)}
            </ChoiceChip>
          ))}
        </div>
        {choice === 'student' &&
          (student ? (
            <p className="flex flex-wrap items-center gap-2">
              {t('chosenStudent', { name: student.name })}
              <Button type="button" size="sm" variant="ghost" onClick={() => setStudent(null)}>
                {tCommon('back')}
              </Button>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <TextField
                id="disburse-student"
                label={t('studentSearch')}
                value={q}
                onChange={setQ}
                autoComplete="off"
              />
              {students.data && students.data.items.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {students.data.items.map((s) => {
                    const label = pick(locale, s) || s.studentCode;
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          className="hover:bg-muted flex min-h-(--control-h) w-full flex-col items-start px-3 py-2 text-start"
                          onClick={() => setStudent({ id: s.id, name: label })}
                        >
                          <span className="font-medium">{label}</span>
                          <span className="text-muted-foreground font-mono text-sm">
                            {s.studentCode}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        {choice === 'name' && (
          <TextField
            id="disburse-name"
            label={t('beneficiaryName')}
            value={beneficiaryName}
            onChange={setBeneficiaryName}
            required
          />
        )}
        <TextField id="disburse-note" label={t('note')} value={note} onChange={setNote} />
      </SectionCard>

      {error && (
        <p className="text-destructive" role="alert" data-testid="disburse-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={saving} data-testid="disburse-submit">
        {saving ? tCommon('saving') : t('submit')}
      </Button>
    </form>
  );
}
