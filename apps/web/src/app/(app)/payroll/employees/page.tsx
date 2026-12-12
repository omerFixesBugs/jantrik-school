'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PayrollEmployeeView, PayrollStaffCandidate } from '@jantrik/shared';
import { UsersIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, LoadError, Panel } from '@/components/fees/counter/kit';
import { SelectField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import { EmployeeForm } from '@/components/payroll/employee-form';
import {
  Money,
  PayrollTabs,
  payrollKeys,
  useLabel,
  usePayrollError,
  usePayrollRoles,
  usePersonName,
} from '@/components/payroll/kit';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollEmployeesPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Employees />
      </div>
    </PageGate>
  );
}

/** Who is on payroll (PY-2): code, designation, basic, how they are paid; OWNER/ADMIN add. */
function Employees() {
  const t = useTranslations('payroll.employees');
  const tCommon = useTranslations('payroll.common');
  const tMethod = useTranslations('payroll.common.method');
  const { client, session } = useAuth();
  const describe = usePayrollError();
  const person = usePersonName();
  const label = useLabel();
  const { manages } = usePayrollRoles();
  const [adding, setAdding] = useState(false);
  const employees = useQuery({
    queryKey: payrollKeys.employees(session?.tenant?.id),
    queryFn: () => client.api<PayrollEmployeeView[]>('/payroll/employees'),
  });

  if (employees.isPending) return <Skeleton className="h-80 w-full" aria-busy="true" />;
  if (employees.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(employees.error)}`}
        onRetry={() => void employees.refetch()}
      />
    );
  }

  return (
    <div className="flex flex-col gap-(--section-gap)" data-testid="payroll-employees">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        {manages && !adding && (
          <Button onClick={() => setAdding(true)} data-testid="payroll-employee-add">
            {t('add')}
          </Button>
        )}
      </div>
      {adding && <AddEmployee onDone={() => setAdding(false)} />}
      {employees.data.length === 0 ? (
        <EmptyState icon={UsersIcon} title={t('empty')} text={t('emptyText')} />
      ) : (
        <ul className="bg-card rounded-card divide-y border" data-testid="payroll-employee-list">
          {employees.data.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <Link
                  href={`/payroll/employees/${e.id}`}
                  className="text-link font-semibold break-words"
                  data-testid={`payroll-employee-${e.employeeCode}`}
                >
                  <span className="font-mono">{e.employeeCode}</span> · {person(e)}
                </Link>
                <p className="text-muted-foreground text-sm">
                  {label(e.designationBn, e.designationEn)} · {tMethod(e.payoutMethod)}
                  {e.status === 'LEFT' && (
                    <>
                      {' '}
                      <Badge variant="warning">{t('left')}</Badge>
                    </>
                  )}
                </p>
              </div>
              {e.basicPaisa === null ? (
                <span className="text-muted-foreground text-sm">{t('noStructure')}</span>
              ) : (
                <span className="text-sm">
                  {t('basic')} <Money paisa={e.basicPaisa} className="font-semibold" />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A staff member put on payroll: anyone with a staff profile not on it yet (never oneself). */
function AddEmployee({ onDone }: { onDone: () => void }) {
  const t = useTranslations('payroll.employees');
  const tCommon = useTranslations('payroll.common');
  const { client, session } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const person = usePersonName();
  const [userId, setUserId] = useState('');
  const [pickError, setPickError] = useState<string | null>(null);
  const staff = useQuery({
    queryKey: payrollKeys.staff(session?.tenant?.id),
    queryFn: () => client.api<PayrollStaffCandidate[]>('/payroll/staff'),
  });

  return (
    <Panel id="payroll-add-employee" title={t('add')} testId="payroll-add-employee">
      {staff.isError && <LoadError message={describe(staff.error)} />}
      {staff.data?.length === 0 ? (
        <p className="text-muted-foreground">{t('nobodyLeft')}</p>
      ) : (
        <EmployeeForm
          employee={null}
          testId="payroll-employee-form"
          submitLabel={t('add')}
          before={
            <SelectField
              id="employee-person"
              label={t('person')}
              value={userId}
              onChange={setUserId}
              placeholder="—"
              error={pickError}
              options={(staff.data ?? []).map((s) => ({ value: s.userId, label: person(s) }))}
              required
            />
          }
          check={() => {
            setPickError(userId ? null : tCommon('required'));
            return userId !== '';
          }}
          onSubmit={async (fields) => {
            const created = await client.api<PayrollEmployeeView>('/payroll/employees', {
              method: 'POST',
              json: { userId, ...fields },
            });
            await queryClient.invalidateQueries({ queryKey: ['payroll'] });
            toast.success(t('added'));
            onDone();
            router.push(`/payroll/employees/${created.id}`);
          }}
        />
      )}
      <Button variant="outline" className="w-fit" onClick={onDone}>
        {tCommon('cancel')}
      </Button>
    </Panel>
  );
}
