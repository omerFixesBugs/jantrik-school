'use client';

import {
  PAYROLL_PAYOUT_METHODS,
  type PayrollEmployeeView,
  type PayrollPayoutMethod,
} from '@jantrik/shared';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { SelectField, TextField, useFieldErrors } from '@/components/form-kit';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/errors';
import { employeeFundChoices } from '@/lib/payroll/funds';
import { useLabel, usePayrollError, usePayrollSetup } from './kit';

export interface EmployeeFields {
  employeeCode: string;
  designationBn: string;
  designationEn: string | null;
  joinedOn: string;
  leftOn: string | null;
  tin: string | null;
  payoutMethod: PayrollPayoutMethod;
  bankName: string | null;
  bankBranch: string | null;
  bankAccountNo: string | null;
  bankRoutingNo: string | null;
  walletNo: string | null;
  /** 4c: the fund that pays this person (null: the General fund). */
  payingFundId: string | null;
}

/**
 * An employee's record and payout account (PY-2, PY-6): the add form and the edit form. The
 * payout fields shown follow the method (bank: bank, branch, account, routing; bKash or Nagad: the
 * wallet). Numbers are typed as people have them (Bangla digits too); the API keeps ASCII. When the
 * books have funds other than General that may pay salaries (4c), the fund that pays the person;
 * their fund shows as itself, marked, when it can no longer pay (review round 1 of #84).
 */
export function EmployeeForm({
  employee,
  before,
  submitLabel,
  onSubmit,
  check,
  testId,
}: {
  employee: PayrollEmployeeView | null;
  before?: ReactNode;
  /** Fields outside this form (the person picked): false stops the submit (they show why). */
  check?: () => boolean;
  submitLabel: string;
  onSubmit: (fields: EmployeeFields) => Promise<void>;
  testId: string;
}) {
  const t = useTranslations('payroll.employees');
  const tCommon = useTranslations('payroll.common');
  const tMethod = useTranslations('payroll.common.method');
  const describe = usePayrollError();
  const fieldErrors = useFieldErrors();
  const label = useLabel();
  const setup = usePayrollSetup();
  const general = setup.data?.funds.find((f) => f.isGeneral)?.id;
  const funds = employeeFundChoices(setup.data?.funds ?? [], employee?.payingFundId ?? null);
  const [code, setCode] = useState(employee?.employeeCode ?? '');
  const [designationBn, setDesignationBn] = useState(employee?.designationBn ?? '');
  const [designationEn, setDesignationEn] = useState(employee?.designationEn ?? '');
  const [joinedOn, setJoinedOn] = useState(employee?.joinedOn ?? '');
  const [leftOn, setLeftOn] = useState(employee?.leftOn ?? '');
  const [tin, setTin] = useState(employee?.tin ?? '');
  const [method, setMethod] = useState<PayrollPayoutMethod>(employee?.payoutMethod ?? 'CASH');
  const [bankName, setBankName] = useState(employee?.bankName ?? '');
  const [bankBranch, setBankBranch] = useState(employee?.bankBranch ?? '');
  const [account, setAccount] = useState(employee?.bankAccountNo ?? '');
  const [routing, setRouting] = useState(employee?.bankRoutingNo ?? '');
  const [wallet, setWallet] = useState(employee?.walletNo ?? '');
  const [fund, setFund] = useState(employee?.payingFundId ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const orNull = (s: string) => (s.trim() === '' ? null : s.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setErrors({});
    const othersFine = check ? check() : true;
    if (!othersFine || !code.trim() || !designationBn.trim() || !joinedOn) {
      setError(tCommon('required'));
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        employeeCode: code.trim(),
        designationBn: designationBn.trim(),
        designationEn: orNull(designationEn),
        joinedOn,
        leftOn: orNull(leftOn),
        tin: orNull(tin),
        payoutMethod: method,
        bankName: method === 'BANK' ? orNull(bankName) : null,
        bankBranch: method === 'BANK' ? orNull(bankBranch) : null,
        bankAccountNo: method === 'BANK' ? orNull(account) : null,
        bankRoutingNo: method === 'BANK' ? orNull(routing) : null,
        walletNo: method === 'BKASH' || method === 'NAGAD' ? orNull(wallet) : null,
        payingFundId: fund === '' || fund === general ? null : fund,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        setErrors(fieldErrors(err));
        setError(tCommon('required'));
      } else setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="flex flex-col gap-(--gap)"
      noValidate
      data-testid={testId}
    >
      {before}
      <div className="grid gap-(--gap) sm:grid-cols-2">
        <TextField
          id="employee-code"
          label={t('code')}
          value={code}
          onChange={setCode}
          maxLength={20}
          autoComplete="off"
          error={errors.employeeCode}
          required
        />
        <TextField
          id="employee-joined"
          type="date"
          label={t('joinedOn')}
          value={joinedOn}
          onChange={setJoinedOn}
          error={errors.joinedOn}
          required
        />
        <TextField
          id="employee-designation-bn"
          label={t('designationBn')}
          value={designationBn}
          onChange={setDesignationBn}
          maxLength={80}
          error={errors.designationBn}
          required
        />
        <TextField
          id="employee-designation-en"
          label={t('designationEn')}
          value={designationEn}
          onChange={setDesignationEn}
          maxLength={80}
        />
        {employee && (
          <TextField
            id="employee-left"
            type="date"
            label={t('leftOn')}
            value={leftOn}
            onChange={setLeftOn}
            error={errors.leftOn}
          />
        )}
        <TextField
          id="employee-tin"
          label={t('tin')}
          value={tin}
          onChange={setTin}
          inputMode="numeric"
          error={errors.tin}
        />
        <SelectField
          id="employee-payout"
          label={t('payout')}
          value={method}
          onChange={(v) => setMethod(v as PayrollPayoutMethod)}
          options={PAYROLL_PAYOUT_METHODS.map((m) => ({ value: m, label: tMethod(m) }))}
        />
        {method === 'BANK' && (
          <>
            <TextField
              id="employee-bank"
              label={t('bankName')}
              value={bankName}
              onChange={setBankName}
              maxLength={80}
              required
            />
            <TextField
              id="employee-branch"
              label={t('bankBranch')}
              value={bankBranch}
              onChange={setBankBranch}
              maxLength={80}
            />
            <TextField
              id="employee-account"
              label={t('bankAccountNo')}
              value={account}
              onChange={setAccount}
              autoComplete="off"
              error={errors.bankAccountNo}
              required
            />
            <TextField
              id="employee-routing"
              label={t('bankRoutingNo')}
              value={routing}
              onChange={setRouting}
              inputMode="numeric"
              autoComplete="off"
              error={errors.bankRoutingNo}
            />
          </>
        )}
        {(method === 'BKASH' || method === 'NAGAD') && (
          <TextField
            id="employee-wallet"
            label={t('walletNo')}
            value={wallet}
            onChange={setWallet}
            inputMode="tel"
            autoComplete="off"
            error={errors.walletNo}
            required
          />
        )}
        {funds && (
          <SelectField
            id="employee-fund"
            label={t('payingFund')}
            hint={t('payingFundHint')}
            value={fund === general ? '' : fund}
            onChange={setFund}
            placeholder={t('generalFund')}
            options={funds.map((f) => ({
              value: f.id,
              label:
                f.mark === 'CLOSED'
                  ? `${label(f.nameBn, f.nameEn)} (${t('fundClosed')})`
                  : f.mark === 'NOT_PAYING'
                    ? `${label(f.nameBn, f.nameEn)} (${t('fundNotPaying')})`
                    : f.restricted
                      ? `${label(f.nameBn, f.nameEn)} (${t('restrictedFund')})`
                      : label(f.nameBn, f.nameEn),
            }))}
            error={errors.payingFundId}
          />
        )}
      </div>
      {error && (
        <p className="text-destructive" role="alert" data-testid={`${testId}-error`}>
          {error}
        </p>
      )}
      <Button type="submit" className="w-fit" disabled={saving} data-testid={`${testId}-submit`}>
        {saving ? tCommon('saving') : submitLabel}
      </Button>
    </form>
  );
}
