'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ADMISSION_LEAD_CONTACT_KINDS,
  ADMISSION_LEAD_LIMITS,
  ADMISSION_LEAD_SETTABLE_STAGES,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTime,
  isLiveLeadStage,
  normalizeBdPhone,
  stageAfterContact,
  type AdmissionLeadActivityKind,
  type AdmissionLeadContactKind,
  type AdmissionLeadDetail,
  type AdmissionLeadSettableStage,
} from '@jantrik/shared';
import {
  ArrowRightIcon,
  FileTextIcon,
  MessageSquareTextIcon,
  PencilIcon,
  PhoneIcon,
  RefreshCwIcon,
  SendIcon,
  UserRoundIcon,
  type LucideIcon,
} from 'lucide-react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { errorCode, useAdmissionOptions, useCycles } from '@/components/admission/admission-kit';
import {
  CallLink,
  FollowUpBadge,
  LeadNotFound,
  NoteField,
  STAGE_TONE,
  useCounselors,
  useLeadErrorToast,
  useLeadSources,
} from '@/components/admission/lead-kit';
import { ChoiceChip, SectionCard, SelectField, TextField } from '@/components/form-kit';
import { FormGrid } from '@/components/form-layout';
import { Pill } from '@/components/kit/pill';
import { PageGate } from '@/components/page-gate';
import { FormDialog } from '@/components/setup/setup-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button, ButtonLink } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { useAuth } from '@/lib/auth/auth-provider';
import { idParam, leadEditForm, leadEdits, progressChanges } from '@/lib/admission-leads';
import { idPart } from '@/lib/documents/ids';
import { useErrorMessage } from '@/lib/hooks';
import { displayName, displayUserName } from '@/lib/names';

/**
 * One enquiry (phase 2 item 3): its details, a call button, "log a contact", the stage and the
 * follow-up, the timeline; OWNER/ADMIN also edit, reassign and convert it to an application.
 */
export default function LeadPage() {
  return (
    <PageGate page="admissionFollowUps">
      <Lead />
    </PageGate>
  );
}

const KIND_ICON: Record<AdmissionLeadActivityKind, LucideIcon> = {
  CALL: PhoneIcon,
  VISIT: UserRoundIcon,
  MESSAGE: MessageSquareTextIcon,
  OTHER: SendIcon,
  CHANGE: RefreshCwIcon,
  CONVERTED: FileTextIcon,
};

/** The id in the address, checked first: anything but a UUID is "not found", with no API call. */
function Lead() {
  const id = idParam(useParams<{ id: string }>().id);
  return id ? <LeadView id={id} /> : <LeadNotFound />;
}

function LeadView({ id }: { id: string }) {
  const t = useTranslations('admissions.leads');
  const td = useTranslations('admissions.leads.detail');
  const locale = useLocale() as Locale;
  const describe = useErrorMessage();
  const queryClient = useQueryClient();
  const { client, session } = useAuth();
  const key = ['admission-lead', session?.tenant?.id, id];
  const lead = useQuery({
    queryKey: key,
    queryFn: () => client.api<AdmissionLeadDetail>(`/admission/leads/${idPart(id)}`),
  });
  const [progressOpen, setProgressOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);

  const changed = (l: AdmissionLeadDetail) => {
    queryClient.setQueryData(key, l);
    void queryClient.invalidateQueries({ queryKey: ['admission-leads'] });
    void queryClient.invalidateQueries({ queryKey: ['admission-lead-follow-ups'] });
  };
  // Someone changed the lead meanwhile (409 STALE): read it again.
  const reload = () => void queryClient.invalidateQueries({ queryKey: key });

  if (lead.isPending) return <Skeleton className="h-96 rounded-xl" />;
  if (!lead.data)
    return (
      <Alert>
        <AlertDescription>{describe(lead.error)}</AlertDescription>
      </Alert>
    );
  const l = lead.data;
  const applied = l.stage === 'APPLIED';
  const row = (label: string, value: string | null | undefined) =>
    value ? (
      <div className="flex flex-col">
        <dt className="text-muted-foreground text-sm">{label}</dt>
        <dd className="break-words whitespace-pre-wrap">{value}</dd>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          <h2 className="text-xl font-semibold break-words" data-testid="lead-name">
            {l.childName}
          </h2>
          <span className="flex flex-wrap items-center gap-2">
            <span data-testid="lead-stage" data-stage={l.stage}>
              <Pill tone={STAGE_TONE[l.stage]}>{t(`stage.${l.stage}`)}</Pill>
            </span>
            {isLiveLeadStage(l.stage) && <FollowUpBadge date={l.nextFollowUpOn} today={l.today} />}
          </span>
        </div>
        <CallLink phone={l.phone} name={l.childName} />
      </div>

      {!applied && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() => setProgressOpen(true)}
            data-testid="lead-progress"
          >
            <RefreshCwIcon aria-hidden />
            {td('progress')}
          </Button>
          {l.canManage && (
            <>
              <Button variant="outline" onClick={() => setEditOpen(true)} data-testid="lead-edit">
                <PencilIcon aria-hidden />
                {td('edit')}
              </Button>
              <ButtonLink
                href={`/admission/applications/new?lead=${idPart(l.id)}`}
                data-testid="lead-convert"
              >
                <ArrowRightIcon aria-hidden />
                {td('convert')}
              </ButtonLink>
            </>
          )}
        </div>
      )}
      {applied && l.application && (
        <div className="bg-success-soft flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
          <span>
            {td('applied', {
              no: formatIdentifier(l.application.applicationNo),
              date: l.appliedAt ? formatDate(l.appliedAt, locale) : '',
            })}
          </span>
          {l.canManage && (
            <ButtonLink
              variant="outline"
              href={`/admission/applications/${idPart(l.application.id)}`}
              data-testid="lead-application"
            >
              <FileTextIcon aria-hidden />
              {td('openApplication')}
            </ButtonLink>
          )}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-5">
          {!applied && <ContactForm lead={l} onDone={changed} />}
          <SectionCard id="lead-timeline" title={td('timeline')}>
            {l.activities.length === 0 ? (
              <p className="text-muted-foreground text-sm">{td('noActivity')}</p>
            ) : (
              <ol className="flex flex-col gap-4" data-testid="lead-activities">
                {l.activities.map((a) => {
                  const Icon = KIND_ICON[a.kind];
                  return (
                    <li key={a.id} className="flex gap-3">
                      <span className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full">
                        <Icon aria-hidden className="size-4" />
                      </span>
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-medium">{t(`kind.${a.kind}`)}</span>
                        <span className="text-muted-foreground text-sm">
                          {td('byAt', {
                            by: displayUserName(a.by, locale) || t('unnamed'),
                            date: formatDate(a.at, locale),
                            time: formatTime(a.at, locale),
                          })}
                        </span>
                        {a.stageBefore !== a.stageAfter && (
                          <span className="text-sm">
                            {td('stageChange', {
                              from: t(`stage.${a.stageBefore}`),
                              to: t(`stage.${a.stageAfter}`),
                            })}
                          </span>
                        )}
                        {a.note && <p className="break-words whitespace-pre-wrap">{a.note}</p>}
                        {a.nextFollowUpOn && (
                          <span className="text-muted-foreground text-sm">
                            {td('nextOn', { date: formatDate(a.nextFollowUpOn, locale) })}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {l.activitiesTotal > l.activities.length && (
              <p className="text-muted-foreground mt-4 text-sm" data-testid="lead-activities-cut">
                {td('activitiesCut', {
                  shown: formatCount(l.activities.length, locale),
                  total: formatCount(l.activitiesTotal, locale),
                })}
              </p>
            )}
          </SectionCard>
        </div>
        <SectionCard id="lead-details" title={td('details')}>
          <dl className="flex flex-col gap-3">
            {row(t('fields.guardianName'), l.guardianName)}
            {row(
              t('fields.classLevel'),
              displayName(l.classLevel.nameBn, l.classLevel.nameEn, locale),
            )}
            {row(
              t('fields.cycle'),
              l.cycle ? displayName(l.cycle.nameBn, l.cycle.nameEn, locale) : null,
            )}
            {row(t('fields.source'), displayName(l.source.nameBn, l.source.nameEn, locale))}
            {row(
              t('fields.counselor'),
              l.counselor ? displayUserName(l.counselor, locale) || t('unnamed') : t('unassigned'),
            )}
            {row(t('fields.note'), l.note)}
            {row(td('lostReason'), l.stage === 'LOST' ? l.lostReason : null)}
            {row(
              td('lastContact'),
              l.lastContactAt
                ? `${formatDate(l.lastContactAt, locale)}, ${formatTime(l.lastContactAt, locale)}`
                : null,
            )}
            {row(
              td('created'),
              td('createdBy', {
                date: formatDate(l.createdAt, locale),
                by: displayUserName(l.createdBy, locale) || t('unnamed'),
              }),
            )}
          </dl>
        </SectionCard>
      </div>

      {progressOpen && (
        <ProgressDialog
          lead={l}
          onStale={() => {
            reload();
            setProgressOpen(false);
          }}
          onClose={() => setProgressOpen(false)}
          onDone={(next) => {
            changed(next);
            setProgressOpen(false);
          }}
        />
      )}
      {editOpen && (
        <EditDialog
          lead={l}
          onStale={() => {
            reload();
            setEditOpen(false);
          }}
          onClose={() => setEditOpen(false)}
          onDone={(next) => {
            changed(next);
            setEditOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** "Log a contact" (P2-3.4): how, what came of it, the stage it leaves and the next follow-up. */
function ContactForm({
  lead,
  onDone,
}: {
  lead: AdmissionLeadDetail;
  onDone: (l: AdmissionLeadDetail) => void;
}) {
  const t = useTranslations('admissions.leads');
  const tc = useTranslations('admissions.leads.contact');
  const { client } = useAuth();
  const failed = useLeadErrorToast();
  const [kind, setKind] = useState<AdmissionLeadContactKind>('CALL');
  const [note, setNote] = useState('');
  const [stage, setStage] = useState<AdmissionLeadSettableStage | ''>('');
  const [lostReason, setLostReason] = useState('');
  const [nextOn, setNextOn] = useState('');
  const [touched, setTouched] = useState(false);
  const auto = stageAfterContact(lead.stage, kind);
  const after = stage || auto;
  const save = useMutation({
    mutationFn: () =>
      client.api<AdmissionLeadDetail>(`/admission/leads/${idPart(lead.id)}/contacts`, {
        method: 'POST',
        json: {
          kind,
          note,
          ...(stage ? { stage } : {}),
          lostReason: stage === 'LOST' ? lostReason : null,
          nextFollowUpOn: after === 'LOST' ? null : nextOn || null,
        },
      }),
    onSuccess: (l) => {
      onDone(l);
      setNote('');
      setStage('');
      setLostReason('');
      setNextOn('');
      setTouched(false);
      toast.success(tc('saved'));
    },
    onError: failed,
  });
  const noteMissing = !note.trim();
  const reasonMissing = stage === 'LOST' && !lostReason.trim();

  return (
    <SectionCard id="lead-contact" title={tc('title')} hint={tc('hint')}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (!noteMissing && !reasonMissing) save.mutate();
        }}
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{tc('kind')}</legend>
          <div className="flex flex-wrap gap-2">
            {ADMISSION_LEAD_CONTACT_KINDS.map((k) => (
              <ChoiceChip
                key={k}
                type="radio"
                name="contact-kind"
                checked={kind === k}
                onChange={() => setKind(k)}
              >
                {t(`kind.${k}`)}
              </ChoiceChip>
            ))}
          </div>
        </fieldset>
        <NoteField
          id="contact-note"
          label={tc('note')}
          hint={tc('noteHint')}
          value={note}
          onChange={setNote}
          maxLength={ADMISSION_LEAD_LIMITS.contactNote}
          error={touched && noteMissing ? t('form.required') : null}
          required
        />
        <FormGrid>
          <SelectField
            id="contact-stage"
            label={tc('stage')}
            value={stage}
            onChange={(v) => setStage(v as AdmissionLeadSettableStage | '')}
            placeholder={tc('autoStage', { stage: t(`stage.${auto}`) })}
            options={ADMISSION_LEAD_SETTABLE_STAGES.map((s) => ({
              value: s,
              label: t(`stage.${s}`),
            }))}
          />
          {after !== 'LOST' && (
            <TextField
              id="contact-next"
              label={t('fields.nextFollowUpOn')}
              hint={tc('nextHint')}
              type="date"
              value={nextOn}
              onChange={setNextOn}
              min={lead.today}
            />
          )}
        </FormGrid>
        {stage === 'LOST' && (
          <NoteField
            id="contact-lost-reason"
            label={tc('lostReason')}
            value={lostReason}
            onChange={setLostReason}
            maxLength={ADMISSION_LEAD_LIMITS.lostReason}
            error={touched && reasonMissing ? t('form.required') : null}
            required
          />
        )}
        <div className="flex justify-end">
          <Button type="submit" disabled={save.isPending} data-testid="save-contact">
            {tc('save')}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

/** The stage and the follow-up set by hand (a CHANGE on the timeline). */
function ProgressDialog({
  lead,
  onStale,
  onClose,
  onDone,
}: {
  lead: AdmissionLeadDetail;
  onStale: () => void;
  onClose: () => void;
  onDone: (l: AdmissionLeadDetail) => void;
}) {
  const t = useTranslations('admissions.leads');
  const tp = useTranslations('admissions.leads.progress');
  const { client } = useAuth();
  const failed = useLeadErrorToast();
  // The copy the dialog opened on, kept as it was: a refetch meanwhile (a reconnect, a contact
  // landing) must not change what is compared or sent, so any change since answers 409 STALE.
  const [base] = useState(lead);
  const [stage, setStage] = useState<AdmissionLeadSettableStage>(
    base.stage === 'APPLIED' ? 'CONTACTED' : base.stage,
  );
  const [lostReason, setLostReason] = useState(base.lostReason ?? '');
  const [nextOn, setNextOn] = useState<string>(base.nextFollowUpOn ?? '');
  const [touched, setTouched] = useState(false);
  const reasonMissing = stage === 'LOST' && !lostReason.trim();
  const save = useMutation({
    mutationFn: (json: NonNullable<ReturnType<typeof progressChanges>>) =>
      client.api<AdmissionLeadDetail>(`/admission/leads/${idPart(base.id)}/progress`, {
        method: 'POST',
        json: { ...json, updatedAt: base.updatedAt },
      }),
    onSuccess: (l) => {
      onDone(l);
      toast.success(tp('saved'));
    },
    onError: (e) => {
      failed(e);
      if (errorCode(e) === 'STALE') onStale();
    },
  });
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={tp('title')}
      description={tp('hint')}
      pending={save.isPending}
      submitLabel={tp('save')}
      testId="lead-progress-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (reasonMissing) return;
        // Only what changed: an overdue date the person left alone is not sent back.
        const changes = progressChanges(base, { stage, lostReason, nextOn });
        if (changes) save.mutate(changes);
        else onClose();
      }}
    >
      <SelectField
        id="progress-stage"
        label={tp('stage')}
        value={stage}
        onChange={(v) => setStage(v as AdmissionLeadSettableStage)}
        options={ADMISSION_LEAD_SETTABLE_STAGES.map((s) => ({ value: s, label: t(`stage.${s}`) }))}
      />
      {stage === 'LOST' ? (
        <NoteField
          id="progress-lost-reason"
          label={tp('lostReason')}
          value={lostReason}
          onChange={setLostReason}
          maxLength={ADMISSION_LEAD_LIMITS.lostReason}
          error={touched && reasonMissing ? t('form.required') : null}
          required
        />
      ) : (
        <div className="flex flex-col gap-2">
          <TextField
            id="progress-next"
            label={t('fields.nextFollowUpOn')}
            hint={tp('nextHint')}
            type="date"
            value={nextOn}
            onChange={setNextOn}
            min={base.today}
          />
          {nextOn && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="self-start"
              onClick={() => setNextOn('')}
            >
              {tp('clear')}
            </Button>
          )}
        </div>
      )}
    </FormDialog>
  );
}

/** OWNER/ADMIN: the details and the counselor (assign, reassign, unassign). */
function EditDialog({
  lead,
  onStale,
  onClose,
  onDone,
}: {
  lead: AdmissionLeadDetail;
  onStale: () => void;
  onClose: () => void;
  onDone: (l: AdmissionLeadDetail) => void;
}) {
  const t = useTranslations('admissions.leads');
  const tf = useTranslations('admissions.leads.fields');
  const te = useTranslations('admissions.leads.edit');
  const locale = useLocale() as Locale;
  const { client } = useAuth();
  const failed = useLeadErrorToast();
  const options = useAdmissionOptions();
  const cycles = useCycles();
  const sources = useLeadSources();
  const counselors = useCounselors(true);
  // The copy the dialog opened on, kept as it was: a refetch meanwhile (a reconnect, a contact
  // landing) must not change what is compared or sent, so any change since answers 409 STALE.
  const [base] = useState(lead);
  const [v, setV] = useState(() => leadEditForm(base));
  const [touched, setTouched] = useState(false);
  const set = (k: keyof typeof v) => (value: string) => setV((old) => ({ ...old, [k]: value }));
  const problems: Record<string, string> = {};
  if (!v.phone.trim()) problems['phone'] = t('form.required');
  else if (normalizeBdPhone(v.phone) === null) problems['phone'] = t('form.invalidPhone');
  if (!v.childName.trim()) problems['childName'] = t('form.required');
  const shown = touched ? problems : {};
  const save = useMutation({
    // Only the fields changed here, with the copy they were changed on (409 STALE if older).
    mutationFn: (changes: NonNullable<ReturnType<typeof leadEdits>>) =>
      client.api<AdmissionLeadDetail>(`/admission/leads/${idPart(base.id)}`, {
        method: 'PATCH',
        json: { ...changes, updatedAt: base.updatedAt },
      }),
    onSuccess: (l) => {
      onDone(l);
      toast.success(te('saved'));
    },
    onError: (e) => {
      failed(e);
      if (errorCode(e) === 'STALE') onStale();
    },
  });
  const classCycles = (cycles.data ?? []).filter(
    (c) => c.status !== 'CLOSED' && c.classes.some((cc) => cc.classLevel.id === v.classLevelId),
  );
  // The lead's own source and class stay choosable when turned off since.
  const sourceOptions = (sources.data ?? [])
    .filter((s) => s.isActive || s.id === base.source.id)
    .map((s) => ({ value: s.id, label: displayName(s.nameBn, s.nameEn, locale) }));
  const classOptions = (options.data?.classLevels ?? [])
    .filter((c) => c.isActive || c.id === base.classLevel.id)
    .map((c) => ({ value: c.id, label: displayName(c.nameBn, c.nameEn, locale) }));
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={te('title')}
      pending={save.isPending}
      submitLabel={te('save')}
      testId="lead-edit-dialog"
      noValidate
      onSubmit={() => {
        setTouched(true);
        if (Object.keys(problems).length > 0) return;
        const changes = leadEdits(base, v);
        if (changes) save.mutate(changes);
        else onClose();
      }}
    >
      <TextField
        id="edit-phone"
        label={tf('phone')}
        value={v.phone}
        onChange={set('phone')}
        inputMode="tel"
        error={shown['phone']}
        required
      />
      <TextField
        id="edit-child"
        label={tf('childName')}
        value={v.childName}
        onChange={set('childName')}
        maxLength={ADMISSION_LEAD_LIMITS.name}
        error={shown['childName']}
        required
      />
      <TextField
        id="edit-guardian"
        label={tf('guardianName')}
        value={v.guardianName}
        onChange={set('guardianName')}
        maxLength={ADMISSION_LEAD_LIMITS.name}
      />
      <SelectField
        id="edit-class"
        label={tf('classLevel')}
        value={v.classLevelId}
        onChange={(id) => setV((old) => ({ ...old, classLevelId: id, cycleId: '' }))}
        options={classOptions}
        required
      />
      <SelectField
        id="edit-cycle"
        label={tf('cycle')}
        value={v.cycleId}
        onChange={set('cycleId')}
        placeholder={tf('anyCycle')}
        options={classCycles.map((c) => ({
          value: c.id,
          label: displayName(c.nameBn, c.nameEn, locale),
        }))}
      />
      <SelectField
        id="edit-source"
        label={tf('source')}
        value={v.sourceId}
        onChange={set('sourceId')}
        options={sourceOptions}
        required
      />
      <SelectField
        id="edit-counselor"
        label={tf('counselor')}
        value={v.counselorUserId}
        onChange={set('counselorUserId')}
        placeholder={tf('noCounselor')}
        options={(counselors.data ?? []).map((c) => ({
          value: c.userId,
          label: displayUserName(c, locale),
        }))}
      />
      <NoteField
        id="edit-note"
        label={tf('note')}
        value={v.note}
        onChange={set('note')}
        maxLength={ADMISSION_LEAD_LIMITS.note}
      />
    </FormDialog>
  );
}
