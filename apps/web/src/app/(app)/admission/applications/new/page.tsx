'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  effectiveAdmissionFields,
  formatIdentifier,
  splitLeadName,
  type AdmissionApplicationDetail,
  type AdmissionLeadConverted,
  type AdmissionLeadDetail,
} from '@jantrik/shared';
import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { toast } from 'sonner';
import { errorCode, useCycles } from '@/components/admission/admission-kit';
import { LeadNotFound } from '@/components/admission/lead-kit';
import {
  ApplicationFields,
  applicationPayload,
  emptyApplication,
  localProblems,
  serverProblems,
  type ApplicationValues,
} from '@/components/admission/application-form';
import { SectionCard, SelectField } from '@/components/form-kit';
import { ActionBar } from '@/components/form-layout';
import { ContextGate, PageGate } from '@/components/page-gate';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { idParam } from '@/lib/admission-leads';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useErrorMessage } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { managerGate } from '@/lib/navigation';

/**
 * A walk-in or paper application typed by staff (decision P3-J). With `?lead=<id>` it converts an
 * admission enquiry (phase 2 item 3, P2-3.7): pre-filled from it, only its class in an open cycle.
 */
export default function NewApplicationPage() {
  return (
    <PageGate page="admission">
      <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
        <NewApplicationFrom />
      </Suspense>
    </PageGate>
  );
}

/**
 * `?lead=` must be an id, checked before anything is asked: otherwise "not found", no call.
 * Converting an enquiry is the admission CRM's (module ADMISSION_CRM): while it is off, the
 * locked-module page.
 */
function NewApplicationFrom() {
  const raw = useSearchParams().get('lead');
  if (raw === null) return <NewApplication lead={null} />;
  const leadId = idParam(raw);
  return (
    <ContextGate {...managerGate('admissionFollowUps')}>
      {leadId ? <FromLead id={leadId} /> : <LeadNotFound />}
    </ContextGate>
  );
}

/** The enquiry being converted, read first; an applied one points to its application. */
function FromLead({ id }: { id: string }) {
  const tc = useTranslations('admissions.leads.convert');
  const describe = useErrorMessage();
  const { client, session } = useAuth();
  const lead = useQuery({
    queryKey: ['admission-lead', session?.tenant?.id, id],
    queryFn: () => client.api<AdmissionLeadDetail>(`/admission/leads/${idPart(id)}`),
  });
  if (lead.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!lead.data)
    return (
      <Alert>
        <AlertDescription>{describe(lead.error)}</AlertDescription>
      </Alert>
    );
  if (lead.data.stage === 'APPLIED')
    return (
      <div className="bg-card flex flex-col items-start gap-3 rounded-xl border p-6">
        <p>{tc('already')}</p>
        {lead.data.application && (
          <ButtonLink href={`/admission/applications/${idPart(lead.data.application.id)}`}>
            {tc('openApplication', {
              no: formatIdentifier(lead.data.application.applicationNo),
            })}
          </ButtonLink>
        )}
      </div>
    );
  return <NewApplication lead={lead.data} />;
}

/** The form's first values from an enquiry: names, the guardian, the phone and the note. */
function valuesFromLead(lead: AdmissionLeadDetail): ApplicationValues {
  const child = splitLeadName(lead.childName);
  const guardian = splitLeadName(lead.guardianName);
  return {
    ...emptyApplication,
    nameBn: child.bn,
    nameEn: child.en,
    guardianNameBn: guardian.bn,
    guardianNameEn: guardian.en,
    phone: lead.phone.replace(/^\+880/, '0'),
    staffNote: lead.note ?? '',
  };
}

function NewApplication({ lead }: { lead: AdmissionLeadDetail | null }) {
  const tf = useTranslations('admissions.staff.form');
  const tl = useTranslations('admissions.leads');
  const td = useTranslations('admissions.staff.detail');
  const ta = useTranslations('admission');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const describe = useErrorMessage();
  const queryClient = useQueryClient();
  const { client } = useAuth();
  const cycles = useCycles();
  const [cycleClassId, setCycleClassId] = useState('');
  const [values, setValues] = useState(() => (lead ? valuesFromLead(lead) : emptyApplication));
  const [touched, setTouched] = useState(false);

  const create = useMutation({
    mutationFn: async (classId: string): Promise<{ id: string; applicationNo: string }> => {
      const json = { cycleClassId: classId, ...applicationPayload(values) };
      if (!lead) {
        return client.api<AdmissionApplicationDetail>('/admission/applications', {
          method: 'POST',
          json,
        });
      }
      const done = await client.api<AdmissionLeadConverted>(
        `/admission/leads/${idPart(lead.id)}/convert`,
        {
          method: 'POST',
          json,
        },
      );
      return done.application;
    },
    onSuccess: (a) => {
      void queryClient.invalidateQueries({ queryKey: ['admission-applications'] });
      void queryClient.invalidateQueries({ queryKey: ['admission-cycles'] });
      if (lead) {
        void queryClient.invalidateQueries({ queryKey: ['admission-leads'] });
        void queryClient.invalidateQueries({ queryKey: ['admission-lead'] });
        void queryClient.invalidateQueries({ queryKey: ['admission-lead-follow-ups'] });
      }
      toast.success(tf('created', { no: formatIdentifier(a.applicationNo) }));
      router.push(`/admission/applications/${idPart(a.id)}`);
    },
    onError: (e) => {
      const code = errorCode(e);
      if (lead && code && tl.has(`errors.${code}`)) toast.error(tl(`errors.${code}`));
      else if (code === 'ADMISSION_DUPLICATE') {
        const no = (e as ApiError).body as { applicationNo?: string } | null;
        toast.error(td('duplicate', { no: formatIdentifier(no?.applicationNo ?? '') }));
      } else if (code === 'ADMISSION_PHONE_CAP') toast.error(td('phoneCap'));
      else if (code === 'ADMISSION_FIELDS_REQUIRED') toast.error(td('fieldsRequired'));
      else if (e instanceof ApiError && (e.status === 400 || e.status === 422))
        toast.error(td('checkForm'));
      else toast.error(describe(e));
    },
  });

  if (cycles.isPending) return <Skeleton className="h-96 rounded-xl" />;
  // An enquiry becomes an application only in its class, in an open cycle (its own, if it names one).
  const usable = lead
    ? (cycles.data ?? [])
        .filter((c) => c.status === 'OPEN' && (!lead.cycle || c.id === lead.cycle.id))
        .map((c) => ({
          ...c,
          classes: c.classes.filter((cc) => cc.isOpen && cc.classLevel.id === lead.classLevel.id),
        }))
    : (cycles.data ?? []);
  const choices = usable.flatMap((c) =>
    c.classes.map((cc) => ({
      cycle: c,
      value: cc.id,
      label: `${displayName(c.nameBn, c.nameEn, locale)} — ${displayName(
        cc.classLevel.nameBn,
        cc.classLevel.nameEn,
        locale,
      )}${cc.studyGroup ? ` · ${displayName(cc.studyGroup.nameBn, cc.studyGroup.nameEn, locale)}` : ''}`,
    })),
  );
  const fromLead = lead && (
    <p
      className="text-muted-foreground flex flex-wrap items-center gap-2 text-sm"
      data-testid="from-lead"
    >
      <Link
        href={`/admission/leads/${idPart(lead.id)}`}
        className="inline-flex items-center gap-1 underline"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        {tl('convert.from', { name: lead.childName })}
      </Link>
    </p>
  );
  if (choices.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        {fromLead}
        <p className="bg-card text-muted-foreground rounded-xl border p-6 text-center">
          {lead
            ? tl('convert.noCycle', {
                class: displayName(lead.classLevel.nameBn, lead.classLevel.nameEn, locale),
              })
            : tf('noOpenCycle')}
        </p>
      </div>
    );
  }
  const only = lead && choices.length === 1 ? choices[0]!.value : null;
  const chosenId = cycleClassId || only || '';
  const chosen = choices.find((c) => c.value === chosenId)?.cycle ?? null;
  const settings = chosen ? effectiveAdmissionFields(chosen.fields, chosen.collectPhoto) : null;
  const local = touched ? localProblems(values, ta('errorRequired')) : {};
  const errors = {
    ...serverProblems(create.error, ta('errorInvalid'), ta('errorRequired')),
    ...local,
  };
  const blocked = !chosenId || Object.keys(localProblems(values, 'x')).length > 0;

  return (
    <form
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (!blocked) create.mutate(chosenId);
      }}
    >
      {fromLead}
      <SectionCard id="application-class" title={tf('class')}>
        <SelectField
          id="cycleClassId"
          label={tf('class')}
          value={chosenId}
          onChange={setCycleClassId}
          placeholder={tf('chooseClass')}
          options={choices.map(({ value, label }) => ({ value, label }))}
          error={touched && !chosenId ? ta('errorRequired') : errors['cycleClassId']}
          required
        />
      </SectionCard>
      <ApplicationFields values={values} onChange={setValues} errors={errors} settings={settings} />
      <ActionBar>
        <Button type="submit" disabled={create.isPending} data-testid="save-application">
          {tf('submit')}
        </Button>
      </ActionBar>
    </form>
  );
}
