'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ADMISSION_LEAD_LIMITS, type AdmissionLeadSourceView } from '@jantrik/shared';
import { ArrowDownIcon, ArrowUpIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useLeadErrorToast, useLeadSources } from '@/components/admission/lead-kit';
import { InactiveBadge, TextField, ToggleField } from '@/components/form-kit';
import { ManagerPageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { displayName } from '@/lib/names';

/** Where enquiries come from (OWNER/ADMIN, P2-3.2): add, rename, reorder, turn off; never deleted. */
export default function LeadSourcesPage() {
  return (
    <ManagerPageGate page="admissionFollowUps">
      <Sources />
    </ManagerPageGate>
  );
}

function Sources() {
  const ts = useTranslations('admissions.leads.sources');
  const locale = useLocale() as Locale;
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const failed = useLeadErrorToast();
  const sources = useLeadSources();
  const [editing, setEditing] = useState<AdmissionLeadSourceView | 'new' | null>(null);
  const changed = (list: AdmissionLeadSourceView[]) =>
    queryClient.setQueryData(['admission-lead-sources', session?.tenant?.id], list);
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      client.api<AdmissionLeadSourceView[]>('/admission/lead-sources/order', {
        method: 'PUT',
        json: { ids },
      }),
    onSuccess: changed,
    onError: failed,
  });
  const toggle = useMutation({
    mutationFn: (s: AdmissionLeadSourceView) =>
      client.api<AdmissionLeadSourceView[]>(`/admission/lead-sources/${idPart(s.id)}`, {
        method: 'PATCH',
        json: { isActive: !s.isActive },
      }),
    onSuccess: changed,
    onError: failed,
  });

  if (sources.isPending) return <Skeleton className="h-96 rounded-xl" />;
  const list = sources.data ?? [];
  const move = (i: number, by: -1 | 1) => {
    const ids = list.map((s) => s.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    order.mutate(ids);
  };
  const full = list.length >= ADMISSION_LEAD_LIMITS.sources;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-muted-foreground max-w-prose">{ts('intro')}</p>
        <Button onClick={() => setEditing('new')} disabled={full} data-testid="new-source">
          <PlusIcon aria-hidden />
          {ts('add')}
        </Button>
      </div>
      <ul className="bg-card flex flex-col divide-y rounded-xl border" data-testid="source-list">
        {list.map((s, i) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 p-3">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="break-words">{displayName(s.nameBn, s.nameEn, locale)}</span>
              <InactiveBadge active={s.isActive} />
            </span>
            <span className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={ts('up', { name: s.nameBn })}
                disabled={i === 0 || order.isPending}
                onClick={() => move(i, -1)}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={ts('down', { name: s.nameBn })}
                disabled={i === list.length - 1 || order.isPending}
                onClick={() => move(i, 1)}
              >
                <ArrowDownIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={ts('rename', { name: s.nameBn })}
                onClick={() => setEditing(s)}
              >
                <PencilIcon aria-hidden />
              </Button>
              <ToggleField
                id={`source-on-${s.id}`}
                checked={s.isActive}
                onChange={() => toggle.mutate(s)}
                label={ts('inUse')}
                disabled={toggle.isPending}
              />
            </span>
          </li>
        ))}
      </ul>
      {full && <p className="text-muted-foreground text-sm">{ts('full')}</p>}
      {editing && (
        <SourceDialog
          source={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={(next) => {
            changed(next);
            setEditing(null);
            toast.success(ts('saved'));
          }}
        />
      )}
    </div>
  );
}

function SourceDialog({
  source,
  onClose,
  onDone,
}: {
  source: AdmissionLeadSourceView | null;
  onClose: () => void;
  onDone: (list: AdmissionLeadSourceView[]) => void;
}) {
  const t = useTranslations('admissions.leads');
  const ts = useTranslations('admissions.leads.sources');
  const { client } = useAuth();
  const failed = useLeadErrorToast();
  const [nameBn, setNameBn] = useState(source?.nameBn ?? '');
  const [nameEn, setNameEn] = useState(source?.nameEn ?? '');
  const [touched, setTouched] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      client.api<AdmissionLeadSourceView[]>(
        source ? `/admission/lead-sources/${idPart(source.id)}` : '/admission/lead-sources',
        { method: source ? 'PATCH' : 'POST', json: { nameBn, nameEn: nameEn || null } },
      ),
    onSuccess: onDone,
    onError: failed,
  });
  const missing = !nameBn.trim();
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={source ? ts('renameTitle') : ts('addTitle')}
      pending={save.isPending}
      submitLabel={ts('save')}
      testId="source-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (!missing) save.mutate();
      }}
    >
      <TextField
        id="source-name-bn"
        label={ts('nameBn')}
        value={nameBn}
        onChange={setNameBn}
        maxLength={ADMISSION_LEAD_LIMITS.sourceName}
        error={touched && missing ? t('form.required') : null}
        required
        autoFocus
      />
      <TextField
        id="source-name-en"
        label={ts('nameEn')}
        value={nameEn}
        onChange={setNameEn}
        maxLength={ADMISSION_LEAD_LIMITS.sourceName}
      />
    </FormDialog>
  );
}
