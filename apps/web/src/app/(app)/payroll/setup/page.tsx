'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  PAYROLL_CALCS,
  PAYROLL_COMPONENT_KINDS,
  formatCount,
  toAsciiDigits,
  type PayrollCalc,
  type PayrollComponentKind,
  type PayrollComponentView,
  type PayrollSettingsView,
  type PayrollSetupView,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { LoadError } from '@/components/fees/counter/kit';
import { MoneyField } from '@/components/fees/money-field';
import { SectionCard, SelectField, TextField, ToggleField } from '@/components/form-kit';
import { PageGate } from '@/components/page-gate';
import {
  Money,
  PayrollTabs,
  useLabel,
  usePayrollError,
  usePayrollSetup,
} from '@/components/payroll/kit';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';

export default function PayrollSetupPage() {
  return (
    <PageGate page="payroll">
      <div className="flex flex-col gap-(--section-gap)">
        <PayrollTabs />
        <Setup />
      </div>
    </PageGate>
  );
}

function Setup() {
  const t = useTranslations('payroll.setup');
  const tCommon = useTranslations('payroll.common');
  const describe = usePayrollError();
  const setup = usePayrollSetup();
  if (setup.isPending) return <Skeleton className="h-96 w-full" aria-busy="true" />;
  if (setup.isError) {
    return (
      <LoadError
        message={`${tCommon('loadFailed')} ${describe(setup.error)}`}
        onRetry={() => void setup.refetch()}
      />
    );
  }
  if (!setup.data.canManage) {
    return (
      <p className="text-muted-foreground" data-testid="payroll-setup-readonly">
        {t('ownerOnly')}
      </p>
    );
  }
  return (
    <div className="flex max-w-3xl flex-col gap-(--section-gap)">
      <SettingsForm
        key={JSON.stringify(setup.data.settings)}
        settings={setup.data.settings}
        canSetApprovers={setup.data.canSetApprovers}
      />
      <Components setup={setup.data} />
    </div>
  );
}

/**
 * Who approves and how amounts round (PY-4, PY-10); the note printed on payslips. Only the owner
 * lets admins approve (PB-38): an admin sees the switch, not to change.
 */
function SettingsForm({
  settings,
  canSetApprovers,
}: {
  settings: PayrollSettingsView;
  canSetApprovers: boolean;
}) {
  const t = useTranslations('payroll.setup');
  const tCommon = useTranslations('payroll.common');
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const [adminsApprove, setAdminsApprove] = useState(settings.adminsApprove);
  const [rounding, setRounding] = useState(settings.rounding);
  const [note, setNote] = useState(settings.payslipNote ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await client.api('/payroll/settings', {
        method: 'PUT',
        json: { adminsApprove, rounding, payslipNote: note.trim() || null },
      });
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      toast.success(t('saved'));
    } catch (err) {
      setError(describe(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <SectionCard id="payroll-settings" title={t('settings')} hint={t('settingsHint')}>
        <ToggleField
          id="payroll-admins-approve"
          checked={adminsApprove}
          onChange={setAdminsApprove}
          label={t('adminsApprove')}
          hint={canSetApprovers ? t('adminsApproveHint') : t('adminsApproveOwnerOnly')}
          disabled={!canSetApprovers}
        />
        <SelectField
          id="payroll-rounding"
          label={t('rounding')}
          value={rounding}
          onChange={(v) => setRounding(v as typeof rounding)}
          options={[
            { value: 'TAKA', label: t('roundingTAKA') },
            { value: 'PAISA', label: t('roundingPAISA') },
          ]}
        />
        <TextField
          id="payroll-payslip-note"
          label={t('payslipNote')}
          value={note}
          onChange={setNote}
          maxLength={300}
        />
        {error && (
          <p className="text-destructive" role="alert">
            {error}
          </p>
        )}
        <Button
          type="submit"
          className="w-fit"
          disabled={saving}
          data-testid="payroll-settings-save"
        >
          {saving ? tCommon('saving') : tCommon('save')}
        </Button>
      </SectionCard>
    </form>
  );
}

/** The components (PY-7): the usual ones in one tap, others added; the basic stays fixed. */
function Components({ setup }: { setup: PayrollSetupView }) {
  const t = useTranslations('payroll.setup');
  const tKind = useTranslations('payroll.common.componentKind');
  const tCalc = useTranslations('payroll.common.calc');
  const tCommon = useTranslations('payroll.common');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const label = useLabel();
  const [editing, setEditing] = useState<PayrollComponentView | 'new' | null>(null);
  const [busy, setBusy] = useState(false);

  const createDefaults = async () => {
    setBusy(true);
    try {
      const r = await client.api<{ created: number }>('/payroll/components/defaults', {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      toast.success(t('defaultsDone', { count: r.created }));
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      id="payroll-components"
      title={t('components')}
      hint={t('componentsHint')}
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void createDefaults()}
            data-testid="payroll-components-defaults"
          >
            {t('defaults')}
          </Button>
          <Button size="sm" onClick={() => setEditing('new')} data-testid="payroll-component-add">
            {t('add')}
          </Button>
        </>
      }
    >
      {editing && (
        <ComponentForm
          key={editing === 'new' ? 'new' : editing.id}
          component={editing === 'new' ? null : editing}
          onDone={() => setEditing(null)}
        />
      )}
      <ul className="divide-y rounded-md border" data-testid="payroll-component-list">
        {setup.components.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p className="font-medium break-words">
                {label(c.nameBn, c.nameEn)}{' '}
                {c.systemKey && <Badge variant="soft">{t('system')}</Badge>}{' '}
                {!c.isActive && <Badge variant="warning">{t('inactive')}</Badge>}
              </p>
              <p className="text-muted-foreground text-sm">
                {tKind(c.kind)} · {tCalc(c.calc)}
                {c.calc === 'FIXED' && c.defaultAmountPaisa != null && (
                  <>
                    {' · '}
                    <Money paisa={c.defaultAmountPaisa} />
                  </>
                )}
                {c.calc === 'PERCENT_OF_BASIC' && c.defaultBasisPoints != null && (
                  <>
                    {' '}
                    ·{' '}
                    {tCommon('percent', { value: formatCount(c.defaultBasisPoints / 100, locale) })}
                  </>
                )}
              </p>
            </div>
            {c.systemKey !== 'ARREARS' && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setEditing(c)}
                data-testid={`payroll-component-edit-${c.id}`}
              >
                {t('edit')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function ComponentForm({
  component,
  onDone,
}: {
  component: PayrollComponentView | null;
  onDone: () => void;
}) {
  const t = useTranslations('payroll.setup');
  const tKind = useTranslations('payroll.common.componentKind');
  const tCalc = useTranslations('payroll.common.calc');
  const tCommon = useTranslations('payroll.common');
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const describe = usePayrollError();
  const isBasic = component?.systemKey === 'BASIC';
  const [nameBn, setNameBn] = useState(component?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(component?.nameEn ?? '');
  const [kind, setKind] = useState<PayrollComponentKind>(component?.kind ?? 'EARNING');
  const [calc, setCalc] = useState<PayrollCalc>(component?.calc ?? 'FIXED');
  const [amount, setAmount] = useState<number | null>(component?.defaultAmountPaisa ?? null);
  const [percent, setPercent] = useState(
    component?.defaultBasisPoints != null ? String(component.defaultBasisPoints / 100) : '',
  );
  const [active, setActive] = useState(component?.isActive ?? true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!nameBn.trim()) {
      setError(tCommon('required'));
      return;
    }
    const bp =
      percent.trim() === '' ? null : Math.round(Number(toAsciiDigits(percent.trim())) * 100);
    if (bp !== null && (!Number.isFinite(bp) || bp < 0 || bp > 10_000)) {
      setError(tCommon('required'));
      return;
    }
    const body = {
      nameBn: nameBn.trim(),
      nameEn: nameEn.trim() || null,
      calc,
      defaultAmountPaisa: calc === 'FIXED' ? amount : null,
      defaultBasisPoints: calc === 'PERCENT_OF_BASIC' ? bp : null,
    };
    setSaving(true);
    try {
      if (component) {
        await client.api(`/payroll/components/${component.id}`, {
          method: 'PATCH',
          json: { ...body, isActive: active },
        });
      } else {
        await client.api('/payroll/components', { method: 'POST', json: { ...body, kind } });
      }
      await queryClient.invalidateQueries({ queryKey: ['payroll'] });
      toast.success(t('saved'));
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
      data-testid="payroll-component-form"
    >
      <div className="grid gap-(--gap) sm:grid-cols-2">
        <TextField
          id="component-name-bn"
          label={t('nameBn')}
          value={nameBn}
          onChange={setNameBn}
          maxLength={60}
          required
        />
        <TextField
          id="component-name-en"
          label={t('nameEn')}
          value={nameEn}
          onChange={setNameEn}
          maxLength={60}
        />
        <SelectField
          id="component-kind"
          label={t('kind')}
          value={kind}
          onChange={(v) => setKind(v as PayrollComponentKind)}
          disabled={component !== null}
          options={PAYROLL_COMPONENT_KINDS.map((k) => ({ value: k, label: tKind(k) }))}
        />
        <SelectField
          id="component-calc"
          label={t('calc')}
          value={calc}
          onChange={(v) => setCalc(v as PayrollCalc)}
          disabled={isBasic}
          options={PAYROLL_CALCS.map((c) => ({ value: c, label: tCalc(c) }))}
        />
        {calc === 'FIXED' ? (
          <MoneyField
            id="component-amount"
            label={t('amount')}
            valuePaisa={amount}
            onChange={setAmount}
          />
        ) : (
          <TextField
            id="component-percent"
            label={t('basisPoints')}
            value={percent}
            onChange={setPercent}
            inputMode="decimal"
          />
        )}
      </div>
      {component && !isBasic && (
        <ToggleField
          id="component-active"
          checked={active}
          onChange={setActive}
          label={t('active')}
        />
      )}
      {error && (
        <p className="text-destructive" role="alert" data-testid="payroll-component-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving} data-testid="payroll-component-save">
          {saving ? tCommon('saving') : tCommon('save')}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}
