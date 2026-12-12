'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  addMonths,
  type PayrollAdvanceDetail,
  type PayrollAdvanceView,
  type PayrollEmployeeView,
  type PayrollPayoutMethod,
} from '@jantrik/shared';
import { ChevronRightIcon, HandCoinsIcon, PlusIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SelectField, TextField, ToggleField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  AdvanceStatusPill,
  Money,
  PayrollTabs,
  payrollKeys,
  useMonth,
  usePayrollError,
  usePayrollRoles,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { ReferenceField } from '@/components/payroll/payouts';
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
import { NetworkError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { randomId } from '@/lib/uuid';

export default function PayrollAdvancesPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Advances />
      </div>
    </PageGate>
  );
}

/**
 * Advances and loans (PY-20): interest-free, recovered from monthly pay (an instalment, never
 * more than what is left, capped by the net) or repaid in cash. The OWNER or an ADMIN gives them
 * (never to themselves); everyone in payroll sees them.
 */
function Advances() {
  const t = useTranslations('payroll.advances');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const person = usePersonName();
  const { manages } = usePayrollRoles();
  const [giving, setGiving] = useState(false);
  const list = useQuery({
    queryKey: payrollKeys.advances(session?.tenant?.id),
    queryFn: () => client.api<PayrollAdvanceView[]>('/payroll/advances'),
  });
  if (list.isPending) return <Skeleton className="h-64 w-full" aria-busy="true" />;
  if (list.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(list.error)}`}
        onRetry={() => void list.refetch()}
      />
    );
  }
  const give = manages && (
    <Button onClick={() => setGiving(true)} data-testid="payroll-advance-give">
      <PlusIcon aria-hidden />
      {t('give')}
    </Button>
  );
  return (
    <div className="flex flex-col gap-(--gap)" data-testid="payroll-advances">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold">{t('title')}</h2>
          <p className="text-muted-foreground text-sm">{t('hint')}</p>
        </div>
        {list.data.length > 0 && give}
      </div>
      {list.data.length === 0 ? (
        <EmptyState icon={HandCoinsIcon} title={t('empty')} text={t('emptyText')} action={give} />
      ) : (
        <ul className="bg-card rounded-card divide-y border">
          {list.data.map((a) => (
            <li key={a.id}>
              <Link
                href={`/payroll/advances/${a.id}`}
                className="hover:bg-muted flex min-h-14 flex-wrap items-center justify-between gap-2 px-3 py-2"
                data-testid={`payroll-advance-${a.number}`}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="font-medium break-words">
                    <span className="font-mono">{a.employeeCode}</span> · {person(a)}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    <span className="font-mono">{a.number}</span> · {t(`kinds.${a.kind}`)}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <span className="flex flex-col items-end text-sm">
                    <Money paisa={a.amountPaisa} className="font-semibold" />
                    {a.status === 'ACTIVE' && (
                      <span className="text-muted-foreground text-xs">
                        {t('left')} <Money paisa={a.leftPaisa} />
                      </span>
                    )}
                  </span>
                  <AdvanceStatusPill status={a.status} />
                  <ChevronRightIcon aria-hidden className="text-muted-foreground size-4" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground text-xs">{tCommon('noStore')}</p>
      {giving && <GiveDialog onClose={() => setGiving(false)} />}
    </div>
  );
}

const METHODS: PayrollPayoutMethod[] = ['CASH', 'BANK', 'BKASH', 'NAGAD', 'CHEQUE'];

/** Give an advance or a loan, with its payout (or as an opening balance from before Jantrik). */
function GiveDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('payroll.advances');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const describe = usePayrollError();
  const person = usePersonName();
  const month = useMonth();
  const setup = usePayrollSetup();
  const { owns } = usePayrollRoles();
  const today = setup.data?.today ?? new Date().toISOString().slice(0, 10);
  // After the institute's first approved monthly run an opening balance is the owner's alone.
  const openingClosed = Boolean(setup.data?.openingOwnerOnly) && !owns;
  const employees = useQuery({
    queryKey: payrollKeys.employees(session?.tenant?.id),
    queryFn: () => client.api<PayrollEmployeeView[]>('/payroll/employees'),
  });
  const [employeeId, setEmployeeId] = useState('');
  const [kind, setKind] = useState<'ADVANCE' | 'LOAN'>('ADVANCE');
  const [amount, setAmount] = useState<number | null>(null);
  const [instalment, setInstalment] = useState<number | null>(null);
  const [firstMonth, setFirstMonth] = useState(today.slice(0, 7));
  const [openingWanted, setOpening] = useState(false);
  // Never an opening balance once it is not this person's to record (the switch is off).
  const opening = openingWanted && !openingClosed;
  const [recovered, setRecovered] = useState<number | null>(0);
  const [givenOn, setGivenOn] = useState(today);
  const [method, setMethod] = useState<PayrollPayoutMethod>('CASH');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const months = Array.from({ length: 13 }, (_, i) => addMonths(today.slice(0, 7), i));
  const blocked =
    !employeeId ||
    !amount ||
    amount <= 0 ||
    (kind === 'LOAN' && (!instalment || instalment > amount)) ||
    (opening && (recovered === null || recovered >= amount)) ||
    (!opening && method !== 'CASH' && !reference.trim()) ||
    !reason.trim();

  const submit = async () => {
    requestId.current ??= randomId();
    setBusy(true);
    setFailure(null);
    try {
      const a = await client.api<PayrollAdvanceDetail>('/payroll/advances', {
        method: 'POST',
        json: {
          clientRequestId: requestId.current,
          employeeId,
          kind,
          amountPaisa: amount,
          instalmentPaisa: kind === 'LOAN' ? instalment : null,
          firstMonth,
          givenOn,
          reason: reason.trim(),
          opening,
          openingRecoveredPaisa: opening ? (recovered ?? 0) : 0,
          method: opening ? null : method,
          reference: opening || method === 'CASH' ? null : reference,
        },
      });
      requestId.current = null;
      toast.success(t('given'));
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      router.push(`/payroll/advances/${a.id}`);
    } catch (err) {
      if (!(err instanceof NetworkError)) requestId.current = null;
      setFailure(describe(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="payroll-give-dialog">
        <DialogHeader className="pe-8">
          <DialogTitle>{t('give')}</DialogTitle>
          <DialogDescription>{t('hint')}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto pe-1">
          <SelectField
            id="payroll-give-employee"
            label={t('employee')}
            value={employeeId}
            onChange={setEmployeeId}
            placeholder=""
            options={(employees.data ?? [])
              // Nobody gives themselves an advance (PY-5; the owner may), nor to someone leaving.
              .filter((e) => e.status === 'ACTIVE' && (owns || e.userId !== session?.user.id))
              .map((e) => ({ value: e.id, label: `${e.employeeCode} · ${person(e)}` }))}
            required
          />
          <SelectField
            id="payroll-give-kind"
            label={t('kind')}
            value={kind}
            onChange={(v) => setKind(v as 'ADVANCE' | 'LOAN')}
            options={[
              { value: 'ADVANCE', label: t('kinds.ADVANCE') },
              { value: 'LOAN', label: t('kinds.LOAN') },
            ]}
          />
          <MoneyField
            id="payroll-give-amount"
            label={t('amount')}
            valuePaisa={amount}
            onChange={setAmount}
            testId="payroll-give-amount"
            required
          />
          {kind === 'LOAN' && (
            <MoneyField
              id="payroll-give-instalment"
              label={t('instalment')}
              valuePaisa={instalment}
              onChange={setInstalment}
              required
            />
          )}
          <SelectField
            id="payroll-give-first"
            label={t('firstMonth')}
            value={firstMonth}
            onChange={setFirstMonth}
            options={months.map((m) => ({ value: m, label: month(m) }))}
          />
          <ToggleField
            id="payroll-give-opening"
            checked={opening}
            onChange={setOpening}
            label={t('opening')}
            hint={openingClosed ? t('openingOwnerOnly') : t('openingHint')}
            disabled={openingClosed}
          />
          {opening && (
            <MoneyField
              id="payroll-give-recovered"
              label={t('openingRecovered')}
              valuePaisa={recovered}
              onChange={setRecovered}
            />
          )}
          {opening && (
            // 4c (review round 1 of #84): the books never record its giving.
            <p className="text-muted-foreground text-sm" data-testid="payroll-give-opening-books">
              {t('openingBooks')}
            </p>
          )}
          <TextField
            id="payroll-give-day"
            type="date"
            label={t('givenOn')}
            value={givenOn}
            onChange={setGivenOn}
            min={opening ? undefined : addDays(today, -31)}
            max={today}
            required
          />
          {!opening && (
            <>
              <SelectField
                id="payroll-give-method"
                label={t('method')}
                value={method}
                onChange={(v) => setMethod(v as PayrollPayoutMethod)}
                options={METHODS.map((m) => ({ value: m, label: tCommon(`method.${m}`) }))}
              />
              <ReferenceField
                id="payroll-give-reference"
                method={method}
                value={reference}
                onChange={setReference}
              />
            </>
          )}
          <TextField
            id="payroll-give-reason"
            label={t('reason')}
            value={reason}
            onChange={setReason}
            maxLength={300}
            required
          />
        </div>
        {failure && (
          <p className="text-destructive text-sm" role="alert">
            {failure}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tCommon('cancel')}
          </Button>
          <Button
            disabled={busy || blocked}
            onClick={() => void submit()}
            data-testid="payroll-give-confirm"
          >
            {t('give')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
