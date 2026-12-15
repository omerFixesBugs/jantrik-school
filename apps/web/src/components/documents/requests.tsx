'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatBdPhone,
  formatDate,
  formatIdentifier,
  formatYear,
  type DocumentRequestKind,
  type DocumentRequestsResponse,
  type DocumentRequestStatus,
  type DocumentRequestView,
} from '@jantrik/shared';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ChoiceChip, SectionCard, TextField } from '@/components/form-kit';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { idPart } from '@/lib/documents/ids';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { Locale } from '@/i18n/config';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { useDocumentError } from '@/lib/documents/api';
import { displayName, displayUserName } from '@/lib/names';
import { RequestFeeLine } from './request-fees';

// TC and testimonial requests (workload item 2, DR-A; docs/documents.md → Requests): the
// guardian's page and the office's list. The fee (DR-B) is in request-fees.tsx.

const STATUS_VARIANT: Record<
  DocumentRequestStatus,
  'info' | 'success' | 'warning' | 'destructive' | 'secondary'
> = {
  REQUESTED: 'warning',
  APPROVED: 'info',
  ISSUED: 'success',
  REJECTED: 'destructive',
  CANCELLED: 'secondary',
};

const requestKeys = {
  child: (tenantId: string | undefined, childId: string) =>
    ['documents', tenantId, 'requests', 'child', childId] as const,
  office: (tenantId: string | undefined, status: 'open' | 'closed') =>
    ['documents', tenantId, 'requests', 'office', status] as const,
};

function StatusBadge({ status }: { status: DocumentRequestStatus }) {
  const t = useTranslations('documents.requests');
  return <Badge variant={STATUS_VARIANT[status]}>{t(`status.${status}`)}</Badge>;
}

/** What the guardian typed, as a short list. */
function Details({ request }: { request: DocumentRequestView }) {
  const t = useTranslations('documents.requests');
  const locale = useLocale() as Locale;
  const rows: [string, string, boolean][] =
    request.kind === 'TC'
      ? [
          [t('field.reason'), request.details.reason, false],
          [t('field.newInstitute'), request.details.newInstitute ?? '—', false],
        ]
      : [
          [t('field.exam'), request.details.exam, false],
          [t('field.year'), formatYear(request.details.year, locale), false],
          [t('field.roll'), request.details.roll ?? '—', true],
          [t('field.registrationNo'), request.details.registrationNo ?? '—', true],
        ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      {rows.map(([term, value, id]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className={id ? 'tabular-nums' : undefined} dir={id ? 'ltr' : undefined}>
            {value}
          </dd>
        </div>
      ))}
      {request.rejectReason && (
        <div className="contents">
          <dt className="text-muted-foreground">{t('field.rejectReason')}</dt>
          <dd className="text-destructive">{request.rejectReason}</dd>
        </div>
      )}
      <div className="contents">
        <dt className="text-muted-foreground">{t('field.requestedAt')}</dt>
        <dd>{formatDate(request.requestedAt, locale)}</dd>
      </div>
    </dl>
  );
}

// ── The guardian ──

/** The guardian's words for what the API refuses (the office's texts speak of the register). */
const GUARDIAN_ERRORS = ['TC_EXISTS', 'TESTIMONIAL_EXISTS', 'OPEN_EXISTS', 'NOT_OPEN', 'NOT_FOUND'];
function useGuardianError() {
  const t = useTranslations('documents.requests.errors');
  const explain = useDocumentError();
  return (e: unknown): string =>
    e instanceof ApiError && e.code && GUARDIAN_ERRORS.includes(e.code) ? t(e.code) : explain(e);
}

/** A guardian's page for one child: ask for a TC or a testimonial, and follow the requests. */
export function ChildDocumentRequests({ childId }: { childId: string }) {
  const t = useTranslations('documents.requests');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useGuardianError();
  const queryClient = useQueryClient();
  const list = useQuery({
    queryKey: requestKeys.child(tenantId, childId),
    queryFn: () =>
      client.api<DocumentRequestsResponse>(`/me/children/${childId}/document-requests`),
    enabled: !!tenantId,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: requestKeys.child(tenantId, childId) });
  const cancel = useMutation({
    mutationFn: (id: string) =>
      client.api(`/me/children/${childId}/document-requests/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('cancelled'));
      void refresh();
    },
    onError: (e) => toast.error(explain(e)),
  });

  if (list.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{explain(list.error)}</AlertDescription>
      </Alert>
    );
  }
  if (!list.data) return <Skeleton className="rounded-card h-72" />;
  const open = new Set(
    list.data.requests
      .filter((r) => r.status === 'REQUESTED' || r.status === 'APPROVED')
      .map((r) => r.kind),
  );
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <NewRequest childId={childId} openKinds={open} onDone={refresh} />
      <SectionCard id="child-requests" title={t('list.title')} hint={t('list.hint')}>
        {list.data.requests.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t('list.empty')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {list.data.requests.map((r) => (
              <li
                key={r.id}
                className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
                data-testid="child-request"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{t(`kind.${r.kind}`)}</span>
                  <StatusBadge status={r.status} />
                </div>
                <Details request={r} />
                <RequestFeeLine request={r} audience="guardian" />
                {r.status === 'ISSUED' && (
                  <p className="text-success text-sm font-medium">{t('ready')}</p>
                )}
                {r.status === 'REQUESTED' && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 self-start"
                    disabled={cancel.isPending}
                    onClick={() => cancel.mutate(r.id)}
                  >
                    {t('cancel')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

function NewRequest({
  childId,
  openKinds,
  onDone,
}: {
  childId: string;
  openKinds: Set<DocumentRequestKind>;
  onDone: () => void;
}) {
  const t = useTranslations('documents.requests');
  const { client } = useAuth();
  const explain = useGuardianError();
  const [kind, setKind] = useState<DocumentRequestKind>('TC');
  const [reason, setReason] = useState('');
  const [newInstitute, setNewInstitute] = useState('');
  const [exam, setExam] = useState('');
  const [year, setYear] = useState('');
  const [roll, setRoll] = useState('');
  const [registrationNo, setRegistrationNo] = useState('');
  const send = useMutation({
    mutationFn: () =>
      client.api(`/me/children/${childId}/document-requests`, {
        method: 'POST',
        json:
          kind === 'TC'
            ? { kind, details: { reason, newInstitute } }
            : { kind, details: { exam, year, roll, registrationNo } },
      }),
    onSuccess: () => {
      toast.success(t('sent'));
      setReason('');
      setNewInstitute('');
      setExam('');
      setYear('');
      setRoll('');
      setRegistrationNo('');
      onDone();
    },
  });
  const ready = kind === 'TC' ? !!reason.trim() : !!exam.trim() && !!year.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) send.mutate();
  };
  return (
    <SectionCard id="new-request" title={t('new.title')} hint={t('new.hint')}>
      <form className="flex flex-col gap-4" onSubmit={submit}>
        <fieldset className="flex flex-wrap gap-2">
          <legend className="sr-only">{t('new.kind')}</legend>
          {(['TC', 'TESTIMONIAL'] as const).map((k) => (
            <ChoiceChip
              key={k}
              type="radio"
              name="request-kind"
              checked={kind === k}
              onChange={() => setKind(k)}
            >
              {t(`kind.${k}`)}
            </ChoiceChip>
          ))}
        </fieldset>
        {openKinds.has(kind) ? (
          <p className="text-muted-foreground text-sm">{t('new.openAlready')}</p>
        ) : (
          <>
            {kind === 'TC' ? (
              <>
                <TextField
                  id="request-reason"
                  label={t('field.reason')}
                  value={reason}
                  onChange={setReason}
                  maxLength={300}
                  required
                />
                <TextField
                  id="request-new-institute"
                  label={t('field.newInstitute')}
                  hint={t('field.optional')}
                  value={newInstitute}
                  onChange={setNewInstitute}
                  maxLength={200}
                />
              </>
            ) : (
              <>
                <TextField
                  id="request-exam"
                  label={t('field.exam')}
                  hint={t('field.examHint')}
                  value={exam}
                  onChange={setExam}
                  maxLength={120}
                  required
                />
                <TextField
                  id="request-year"
                  label={t('field.year')}
                  value={year}
                  onChange={setYear}
                  inputMode="numeric"
                  maxLength={4}
                  required
                />
                <TextField
                  id="request-roll"
                  label={t('field.roll')}
                  hint={t('field.optional')}
                  value={roll}
                  onChange={setRoll}
                  inputMode="numeric"
                  maxLength={20}
                />
                <TextField
                  id="request-registration"
                  label={t('field.registrationNo')}
                  hint={t('field.optional')}
                  value={registrationNo}
                  onChange={setRegistrationNo}
                  inputMode="numeric"
                  maxLength={30}
                />
              </>
            )}
            {send.isError && (
              <Alert variant="destructive">
                <AlertDescription>{explain(send.error)}</AlertDescription>
              </Alert>
            )}
            <Button
              type="submit"
              className="min-h-11 self-start"
              disabled={!ready || send.isPending}
              data-testid="request-send"
            >
              {t('new.send')}
            </Button>
          </>
        )}
      </form>
    </SectionCard>
  );
}

// ── The office ──

/** The office's requests: the open ones to decide and issue, the closed ones below. */
export function OfficeDocumentRequests() {
  const t = useTranslations('documents.requests');
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const list = useQuery({
    queryKey: requestKeys.office(tenantId, status),
    queryFn: () => client.api<DocumentRequestsResponse>(`/documents/requests?status=${status}`),
    enabled: !!tenantId,
  });
  return (
    <SectionCard id="document-requests" title={t('office.title')} hint={t('office.hint')}>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('office.show')}>
        {(['open', 'closed'] as const).map((s) => (
          <ChoiceChip
            key={s}
            type="radio"
            name="request-status"
            checked={status === s}
            onChange={() => setStatus(s)}
          >
            {t(`office.${s}`)}
          </ChoiceChip>
        ))}
      </div>
      {list.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{explain(list.error)}</AlertDescription>
        </Alert>
      ) : !list.data ? (
        <Skeleton className="rounded-card h-48" />
      ) : list.data.requests.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t(`office.empty.${status}`)}</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {list.data.requests.map((r) => (
            <OfficeRequest key={r.id} request={r} />
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function OfficeRequest({ request: r }: { request: DocumentRequestView }) {
  const t = useTranslations('documents.requests');
  const locale = useLocale() as Locale;
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const approve = useMutation({
    mutationFn: () => client.api(`/documents/requests/${r.id}/approve`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('office.approved'));
      void queryClient.invalidateQueries({ queryKey: ['documents', tenantId, 'requests'] });
    },
    onError: (e) => toast.error(explain(e)),
  });
  const s = r.student;
  const where = [
    locale === 'bn' ? (s.classBn ?? s.classEn) : (s.classEn ?? s.classBn),
    s.sectionName,
  ]
    .filter(Boolean)
    .join(' · ');
  const open = r.status === 'REQUESTED' || r.status === 'APPROVED';
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="office-request">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{displayName(s.nameBn, s.nameEn, locale)}</span>
        <span className="text-muted-foreground text-sm tabular-nums" dir="ltr">
          {formatIdentifier(s.code)}
        </span>
        <Badge variant="outline">{t(`kind.${r.kind}`)}</Badge>
        <StatusBadge status={r.status} />
      </div>
      <p className="text-muted-foreground text-sm">
        {[
          where,
          s.roll !== null ? `${t('field.rollNow')} ${formatIdentifier(String(s.roll))}` : null,
          r.requestedBy
            ? `${t('field.requestedBy')} ${displayUserName(r.requestedBy, locale)}${r.requestedBy.phone ? ` (${formatBdPhone(r.requestedBy.phone)})` : ''}`
            : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <Details request={r} />
      <RequestFeeLine request={r} audience="office" />
      {r.issued && (
        <p className="text-sm">
          {t('field.issued')}{' '}
          <span className="tabular-nums" dir="ltr">
            {r.issued.serial}
          </span>
        </p>
      )}
      {open && (
        <div className="flex flex-wrap gap-2">
          {r.status === 'REQUESTED' && (
            <Button
              size="sm"
              className="min-h-11"
              disabled={approve.isPending}
              onClick={() => approve.mutate()}
              data-testid="request-approve"
            >
              {t('office.approve')}
            </Button>
          )}
          {r.kind === 'TC' ? (
            <ButtonLink
              variant="outline"
              size="sm"
              className="min-h-11"
              href={`/documents/tc/new?studentId=${idPart(s.id)}`}
            >
              {t('office.issue')}
            </ButtonLink>
          ) : (
            <ButtonLink
              variant="outline"
              size="sm"
              className="min-h-11"
              href={`/documents/testimonials/new?studentId=${idPart(s.id)}&requestId=${idPart(r.id)}`}
            >
              {t('office.issue')}
            </ButtonLink>
          )}
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => setRejecting(true)}
          >
            {t('office.reject')}
          </Button>
        </div>
      )}
      {rejecting && <RejectDialog request={r} onClose={() => setRejecting(false)} />}
    </li>
  );
}

function RejectDialog({ request, onClose }: { request: DocumentRequestView; onClose: () => void }) {
  const t = useTranslations('documents.requests');
  const { client, session } = useAuth();
  const tenantId = session?.tenant?.id;
  const explain = useDocumentError();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const reject = useMutation({
    mutationFn: () =>
      client.api(`/documents/requests/${request.id}/reject`, {
        method: 'POST',
        json: { reason },
      }),
    onSuccess: () => {
      toast.success(t('office.rejected'));
      void queryClient.invalidateQueries({ queryKey: ['documents', tenantId, 'requests'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) reject.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('office.rejectTitle')}</DialogTitle>
            <DialogDescription>{t('office.rejectHint')}</DialogDescription>
          </DialogHeader>
          <TextField
            id="reject-reason"
            label={t('field.rejectReason')}
            value={reason}
            onChange={setReason}
            maxLength={300}
            required
          />
          {reject.isError && (
            <Alert variant="destructive">
              <AlertDescription>{explain(reject.error)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('office.back')}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              disabled={!reason.trim() || reject.isPending}
            >
              {t('office.reject')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
