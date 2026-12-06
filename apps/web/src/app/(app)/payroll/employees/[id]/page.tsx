'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addMonths,
  formatCount,
  formatDate,
  toAsciiDigits,
  type PayrollEmployeeDetail,
  type PayrollStructureView,
} from '@jantrik/shared';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { LoadError, Panel } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SelectField, TextField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { EmployeeForm } from '@/components/payroll/employee-form';
import {
  Money,
  PayrollTabs,
  payrollKeys,
  useLabel,
  useMonth,
  usePayrollError,
  usePayrollRoles,
  usePayrollSetup,
  usePersonName,
} from '@/components/payroll/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollEmployeePage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Employee />
      </div>
    </PageGate>
  );
}

/**
 * One employee: their record and payout account (OWNER/ADMIN, never their own: PY-5, PY-6) and
 * their salary structures, newest first; a new structure from a month is an increment (PY-8).
 */
function Employee() {
  const t = useTranslations('payroll.employee');
  const tEmployees = useTranslations('payroll.employees');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const person = usePersonName();
  const { manages, owns } = usePayrollRoles();
  const { id } = useParams<{ id: string }>();
  const employee = useQuery({
    queryKey: payrollKeys.employee(session?.tenant?.id, id),
    queryFn: () => client.api<PayrollEmployeeDetail>(`/payroll/employees/${id}`),
  });

  if (employee.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (employee.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(employee.error)}`}
        onRetry={() => void employee.refetch()}
      />
    );
  }
  const e = employee.data;
  const own = e.userId === session?.user.id;
  const mayEdit = manages && (!own || owns);

  return (
    <div className="flex max-w-3xl flex-col gap-(--section-gap)" data-testid="payroll-employee">
      <div className="flex flex-col gap-1">
        <Link href="/payroll/employees" className="text-link w-fit text-sm">
          {tEmployees('title')}
        </Link>
        <h2 className="text-xl font-semibold break-words">
          <span className="font-mono">{e.employeeCode}</span> · {person(e)}
        </h2>
        {e.accountChangedAt && (
          <p className="text-muted-foreground text-sm" data-testid="payroll-account-changed">
            {t('accountChanged', { date: formatDate(e.accountChangedAt.slice(0, 10), locale) })}
          </p>
        )}
        {own && !owns && <p className="text-muted-foreground text-sm">{t('ownRecord')}</p>}
      </div>
      <Panel id="payroll-employee-details" title={t('details')}>
        {mayEdit ? (
          <EmployeeForm
            key={JSON.stringify(e)}
            employee={e}
            testId="payroll-employee-edit"
            submitLabel={t('edit')}
            onSubmit={async (fields) => {
              await client.api(`/payroll/employees/${e.id}`, { method: 'PATCH', json: fields });
              await queryClient.invalidateQueries({ queryKey: ['payroll'] });
              toast.success(t('saved'));
            }}
          />
        ) : (
          <ReadOnlyDetails employee={e} />
        )}
      </Panel>
      <Structures employee={e} mayEdit={mayEdit} />
    </div>
  );
}

function ReadOnlyDetails({ employee: e }: { employee: PayrollEmployeeDetail }) {
  const t = useTranslations('payroll.employees');
  const tMethod = useTranslations('payroll.common.method');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const account = e.payoutMethod === 'BANK' ? e.bankAccountNo : e.walletNo;
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-muted-foreground">{t('designationBn')}</dt>
        <dd>{label(e.designationBn, e.designationEn)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('joinedOn')}</dt>
        <dd>{formatDate(e.joinedOn, locale, 'long')}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">{t('payout')}</dt>
        <dd>
          {tMethod(e.payoutMethod)}
          {account && <span className="font-mono"> {account}</span>}
        </dd>
      </div>
    </dl>
  );
}

function Structures({
  employee: e,
  mayEdit,
}: {
  employee: PayrollEmployeeDetail;
  mayEdit: boolean;
}) {
  const t = useTranslations('payroll.employee');
  const [adding, setAdding] = useState(false);
  return (
    <Panel
      id="payroll-structures"
      title={t('structures')}
      hint={t('structuresHint')}
      testId="payroll-structures"
      actions={
        mayEdit && !adding ? (
          <Button size="sm" onClick={() => setAdding(true)} data-testid="payroll-structure-new">
            {t('newStructure')}
          </Button>
        ) : undefined
      }
    >
      {adding && (
        <StructureForm
          employee={e}
          latest={e.structures[0] ?? null}
          onDone={() => setAdding(false)}
        />
      )}
      {e.structures.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('noStructures')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {e.structures.map((s) => (
            <StructureCard key={s.id} structure={s} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function StructureCard({ structure: s }: { structure: PayrollStructureView }) {
  const t = useTranslations('payroll.employee');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const label = useLabel();
  const month = useMonth();
  return (
    <li className="rounded-md border p-3" data-testid={`payroll-structure-${s.month}`}>
      <p className="font-medium">{t('from', { month: month(s.month) })}</p>
      {s.note && <p className="text-muted-foreground text-sm">{s.note}</p>}
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {s.lines.map((l) => (
          <li key={l.componentId} className="flex justify-between gap-3">
            <span className="break-words">{label(l.nameBn, l.nameEn)}</span>
            {l.amountPaisa !== null ? (
              <Money paisa={l.amountPaisa} />
            ) : (
              <span>
                {tCommon('percent', { value: formatCount((l.basisPoints ?? 0) / 100, locale) })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}

interface Line {
  key: number;
  componentId: string;
  amountPaisa: number | null;
  percent: string;
}

/** A new structure version from a month (the latest one's lines to start from). */
function StructureForm({
  employee,
  latest,
  onDone,
}: {
  employee: PayrollEmployeeDetail;
  latest: PayrollStructureView | null;
  onDone: () => void;
}) {
  const t = useTranslations('payroll.employee');
  const tCommon = useTranslations('payroll.common');
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const label = useLabel();
  const month = useMonth();
  const setup = usePayrollSetup();
  const today = setup.data?.today ?? '';
  const thisMonth = today.slice(0, 7);
  const components = (setup.data?.components ?? []).filter(
    (c) => c.isActive && c.systemKey !== 'ARREARS',
  );
  const byId = new Map(components.map((c) => [c.id, c]));
  const [lines, setLines] = useState<Line[]>(() => {
    if (latest) {
      return latest.lines.map((l, i) => ({
        key: i,
        componentId: l.componentId,
        amountPaisa: l.amountPaisa,
        percent: l.basisPoints !== null ? String(l.basisPoints / 100) : '',
      }));
    }
    const basic = (setup.data?.components ?? []).find((c) => c.systemKey === 'BASIC');
    return basic ? [{ key: 0, componentId: basic.id, amountPaisa: null, percent: '' }] : [];
  });
  const [chosenMonth, setChosenMonth] = useState(thisMonth);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const months = thisMonth ? Array.from({ length: 14 }, (_, i) => addMonths(thisMonth, 1 - i)) : [];

  const set = (key: number, patch: Partial<Line>) =>
    setLines((xs) => xs.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const body = lines.map((l) => {
      const c = byId.get(l.componentId);
      const percent = c?.calc === 'PERCENT_OF_BASIC';
      return {
        componentId: l.componentId,
        amountPaisa: percent ? null : l.amountPaisa,
        basisPoints: percent
          ? Math.round(Number(toAsciiDigits(l.percent.trim() || 'x')) * 100)
          : null,
      };
    });
    if (
      !chosenMonth ||
      body.length === 0 ||
      body.some(
        (l) =>
          !l.componentId ||
          (l.amountPaisa === null && (l.basisPoints === null || !Number.isFinite(l.basisPoints))),
      )
    ) {
      setError(tCommon('required'));
      return;
    }
    setSaving(true);
    try {
      await client.api(`/payroll/employees/${employee.id}/structures`, {
        method: 'POST',
        json: { month: chosenMonth, note: note.trim() || undefined, lines: body },
      });
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      toast.success(t('structureSaved'));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? tCommon('required') : describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="bg-muted/40 flex flex-col gap-(--gap) rounded-md border p-3"
      noValidate
      data-testid="payroll-structure-form"
    >
      <div className="grid gap-(--gap) sm:grid-cols-2">
        <SelectField
          id="structure-month"
          label={t('month')}
          value={chosenMonth}
          onChange={setChosenMonth}
          options={months.map((m) => ({ value: m, label: month(m) }))}
          required
        />
        <TextField
          id="structure-note"
          label={t('note')}
          value={note}
          onChange={setNote}
          maxLength={300}
        />
      </div>
      <ul className="flex flex-col gap-2">
        {lines.map((l) => {
          const c = byId.get(l.componentId);
          return (
            <li key={l.key} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <SelectField
                id={`structure-component-${l.key}`}
                label={t('component')}
                value={l.componentId}
                onChange={(v) => set(l.key, { componentId: v })}
                placeholder="—"
                options={components.map((x) => ({ value: x.id, label: label(x.nameBn, x.nameEn) }))}
              />
              {c?.calc === 'PERCENT_OF_BASIC' ? (
                <TextField
                  id={`structure-percent-${l.key}`}
                  label={t('basisPoints')}
                  value={l.percent}
                  inputMode="decimal"
                  onChange={(v) => set(l.key, { percent: v })}
                />
              ) : (
                <MoneyField
                  id={`structure-amount-${l.key}`}
                  label={t('amount')}
                  valuePaisa={l.amountPaisa}
                  onChange={(v) => set(l.key, { amountPaisa: v })}
                  testId={`structure-amount-${l.key}`}
                />
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('removeLine')}
                disabled={c?.systemKey === 'BASIC'}
                onClick={() => setLines((xs) => xs.filter((x) => x.key !== l.key))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() =>
          setLines((xs) => {
            const used = new Set(xs.map((x) => x.componentId));
            const next = components.find((c) => !used.has(c.id));
            const key = Math.max(-1, ...xs.map((x) => x.key)) + 1;
            return [
              ...xs,
              {
                key,
                componentId: next?.id ?? '',
                amountPaisa: next?.defaultAmountPaisa ?? null,
                percent:
                  next?.defaultBasisPoints != null ? String(next.defaultBasisPoints / 100) : '',
              },
            ];
          })
        }
        data-testid="payroll-structure-add-line"
      >
        <PlusIcon aria-hidden />
        {t('addLine')}
      </Button>
      {error && (
        <p className="text-destructive" role="alert" data-testid="payroll-structure-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving} data-testid="payroll-structure-save">
          {saving ? tCommon('saving') : t('saveStructure')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}
