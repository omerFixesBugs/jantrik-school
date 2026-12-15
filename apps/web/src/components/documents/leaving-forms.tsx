'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CHOSEN_REVOKE_REASONS,
  LEAVE_STATUSES,
  foldText,
  tcDuesReasonOk,
  tcDuesReview,
  formatCount,
  formatDate,
  formatIdentifier,
  formatTaka,
  parseGpa,
  toAsciiDigits,
  type DocumentData,
  type DocumentTemplateDetail,
  type DocumentTemplateItem,
  type IssuedDocumentDetail,
  type IssuedDocumentPrint,
  type LeaveStatus,
  type PrintTemplate,
  type TcCheck,
  type TcDetails,
  type TestimonialDetails,
  type TestimonialRequestDetails,
  type DocumentRequestView,
} from '@jantrik/shared';
import { ChevronLeftIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { MarksheetReprint } from '@/components/exams/report-card';
import { SectionCard, SelectField, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { documentKeys, useDocumentError } from '@/lib/documents/api';
import { useMeContext } from '@/lib/hooks';
import { displayName } from '@/lib/names';
import { PaperPrint } from './paper-print';

// Transfer certificates and testimonials in the web app (sprint 1 P9b, docs/documents.md): the TC
// wizard (leaving, details, dues, preview, issue, print), the testimonial form (board details,
// preview, issue, print) and printing an issued paper again. OWNER and ADMIN only. The wording of
// both papers is a draft (P8-P): the pages say so.

export const registerKey = (tenantId: string | undefined) => [
  ...documentKeys.all(tenantId),
  'register',
];

export function BackLink({ label }: { label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.back()}
      className="text-muted-foreground hover:text-foreground inline-flex min-h-(--control-h) items-center gap-1 self-start text-sm"
    >
      <ChevronLeftIcon aria-hidden className="size-4 rtl:rotate-180" />
      {label}
    </button>
  );
}

export function DraftNote() {
  const t = useTranslations('documents.leaving');
  return (
    <p className="text-muted-foreground text-sm" data-testid="leaving-draft">
      {t('draft')}
    </p>
  );
}

/** The kind's templates (live ones), the default first, and the chosen one's layout. */
export function useLeavingTemplate(kind: 'TC' | 'TESTIMONIAL', wanted: string | null) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const list = useQuery({
    queryKey: documentKeys.templates(tenantId, kind, false),
    queryFn: () => client.api<DocumentTemplateItem[]>(`/documents/templates?kind=${kind}`),
    enabled: !!tenantId,
  });
  const items = [...(list.data ?? [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const [chosen, setChosen] = useState<string>('');
  const id = chosen || (wanted && items.some((i) => i.id === wanted) ? wanted : items[0]?.id) || '';
  const detail = useQuery({
    queryKey: [...documentKeys.all(tenantId), 'template', id],
    queryFn: () => client.api<DocumentTemplateDetail>(`/documents/templates/${id}`),
    enabled: !!id,
    // Switching design keeps the last one on screen until the new one arrives.
    placeholderData: keepPreviousData,
  });
  return { list, items, id, setChosen, template: detail.data, detail };
}

function asPrintTemplate(t: DocumentTemplateDetail): PrintTemplate {
  return {
    id: t.id,
    version: t.version,
    kind: t.kind,
    name: t.name,
    locale: t.locale,
    page: t.page,
    orientation: t.orientation,
    sheet: t.sheet,
    front: t.front,
    back: t.back,
  };
}

export function NoTemplate({ kind }: { kind: 'TC' | 'TESTIMONIAL' }) {
  const t = useTranslations('documents.leaving');
  return (
    <Alert data-testid="leaving-no-template">
      <AlertDescription className="flex flex-col gap-2">
        <span>{kind === 'TC' ? t('noTemplateTc') : t('noTemplateTestimonial')}</span>
        <Link href="/documents" className="text-primary-ink underline">
          {t('openDocuments')}
        </Link>
      </AlertDescription>
    </Alert>
  );
}

export function TemplatePicker({
  items,
  value,
  onChange,
}: {
  items: DocumentTemplateItem[];
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations('documents.leaving');
  if (items.length < 2) return null;
  return (
    <SelectField
      id="leaving-template"
      label={t('template')}
      value={value}
      onChange={onChange}
      options={items.map((i) => ({ value: i.id, label: i.name }))}
    />
  );
}

/** The revocation reason and note of a reissue. */
function ReissueFields({
  reason,
  note,
  onReason,
  onNote,
}: {
  reason: string;
  note: string;
  onReason: (v: string) => void;
  onNote: (v: string) => void;
}) {
  const t = useTranslations('documents.leaving');
  const tr = useTranslations('documents.register');
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <SelectField
        id="leaving-revoke-reason"
        label={t('revokeReason')}
        value={reason}
        onChange={onReason}
        options={CHOSEN_REVOKE_REASONS.map((r) => ({ value: r, label: tr(`reason.${r}`) }))}
      />
      <TextField
        id="leaving-revoke-note"
        label={t('revokeNote')}
        value={note}
        onChange={onNote}
        maxLength={500}
      />
    </div>
  );
}

/** The old document of a reissue (its snapshot pre-fills the form). */
function useReissueOf(id: string | null) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: [...registerKey(tenantId), 'detail', id],
    queryFn: () => client.api<IssuedDocumentDetail>(`/documents/issued/${id}`),
    enabled: !!tenantId && !!id,
  });
}

/** A guardian's request the paper answers (DR-A): its details prefill the form. */
function useRequestOf(id: string | null) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: ['documents', tenantId, 'requests', 'one', id],
    queryFn: () => client.api<DocumentRequestView>(`/documents/requests/${id}`),
    enabled: !!tenantId && !!id,
  });
}

/** One student's values for the kind (the preview), as the designer's preview gets them. */
function usePreviewData(kind: 'TC' | 'TESTIMONIAL', studentId: string) {
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  return useQuery({
    queryKey: [...documentKeys.all(tenantId), 'preview-data', kind, studentId],
    queryFn: () =>
      client.api<DocumentData>(`/documents/preview-data?kind=${kind}&studentId=${studentId}`),
    enabled: !!tenantId && !!studentId,
  });
}

function Issued({ paper }: { paper: IssuedDocumentPrint }) {
  const t = useTranslations('documents.leaving');
  return (
    <div className="flex flex-col gap-3" data-testid="leaving-issued">
      <p className="text-success text-sm" role="status">
        {t('issued', { serial: formatIdentifier(paper.serial) })}
      </p>
      <PaperPrint
        template={paper.template}
        data={paper.data}
        verifyUrl={paper.verifyUrl}
        unchanged={paper.unchanged}
        serial={paper.serial}
      />
    </div>
  );
}

// ─────────────────────────────── The TC wizard ───────────────────────────────

type TcStep = 'leaving' | 'details' | 'dues' | 'preview';

export function TcWizard() {
  const t = useTranslations('documents.leaving');
  const locale = useLocale() as Locale;
  const params = useSearchParams();
  const studentId = params.get('studentId') ?? '';
  const reissueId = params.get('reissue');
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const tenantId = session?.tenant?.id;
  const me = useMeContext();
  const old = useReissueOf(reissueId);
  const tpl = useLeavingTemplate('TC', old.data?.templateId ?? null);
  const preview = usePreviewData('TC', studentId);
  const check = useQuery({
    queryKey: [...documentKeys.all(tenantId), 'tc-check', studentId],
    queryFn: () => client.api<TcCheck>(`/documents/tc/check?studentId=${studentId}`),
    enabled: !!tenantId && !!studentId,
    // The dues the person answers stay put: refetched only after a DUES_CHANGED (item 2).
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
  const [paper, setPaper] = useState<IssuedDocumentPrint | null>(null);
  const c = check.data;
  const name = c ? displayName(c.student.nameBn, c.student.nameEn, locale) : '';
  const header = (
    <SectionCard
      id="tc-wizard"
      title={reissueId ? t('tc.titleReissue') : t('tc.title')}
      hint={c ? `${name} · ${formatIdentifier(c.student.code)}` : undefined}
    >
      <DraftNote />
    </SectionCard>
  );

  if (!studentId) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('noStudent')}</AlertDescription>
      </Alert>
    );
  }
  if (check.isError || tpl.list.isError || preview.isError || old.isError) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        <Alert variant="destructive">
          <AlertDescription>
            {explain(check.error ?? tpl.list.error ?? preview.error ?? old.error)}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!c || !tpl.list.data || !preview.data || (reissueId && !old.data) || !me.data) {
    return <Skeleton className="rounded-card h-72" />;
  }
  if (tpl.items.length === 0) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <NoTemplate kind="TC" />
      </div>
    );
  }
  if (!tpl.template) return <Skeleton className="rounded-card h-72" />;
  if (paper) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <Issued paper={paper} />
      </div>
    );
  }
  if (c.liveTc && !reissueId) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <Alert data-testid="tc-live">
          <AlertDescription className="flex flex-col gap-2">
            <span>{t('tc.liveExists', { name, serial: formatIdentifier(c.liveTc.serial) })}</span>
            <Link href="/documents/register" className="text-primary-ink underline">
              {t('openRegister')}
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <BackLink label={t('back')} />
      {header}
      <TcSteps
        studentId={studentId}
        reissueId={reissueId}
        check={c}
        refetchCheck={() => check.refetch()}
        tpl={tpl}
        template={tpl.template}
        preview={preview.data}
        oldTc={old.data?.data.tc ?? null}
        today={me.data.today}
        onIssued={setPaper}
      />
    </div>
  );
}

/** The wizard's steps, once everything it needs has loaded (its fields start from it). */
function TcSteps({
  studentId,
  reissueId,
  check: c,
  refetchCheck,
  tpl,
  template,
  preview,
  oldTc,
  today,
  onIssued,
}: {
  studentId: string;
  reissueId: string | null;
  check: TcCheck;
  refetchCheck: () => Promise<unknown>;
  tpl: ReturnType<typeof useLeavingTemplate>;
  template: DocumentTemplateDetail;
  preview: DocumentData;
  oldTc: TcDetails | null;
  today: string;
  onIssued: (paper: IssuedDocumentPrint) => void;
}) {
  const t = useTranslations('documents.leaving');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const tenantId = session?.tenant?.id;
  const active = c.student.status === 'ACTIVE';
  const tplLocale = template.locale;
  const last = c.lastEnrolment;

  const [step, setStep] = useState<TcStep>(active ? 'leaving' : 'details');
  const [status, setStatus] = useState<LeaveStatus>('TRANSFERRED');
  const [leftOn, setLeftOn] = useState(today);
  const [reason, setReason] = useState('');
  const [conduct, setConduct] = useState(oldTc?.conduct ?? '');
  const [lastClass, setLastClass] = useState(
    oldTc?.lastClass ?? (last ? (tplLocale === 'en' ? last.classEn : last.classBn) : ''),
  );
  const [lastExam, setLastExam] = useState(oldTc?.lastExam ?? '');
  const [remarks, setRemarks] = useState(oldTc?.remarks ?? '');
  const [duesReason, setDuesReason] = useState('');
  const [revokeReason, setRevokeReason] = useState<string>('WRONG_DATA');
  const [revokeNote, setRevokeNote] = useState('');
  const [duesNotice, setDuesNotice] = useState<string | null>(null);
  /**
   * The balance the person saw and went on with on the dues step, and the only one the TC sends
   * (review round 1 of #57, item 2): a refetch that moves the balance shows the step again.
   */
  const [acknowledged, setAcknowledged] = useState<number | undefined>(undefined);

  const steps: TcStep[] = [
    ...(active ? (['leaving'] as const) : []),
    'details',
    ...(c.balance ? (['dues'] as const) : []),
    'preview',
  ];
  const review = tcDuesReview(c.balance, acknowledged);
  const shown: TcStep = review === 'CHANGED' ? 'dues' : step;
  const at = steps.indexOf(shown);
  const go = (delta: 1 | -1) => {
    if (shown === 'dues' && delta === 1) {
      setAcknowledged(c.balance?.paisa);
      setDuesNotice(null);
    }
    setStep(steps[at + delta] ?? shown);
  };

  const balance = c.balance?.paisa ?? null;
  const duesOk = tcDuesReasonOk(balance, duesReason);
  const ready = (review === 'NONE' || review === 'OK') && duesOk;
  const notice = review === 'CHANGED' ? t('tc.duesChanged') : duesNotice;

  const leftBefore = c.student;
  const details: TcDetails = useMemo(
    () => ({
      leftOn: active ? leftOn || null : leftBefore.leftOn,
      leaveStatus: active ? status : (leftBefore.status as LeaveStatus),
      leaveReason: active ? foldText(reason) || null : leftBefore.leaveReason,
      conduct: foldText(conduct),
      lastClass: foldText(lastClass),
      lastExam: foldText(lastExam) || null,
      remarks: foldText(remarks) || null,
      balancePaisa: balance,
      duesReason: balance ? foldText(duesReason) || null : null,
    }),
    [
      active,
      leftOn,
      status,
      reason,
      conduct,
      lastClass,
      lastExam,
      remarks,
      balance,
      duesReason,
      leftBefore,
    ],
  );
  // One object per change, so the preview's images and faces are not loaded again on every render.
  const previewData = useMemo(
    () => ({ ...preview, enrolment: preview.enrolment ?? enrolmentOf(c), tc: details }),
    [preview, c, details],
  );
  const printTemplate = useMemo(() => asPrintTemplate(template), [template]);

  const issue = useMutation({
    mutationFn: () => {
      const json = {
        templateId: tpl.id,
        ...(active ? { leaving: { status, leftOn, reason: reason.trim() || null } } : {}),
        conduct: details.conduct,
        lastClass: details.lastClass,
        lastExam: details.lastExam,
        remarks: details.remarks,
        // Only what the person acknowledged on the dues step (item 2).
        expectedBalancePaisa: c.balance ? (acknowledged ?? null) : null,
        duesReason: details.duesReason,
      };
      return reissueId
        ? client.api<IssuedDocumentPrint>(`/documents/tc/${reissueId}/reissue`, {
            method: 'POST',
            json: { ...json, reason: revokeReason, note: revokeNote.trim() || null },
          })
        : client.api<IssuedDocumentPrint>('/documents/tc', {
            method: 'POST',
            json: { studentId, ...json },
          });
    },
    onSuccess: async (p) => {
      onIssued(p);
      await queryClient.invalidateQueries({ queryKey: registerKey(tenantId) });
    },
    onError: async (e) => {
      // The dues changed meanwhile: show them again (the person answers the new balance).
      if (e instanceof ApiError && e.code === 'DUES_CHANGED') {
        await refetchCheck();
        setDuesReason('');
        setDuesNotice(t('tc.duesChanged'));
        setStep('dues');
      }
    },
  });

  const name = displayName(c.student.nameBn, c.student.nameEn, locale);
  const nav = (canNext: boolean) => (
    <div className="flex flex-wrap justify-between gap-2">
      <Button variant="outline" disabled={at <= 0} onClick={() => go(-1)} data-testid="tc-prev">
        {t('previous')}
      </Button>
      <Button disabled={!canNext} onClick={() => go(1)} data-testid="tc-next">
        {t('next')}
      </Button>
    </div>
  );
  const stepTitle = `${t('stepOf', {
    step: formatCount(at + 1, locale),
    steps: formatCount(steps.length, locale),
  })} · ${t(`steps.${step}`)}`;

  return (
    <>
      {shown === 'leaving' && (
        <SectionCard id="tc-step-leaving" title={stepTitle} hint={t('tc.leavingHint')}>
          <div className="grid gap-3 sm:grid-cols-3">
            <SelectField
              id="tc-status"
              label={t('tc.status')}
              value={status}
              onChange={(v) => setStatus(v as LeaveStatus)}
              options={LEAVE_STATUSES.map((s) => ({ value: s, label: t(`statuses.${s}`) }))}
            />
            <TextField
              id="tc-left-on"
              type="date"
              label={t('tc.leftOn')}
              value={leftOn}
              onChange={setLeftOn}
              required
            />
            <TextField
              id="tc-reason"
              label={t('tc.reason')}
              value={reason}
              onChange={setReason}
              maxLength={500}
            />
          </div>
          {nav(!!leftOn)}
        </SectionCard>
      )}
      {shown === 'details' && (
        <SectionCard id="tc-step-details" title={stepTitle}>
          {!active && (
            <p className="text-muted-foreground text-sm" data-testid="tc-already-left">
              {t('tc.alreadyLeft', {
                name,
                status: t(`statuses.${c.student.status as LeaveStatus}`),
                date: c.student.leftOn ? formatDate(c.student.leftOn, locale, 'long') : '—',
              })}
            </p>
          )}
          {reissueId && (
            <ReissueFields
              reason={revokeReason}
              note={revokeNote}
              onReason={setRevokeReason}
              onNote={setRevokeNote}
            />
          )}
          <TemplatePicker items={tpl.items} value={tpl.id} onChange={tpl.setChosen} />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              id="tc-conduct"
              label={t('tc.conduct')}
              hint={t('tc.conductHint')}
              value={conduct}
              onChange={setConduct}
              maxLength={120}
              required
            />
            <TextField
              id="tc-last-class"
              label={t('tc.lastClass')}
              value={lastClass}
              onChange={setLastClass}
              maxLength={120}
              required
            />
            <TextField
              id="tc-last-exam"
              label={t('tc.lastExam')}
              value={lastExam}
              onChange={setLastExam}
              maxLength={120}
            />
            <TextField
              id="tc-remarks"
              label={t('tc.remarks')}
              value={remarks}
              onChange={setRemarks}
              maxLength={500}
            />
          </div>
          {c.publishedExams.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('tc.lastExamPick')}</span>
              {c.publishedExams.map((e) => (
                <Button
                  key={e.id}
                  variant="outline"
                  size="sm"
                  onClick={() => setLastExam(tplLocale === 'en' ? e.nameEn : e.nameBn)}
                >
                  {tplLocale === 'en' ? e.nameEn : e.nameBn}
                </Button>
              ))}
            </div>
          )}
          {nav(!!conduct.trim() && !!lastClass.trim())}
        </SectionCard>
      )}
      {shown === 'dues' && c.balance && (
        <SectionCard id="tc-step-dues" title={stepTitle}>
          {notice && (
            <Alert className="border-warning/40 bg-warning-soft" data-testid="tc-dues-changed">
              <AlertDescription>{notice}</AlertDescription>
            </Alert>
          )}
          {c.pending && (c.pending.onlineDues > 0 || c.pending.submissions > 0) && (
            <Alert data-testid="tc-dues-pending">
              <AlertDescription className="flex flex-col gap-1">
                {c.pending.onlineDues > 0 && (
                  <span>
                    {t('tc.pendingOnline', { count: formatCount(c.pending.onlineDues, locale) })}
                  </span>
                )}
                {c.pending.submissions > 0 && (
                  <span>
                    {t('tc.pendingSubmissions', {
                      count: formatCount(c.pending.submissions, locale),
                      amount: formatTaka(c.pending.submissionsPaisa, locale),
                    })}
                  </span>
                )}
              </AlertDescription>
            </Alert>
          )}
          <p className="text-lg font-semibold" data-testid="tc-dues-balance">
            {t('tc.balance', { amount: formatTaka(c.balance.paisa, locale) })}
          </p>
          {c.balance.paisa === 0 ? (
            <p className="text-success text-sm" data-testid="tc-dues-paid">
              {t('tc.duesPaid')}
            </p>
          ) : (
            <>
              <Alert className="border-warning/40 bg-warning-soft" data-testid="tc-dues-warning">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription>
                  {t('tc.duesWarning', { amount: formatTaka(c.balance.paisa, locale) })}
                </AlertDescription>
              </Alert>
              <TextField
                id="tc-dues-reason"
                label={t('tc.duesReason')}
                value={duesReason}
                onChange={setDuesReason}
                maxLength={500}
                required
                error={
                  duesReason.trim() && !tcDuesReasonOk(c.balance.paisa, duesReason)
                    ? t('tc.duesReasonShort')
                    : null
                }
              />
            </>
          )}
          {nav(duesOk)}
        </SectionCard>
      )}
      {shown === 'preview' && (
        <SectionCard id="tc-step-preview" title={stepTitle} hint={t('preview')}>
          {issue.isError &&
            !(issue.error instanceof ApiError && issue.error.code === 'DUES_CHANGED') && (
              <Alert variant="destructive" data-testid="leaving-error">
                <AlertDescription>{explain(issue.error)}</AlertDescription>
              </Alert>
            )}
          <PaperPrint
            template={printTemplate}
            data={previewData}
            verifyUrl={null}
            unchanged={null}
            actions={
              <>
                <Button variant="outline" onClick={() => go(-1)} data-testid="tc-prev">
                  {t('previous')}
                </Button>
                <Button
                  onClick={() => issue.mutate()}
                  disabled={issue.isPending || !ready}
                  data-testid="tc-issue"
                >
                  {reissueId ? t('tc.reissue') : t('tc.issue')}
                </Button>
              </>
            }
          />
        </SectionCard>
      )}
    </>
  );
}

/** The preview's class when this year has no enrolment (a leaver of an earlier year). */
function enrolmentOf(c: TcCheck): DocumentData['enrolment'] {
  const e = c.lastEnrolment;
  return e
    ? {
        year: e.year,
        classBn: e.classBn,
        classEn: e.classEn,
        section: e.section,
        groupBn: null,
        groupEn: null,
        shiftBn: null,
        shiftEn: null,
        roll: e.roll,
      }
    : null;
}

// ─────────────────────────────── The testimonial form ───────────────────────────────

export function TestimonialForm() {
  const t = useTranslations('documents.leaving');
  const locale = useLocale() as Locale;
  const params = useSearchParams();
  const studentId = params.get('studentId') ?? '';
  const reissueId = params.get('reissue');
  const requestId = params.get('requestId');
  const explain = useDocumentError();
  const old = useReissueOf(reissueId);
  const oldT = old.data?.data.testimonial ?? null;
  const tpl = useLeavingTemplate('TESTIMONIAL', old.data?.templateId ?? null);
  const preview = usePreviewData('TESTIMONIAL', studentId);
  const request = useRequestOf(requestId);

  const [paper, setPaper] = useState<IssuedDocumentPrint | null>(null);

  const name = preview.data
    ? displayName(preview.data.student.nameBn, preview.data.student.nameEn, locale)
    : '';
  const header = (
    <SectionCard
      id="testimonial-form"
      title={reissueId ? t('testimonial.titleReissue') : t('testimonial.title')}
      hint={preview.data ? `${name} · ${formatIdentifier(preview.data.student.code)}` : undefined}
    >
      <DraftNote />
    </SectionCard>
  );

  if (!studentId) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('noStudent')}</AlertDescription>
      </Alert>
    );
  }
  if (tpl.list.isError || preview.isError || old.isError || request.isError) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        <Alert variant="destructive">
          <AlertDescription>
            {explain(tpl.list.error ?? preview.error ?? old.error ?? request.error)}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  if (!tpl.list.data || !preview.data || (reissueId && !old.data) || (requestId && !request.data)) {
    return <Skeleton className="rounded-card h-72" />;
  }
  if (tpl.items.length === 0) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <NoTemplate kind="TESTIMONIAL" />
      </div>
    );
  }
  if (paper) {
    return (
      <div className="flex flex-col gap-(--section-gap)">
        <BackLink label={t('back')} />
        {header}
        <Issued paper={paper} />
      </div>
    );
  }

  if (!tpl.template) return <Skeleton className="rounded-card h-72" />;
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <BackLink label={t('back')} />
      {header}
      <TestimonialFields
        studentId={studentId}
        reissueId={reissueId}
        tpl={tpl}
        template={tpl.template}
        preview={preview.data}
        old={oldT}
        asked={request.data?.kind === 'TESTIMONIAL' ? request.data.details : null}
        requestId={request.data?.kind === 'TESTIMONIAL' ? request.data.id : null}
        requestFeeOwed={
          request.data?.kind === 'TESTIMONIAL' ? (request.data.fee?.owedPaisa ?? 0) : 0
        }
        onIssued={setPaper}
      />
    </div>
  );
}

/** The testimonial's fields, once everything has loaded (a reissue starts from the old one). */
function TestimonialFields({
  studentId,
  reissueId,
  tpl,
  template,
  preview,
  old,
  asked,
  requestId,
  requestFeeOwed,
  onIssued,
}: {
  studentId: string;
  reissueId: string | null;
  tpl: ReturnType<typeof useLeavingTemplate>;
  template: DocumentTemplateDetail;
  preview: DocumentData;
  old: TestimonialDetails | null;
  /** What the guardian asked for (a request, DR-A): the exam, year, roll and registration. */
  asked: TestimonialRequestDetails | null;
  /** That request's id: the issue closes exactly it. */
  requestId: string | null;
  /** That request's fee still unpaid (DR-B): issuing then needs a reason, kept with the request. */
  requestFeeOwed: number;
  onIssued: (paper: IssuedDocumentPrint) => void;
}) {
  const t = useTranslations('documents.leaving');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const tenantId = session?.tenant?.id;
  const b = old?.board;
  const [exam, setExam] = useState(b?.exam ?? asked?.exam ?? '');
  const [board, setBoard] = useState(b?.board ?? '');
  const [roll, setRoll] = useState(b?.roll ?? asked?.roll ?? '');
  const [registrationNo, setRegistrationNo] = useState(
    b?.registrationNo ?? asked?.registrationNo ?? '',
  );
  const [session_, setSession] = useState(b?.session ?? '');
  const [year, setYear] = useState(b ? String(b.year) : asked ? String(asked.year) : '');
  const [gpa, setGpa] = useState(b && b.gpaH !== null ? (b.gpaH / 100).toFixed(2) : '');
  const [resultText, setResultText] = useState(b?.resultText ?? '');
  const [conduct, setConduct] = useState(old?.conduct ?? '');
  const [remarks, setRemarks] = useState(old?.remarks ?? '');
  const [revokeReason, setRevokeReason] = useState<string>('WRONG_DATA');
  const [revokeNote, setRevokeNote] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [feeReason, setFeeReason] = useState('');
  // Counted as the database counts it (code points, review of #124).
  const feeReasonLong = [...foldText(feeReason)].length >= 10;
  const feeReasonOk = requestFeeOwed === 0 || feeReasonLong;
  const [refusedOwed, setRefusedOwed] = useState(0);
  const feeOwed = requestFeeOwed || refusedOwed;

  const gpaH = gpa.trim() ? parseGpa(gpa) : null;
  const yearN = Number(toAsciiDigits(year).trim());
  const ready =
    !!exam.trim() &&
    !!board.trim() &&
    !!roll.trim() &&
    !!registrationNo.trim() &&
    !!session_.trim() &&
    Number.isInteger(yearN) &&
    yearN >= 2000 &&
    yearN <= 2100 &&
    (gpa.trim() ? gpaH !== null : !!resultText.trim()) &&
    !!conduct.trim() &&
    feeReasonOk;

  const details: TestimonialDetails = useMemo(
    () => ({
      board: {
        exam: foldText(exam),
        board: foldText(board),
        roll: toAsciiDigits(roll).replace(/\s+/g, '').toUpperCase(),
        registrationNo: toAsciiDigits(registrationNo).replace(/\s+/g, '').toUpperCase(),
        session: toAsciiDigits(session_).replace(/\s+/g, ''),
        year: yearN,
        gpaH,
        resultText: foldText(resultText) || null,
      },
      conduct: foldText(conduct),
      remarks: foldText(remarks) || null,
    }),
    [exam, board, roll, registrationNo, session_, yearN, gpaH, resultText, conduct, remarks],
  );
  // One object per change, so the preview's images and faces are not loaded again on every render.
  const previewData = useMemo(() => ({ ...preview, testimonial: details }), [preview, details]);
  const printTemplate = useMemo(() => asPrintTemplate(template), [template]);

  const issue = useMutation({
    mutationFn: () => {
      const json = {
        templateId: tpl.id,
        board: {
          exam,
          board,
          roll,
          registrationNo,
          session: session_,
          year,
          gpa: gpa.trim() || null,
          resultText: resultText.trim() || null,
        },
        conduct,
        remarks: remarks.trim() || null,
      };
      const fee = feeOwed > 0 ? { requestFeeReason: foldText(feeReason) } : {};
      return reissueId
        ? client.api<IssuedDocumentPrint>(`/documents/testimonials/${reissueId}/reissue`, {
            method: 'POST',
            json: { ...json, reason: revokeReason, note: revokeNote.trim() || null, ...fee },
          })
        : client.api<IssuedDocumentPrint>('/documents/testimonials', {
            method: 'POST',
            json: { studentId, ...json, ...(requestId ? { requestId } : {}), ...fee },
          });
    },
    onSuccess: async (p) => {
      onIssued(p);
      await queryClient.invalidateQueries({ queryKey: registerKey(tenantId) });
    },
    // Not opened from the request (a reissue, the student's page) but one is open with its fee
    // unpaid: the API says so, and the reason is asked for here (review of #124).
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'REQUEST_FEE_UNPAID') {
        setRefusedOwed(Number((e.body as { owedPaisa?: number } | undefined)?.owedPaisa ?? 1));
      }
    },
  });

  const feeFields = (
    <>
      <Alert className="border-warning/40 bg-warning-soft" data-testid="tm-fee-warning">
        <TriangleAlertIcon aria-hidden />
        <AlertDescription>
          {t('testimonial.feeWarning', { amount: formatTaka(feeOwed, locale) })}
        </AlertDescription>
      </Alert>
      <TextField
        id="tm-fee-reason"
        label={t('testimonial.feeReason')}
        value={feeReason}
        onChange={setFeeReason}
        maxLength={500}
        required
        error={feeReason.trim() && !feeReasonLong ? t('tc.duesReasonShort') : null}
      />
    </>
  );

  return (
    <>
      {!previewing ? (
        <SectionCard id="testimonial-details" title={t('testimonial.boardTitle')}>
          {reissueId && (
            <ReissueFields
              reason={revokeReason}
              note={revokeNote}
              onReason={setRevokeReason}
              onNote={setRevokeNote}
            />
          )}
          <TemplatePicker items={tpl.items} value={tpl.id} onChange={tpl.setChosen} />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              id="tm-exam"
              label={t('testimonial.exam')}
              hint={t('testimonial.examHint')}
              value={exam}
              onChange={setExam}
              maxLength={120}
              required
            />
            <TextField
              id="tm-board"
              label={t('testimonial.board')}
              value={board}
              onChange={setBoard}
              maxLength={120}
              required
            />
            <TextField
              id="tm-roll"
              label={t('testimonial.roll')}
              value={roll}
              onChange={setRoll}
              inputMode="numeric"
              maxLength={20}
              required
            />
            <TextField
              id="tm-registration"
              label={t('testimonial.registrationNo')}
              value={registrationNo}
              onChange={setRegistrationNo}
              inputMode="numeric"
              maxLength={30}
              required
            />
            <TextField
              id="tm-session"
              label={t('testimonial.session')}
              hint={t('testimonial.sessionHint')}
              value={session_}
              onChange={setSession}
              maxLength={12}
              required
            />
            <TextField
              id="tm-year"
              label={t('testimonial.year')}
              value={year}
              onChange={setYear}
              inputMode="numeric"
              maxLength={4}
              required
            />
            <TextField
              id="tm-gpa"
              label={t('testimonial.gpa')}
              hint={t('testimonial.gpaHint')}
              value={gpa}
              onChange={setGpa}
              inputMode="decimal"
              maxLength={4}
              error={gpa.trim() && gpaH === null ? t('testimonial.gpaInvalid') : null}
            />
            <TextField
              id="tm-result"
              label={t('testimonial.resultText')}
              hint={t('testimonial.resultHint')}
              value={resultText}
              onChange={setResultText}
              maxLength={120}
            />
            <TextField
              id="tm-conduct"
              label={t('testimonial.conduct')}
              value={conduct}
              onChange={setConduct}
              maxLength={120}
              required
            />
            <TextField
              id="tm-remarks"
              label={t('testimonial.remarks')}
              value={remarks}
              onChange={setRemarks}
              maxLength={500}
            />
          </div>
          {requestFeeOwed > 0 && feeFields}
          <div className="flex justify-end">
            <Button disabled={!ready} onClick={() => setPreviewing(true)} data-testid="tm-next">
              {t('next')}
            </Button>
          </div>
        </SectionCard>
      ) : (
        <SectionCard id="testimonial-preview" title={t('steps.preview')} hint={t('preview')}>
          {issue.isError && (
            <Alert variant="destructive" data-testid="leaving-error">
              <AlertDescription>{explain(issue.error)}</AlertDescription>
            </Alert>
          )}
          {refusedOwed > 0 && requestFeeOwed === 0 && feeFields}
          <PaperPrint
            template={printTemplate}
            data={previewData}
            verifyUrl={null}
            unchanged={null}
            actions={
              <>
                <Button variant="outline" onClick={() => setPreviewing(false)}>
                  {t('previous')}
                </Button>
                <Button
                  onClick={() => issue.mutate()}
                  disabled={issue.isPending || (feeOwed > 0 && !feeReasonLong)}
                  data-testid="tm-issue"
                >
                  {reissueId ? t('testimonial.reissue') : t('testimonial.issue')}
                </Button>
              </>
            }
          />
        </SectionCard>
      )}
    </>
  );
}

// ─────────────────────────────── Print again ───────────────────────────────

/**
 * One more print of an issued paper (P9-J): exactly as issued, the same serial and QR, counted;
 * after the issue day it carries the duplicate mark where the template places it.
 */
export function ReprintPage() {
  const t = useTranslations('documents.leaving');
  const params = useSearchParams();
  const id = params.get('id') ?? '';
  const { client, session } = useAuth();
  const explain = useDocumentError();
  const tenantId = session?.tenant?.id;
  const print = useQuery({
    // Each visit is one more print, counted by the API: nothing is kept once the page closes
    // (review round 1 of #57), and no register refresh refetches it.
    queryKey: ['document-reprint', tenantId, id],
    queryFn: () =>
      client.api<IssuedDocumentPrint>(`/documents/issued/${id}/print`, { method: 'POST' }),
    enabled: !!tenantId && !!id,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const p = print.data;
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <BackLink label={t('back')} />
      {print.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(print.error)}</AlertDescription>
        </Alert>
      ) : !p ? (
        <Skeleton className="rounded-card h-72" />
      ) : (
        <SectionCard
          id="reprint"
          title={`${t('reprintTitle')} · ${formatIdentifier(p.serial)}`}
          hint={p.duplicate ? t('duplicate') : undefined}
        >
          {p.kind === 'MARKSHEET' ? (
            // An issued marksheet is its report card as issued, in its layout's bands (P9b).
            <MarksheetReprint print={p} />
          ) : (
            <PaperPrint
              template={p.template}
              data={p.data}
              verifyUrl={p.verifyUrl}
              unchanged={p.unchanged}
              serial={p.serial}
            />
          )}
        </SectionCard>
      )}
    </div>
  );
}
