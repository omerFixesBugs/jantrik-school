'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { normalizeBdPhone, type AdmissionLeadDetail } from '@jantrik/shared';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorCode, useAdmissionOptions, useCycles } from '@/components/admission/admission-kit';
import { useCounselors, useLeadSources } from '@/components/admission/lead-kit';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { ActionBar, FormGrid } from '@/components/form-layout';
import { ManagerPageGate } from '@/components/page-gate';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { displayName, displayUserName } from '@/lib/names';

/** A new enquiry (OWNER/ADMIN, P2-3.1): quick and phone-first. */
export default function NewLeadPage() {
  return (
    <ManagerPageGate page="admissionFollowUps">
      <NewLead />
    </ManagerPageGate>
  );
}

function NewLead() {
  const t = useTranslations('admissions.leads');
  const tf = useTranslations('admissions.leads.fields');
  const tform = useTranslations('admissions.leads.form');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const describe = useErrorMessage();
  const queryClient = useQueryClient();
  const { client } = useAuth();
  const me = useMeContext();
  const options = useAdmissionOptions();
  const cycles = useCycles();
  const sources = useLeadSources();
  const counselors = useCounselors(true);
  const [v, setV] = useState({
    phone: '',
    childName: '',
    guardianName: '',
    classLevelId: '',
    cycleId: '',
    sourceId: '',
    counselorUserId: '',
    nextFollowUpOn: '',
    note: '',
  });
  const [touched, setTouched] = useState(false);
  // A duplicate's id (OWNER/ADMIN are given it), checked as any id from outside the page is.
  const [duplicate, setDuplicate] = useState<{ id: string | null } | null>(null);
  const set = (key: keyof typeof v) => (value: string) => setV((old) => ({ ...old, [key]: value }));

  const create = useMutation({
    mutationFn: () =>
      client.api<AdmissionLeadDetail>('/admission/leads', {
        method: 'POST',
        json: {
          phone: v.phone,
          childName: v.childName,
          guardianName: v.guardianName || null,
          classLevelId: v.classLevelId,
          cycleId: v.cycleId || null,
          sourceId: v.sourceId,
          counselorUserId: v.counselorUserId || null,
          nextFollowUpOn: v.nextFollowUpOn || null,
          note: v.note || null,
        },
      }),
    onSuccess: (lead) => {
      void queryClient.invalidateQueries({ queryKey: ['admission-leads'] });
      toast.success(tform('created'));
      router.push(`/admission/leads/${idPart(lead.id)}`);
    },
    onError: (e) => {
      const code = errorCode(e);
      if (code === 'LEAD_DUPLICATE') {
        const body = (e as ApiError).body as { leadId?: string } | null;
        setDuplicate({ id: idParam(body?.leadId) });
        return;
      }
      if (code && t.has(`errors.${code}`)) toast.error(t(`errors.${code}`));
      else if (e instanceof ApiError && (e.status === 400 || e.status === 422))
        toast.error(tform('checkForm'));
      else toast.error(describe(e));
    },
  });

  if (options.isPending || sources.isPending) return <Skeleton className="h-96 rounded-xl" />;
  const phoneOk = normalizeBdPhone(v.phone) !== null;
  const problems: Record<string, string> = {};
  if (!v.phone.trim()) problems['phone'] = tform('required');
  else if (!phoneOk) problems['phone'] = tform('invalidPhone');
  if (!v.childName.trim()) problems['childName'] = tform('required');
  if (!v.classLevelId) problems['classLevelId'] = tform('required');
  if (!v.sourceId) problems['sourceId'] = tform('required');
  const shown = touched ? problems : {};
  const classCycles = (cycles.data ?? []).filter(
    (c) => c.status !== 'CLOSED' && c.classes.some((cc) => cc.classLevel.id === v.classLevelId),
  );

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        setDuplicate(null);
        if (Object.keys(problems).length === 0) create.mutate();
      }}
    >
      <SectionCard id="lead-who" title={tform('title')} hint={tform('hint')}>
        <FormGrid>
          <TextField
            id="lead-phone"
            label={tf('phone')}
            hint={tf('phoneHint')}
            value={v.phone}
            onChange={set('phone')}
            inputMode="tel"
            autoComplete="off"
            error={shown['phone']}
            required
            autoFocus
          />
          <TextField
            id="lead-child"
            label={tf('childName')}
            value={v.childName}
            onChange={set('childName')}
            error={shown['childName']}
            maxLength={120}
            required
          />
          <TextField
            id="lead-guardian"
            label={tf('guardianName')}
            value={v.guardianName}
            onChange={set('guardianName')}
            maxLength={120}
          />
          <SelectField
            id="lead-class"
            label={tf('classLevel')}
            value={v.classLevelId}
            onChange={(id) => setV((old) => ({ ...old, classLevelId: id, cycleId: '' }))}
            placeholder="—"
            options={(options.data?.classLevels ?? [])
              .filter((c) => c.isActive)
              .map((c) => ({ value: c.id, label: displayName(c.nameBn, c.nameEn, locale) }))}
            error={shown['classLevelId']}
            required
          />
          <SelectField
            id="lead-cycle"
            label={tf('cycle')}
            value={v.cycleId}
            onChange={set('cycleId')}
            placeholder={tf('anyCycle')}
            options={classCycles.map((c) => ({
              value: c.id,
              label: displayName(c.nameBn, c.nameEn, locale),
            }))}
            disabled={!v.classLevelId}
          />
          <SelectField
            id="lead-source"
            label={tf('source')}
            value={v.sourceId}
            onChange={set('sourceId')}
            placeholder="—"
            options={(sources.data ?? [])
              .filter((s) => s.isActive)
              .map((s) => ({ value: s.id, label: displayName(s.nameBn, s.nameEn, locale) }))}
            error={shown['sourceId']}
            required
          />
          <SelectField
            id="lead-counselor"
            label={tf('counselor')}
            value={v.counselorUserId}
            onChange={set('counselorUserId')}
            placeholder={tf('noCounselor')}
            options={(counselors.data ?? []).map((c) => ({
              value: c.userId,
              label: displayUserName(c, locale),
            }))}
          />
          <TextField
            id="lead-follow-up"
            label={tf('nextFollowUpOn')}
            type="date"
            value={v.nextFollowUpOn}
            onChange={set('nextFollowUpOn')}
            min={me.data?.today}
          />
          <TextField
            id="lead-note"
            label={tf('note')}
            value={v.note}
            onChange={set('note')}
            maxLength={2000}
            className="md:col-span-2 xl:col-span-3"
          />
        </FormGrid>
        {duplicate !== null && (
          <div
            className="bg-warning-soft text-warning flex flex-wrap items-center justify-between gap-3 rounded-lg p-3 text-sm"
            role="alert"
            data-testid="lead-duplicate"
          >
            <span>{tform('duplicate')}</span>
            {duplicate.id && (
              <ButtonLink
                size="sm"
                variant="outline"
                href={`/admission/leads/${idPart(duplicate.id)}`}
              >
                {tform('openDuplicate')}
              </ButtonLink>
            )}
          </div>
        )}
      </SectionCard>
      <ActionBar>
        <ButtonLink variant="outline" href="/admission/leads">
          {tform('cancel')}
        </ButtonLink>
        <Button type="submit" disabled={create.isPending} data-testid="save-lead">
          {tform('save')}
        </Button>
      </ActionBar>
    </form>
  );
}
