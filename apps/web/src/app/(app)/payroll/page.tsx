'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addMonths,
  formatCount,
  formatDate,
  type PayrollEmployeeView,
  type PayrollRunSummary,
  type PayrollRunView,
} from '@jantrik/shared';
import { BanknoteIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { EmptyState, LoadError, Panel } from '@/components/fees/counter/kit';
import { ChoiceChip, SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  PayrollTabs,
  RunStatus,
  payrollKeys,
  usePayrollError,
  usePayrollSetup,
  usePersonName,
  useMonth,
} from '@/components/payroll/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Runs />
      </div>
    </PageGate>
  );
}

/** The pay runs, newest month first, and a new one (PY1 → Monthly runs). */
function Runs() {
  const t = useTranslations('payroll.runs');
  const tCommon = useTranslations('payroll.common');
  const tKind = useTranslations('payroll.common.kind');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const month = useMonth();
  const setup = usePayrollSetup();
  const runs = useQuery({
    queryKey: payrollKeys.runs(session?.tenant?.id),
    queryFn: () => client.api<PayrollRunSummary[]>('/payroll/runs'),
  });

  if (runs.isPending || setup.isPending) {
    return <Skeleton className="h-80 w-full" aria-busy="true" />;
  }
  if (runs.isError || setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(runs.error ?? setup.error)}`}
        onRetry={() => {
          void runs.refetch();
          void setup.refetch();
        }}
      />
    );
  }
  const noComponents = setup.data.components.length === 0;

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="payroll-runs">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        <p className="text-muted-foreground text-sm">{t('hint')}</p>
      </div>
      {noComponents ? (
        <EmptyState
          icon={BanknoteIcon}
          title={t('setupFirst')}
          testId="payroll-setup-first"
          action={
            setup.data.canManage ? (
              <Link href="/payroll/setup" className="text-link text-sm font-medium">
                {t('goToSetup')}
              </Link>
            ) : undefined
          }
        />
      ) : (
        <NewRun today={setup.data.today} />
      )}
      {runs.data.length === 0 ? (
        <EmptyState
          icon={BanknoteIcon}
          title={t('empty')}
          text={t('emptyText')}
          testId="payroll-runs-empty"
        />
      ) : (
        <ul className="bg-card rounded-card divide-y border" data-testid="payroll-run-list">
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link
                  href={`/payroll/runs/${r.id}`}
                  className="text-link font-semibold"
                  data-testid={`payroll-run-${r.month}-${r.kind}`}
                >
                  {month(r.month)} · {tKind(r.kind)}
                  {r.title ? ` · ${r.title}` : ''}
                </Link>
                <p className="text-muted-foreground text-sm">
                  {t('payslips', { count: r.payslips })}
                  {r.approvedAt ? ` · ${formatDate(r.approvedAt.slice(0, 10), locale)}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Money paisa={r.netPaisa} className="font-semibold" />
                <RunStatus status={r.status} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Start a run: monthly (everyone employed that month) or supplementary (the people chosen). */
function NewRun({ today }: { today: string }) {
  const t = useTranslations('payroll.runs');
  const tCommon = useTranslations('payroll.common');
  const tKind = useTranslations('payroll.common.kind');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const person = usePersonName();
  const month = useMonth();
  const thisMonth = today.slice(0, 7);
  const [kind, setKind] = useState<'MONTHLY' | 'SUPPLEMENTARY'>('MONTHLY');
  const [chosenMonth, setChosenMonth] = useState(thisMonth);
  const [title, setTitle] = useState('');
  const [people, setPeople] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const employees = useQuery({
    queryKey: payrollKeys.employees(session?.tenant?.id),
    queryFn: () => client.api<PayrollEmployeeView[]>('/payroll/employees'),
    enabled: kind === 'SUPPLEMENTARY',
  });
  const months = Array.from({ length: 14 }, (_, i) => addMonths(thisMonth, 1 - i));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (kind === 'SUPPLEMENTARY' && people.length === 0) {
      setError(t('pickPeople'));
      return;
    }
    setSaving(true);
    try {
      const run = await client.api<PayrollRunView>('/payroll/runs', {
        method: 'POST',
        json: {
          kind,
          month: chosenMonth,
          title: title.trim() || undefined,
          employeeIds: kind === 'SUPPLEMENTARY' ? people : undefined,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      toast.success(t('created'));
      router.push(`/payroll/runs/${run.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RUN_EXISTS') {
        const runId = (err.body as { runId?: string } | null)?.runId;
        if (runId) router.push(`/payroll/runs/${runId}`);
      }
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel id="payroll-new-run" title={t('new')} testId="payroll-new-run">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-(--gap)" noValidate>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">{t('kind')}</legend>
          {(['MONTHLY', 'SUPPLEMENTARY'] as const).map((k) => (
            <ChoiceChip
              key={k}
              type="radio"
              name="payroll-run-kind"
              checked={kind === k}
              onChange={() => setKind(k)}
            >
              {tKind(k)}
            </ChoiceChip>
          ))}
        </fieldset>
        <div className="grid gap-(--gap) sm:grid-cols-2">
          <SelectField
            id="payroll-run-month"
            label={t('month')}
            value={chosenMonth}
            onChange={setChosenMonth}
            options={months.map((m) => ({ value: m, label: month(m) }))}
            required
          />
          <TextField
            id="payroll-run-title"
            label={t('titleField')}
            value={title}
            onChange={setTitle}
            maxLength={100}
          />
        </div>
        {kind === 'SUPPLEMENTARY' && (
          <fieldset className="flex flex-col gap-2" data-testid="payroll-run-people">
            <legend className="mb-1 text-sm font-medium">{t('pickPeople')}</legend>
            <div className="flex flex-wrap gap-2">
              {(employees.data ?? []).map((emp) => (
                <ChoiceChip
                  key={emp.id}
                  type="checkbox"
                  name="payroll-run-people"
                  checked={people.includes(emp.id)}
                  onChange={(on) =>
                    setPeople((xs) => (on ? [...xs, emp.id] : xs.filter((x) => x !== emp.id)))
                  }
                >
                  <span className="font-mono">{emp.employeeCode}</span> {person(emp)}
                </ChoiceChip>
              ))}
            </div>
            {employees.data && (
              <p className="text-muted-foreground text-sm">
                {formatCount(people.length, locale)} / {formatCount(employees.data.length, locale)}
              </p>
            )}
          </fieldset>
        )}
        {error && (
          <p className="text-destructive" role="alert" data-testid="payroll-run-error">
            {error}
          </p>
        )}
        <Button type="submit" className="w-fit" disabled={saving} data-testid="payroll-run-create">
          {saving ? tCommon('saving') : t('create')}
        </Button>
      </form>
    </Panel>
  );
}
