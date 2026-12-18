'use client';

import { useQuery } from '@tanstack/react-query';
import {
  followUpBucket,
  formatBdPhone,
  formatDate,
  isLiveLeadStage,
  type AdmissionLeadCounselor,
  type AdmissionLeadListItem,
  type AdmissionLeadSourceView,
  type AdmissionLeadStage,
  type IsoDate,
} from '@jantrik/shared';
import { PhoneIcon } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { errorCode } from '@/components/admission/admission-kit';
import { Field } from '@/components/form-kit';
import { Pill, type PillTone } from '@/components/kit/pill';
import { buttonVariants } from '@/components/ui/button';
import type { Locale } from '@/i18n/config';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ApiError } from '@/lib/api/errors';
import { useAuth } from '@/lib/auth/auth-provider';
import { idPart } from '@/lib/documents/ids';
import { useErrorMessage, useMeContext } from '@/lib/hooks';
import { displayName, displayUserName } from '@/lib/names';
import { cn } from '@/lib/utils';

// The admission CRM's shared pieces (phase 2 item 3, docs/admission.md → Leads).

export const STAGE_TONE: Record<AdmissionLeadStage, PillTone> = {
  NEW: 'info',
  CONTACTED: 'accent',
  VISITED: 'accent',
  APPLIED: 'success',
  LOST: 'neutral',
};

/** The institute's sources (the first read adds the defaults). */
export function useLeadSources() {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['admission-lead-sources', session?.tenant?.id],
    queryFn: () => client.api<AdmissionLeadSourceView[]>('/admission/lead-sources'),
  });
}

/** Who may be a counselor (OWNER/ADMIN only ask). */
export function useCounselors(enabled: boolean) {
  const { client, session } = useAuth();
  return useQuery({
    queryKey: ['admission-lead-counselors', session?.tenant?.id],
    queryFn: () => client.api<AdmissionLeadCounselor[]>('/admission/leads/counselors'),
    enabled,
  });
}

/** A refused change as a toast: the code's own words, else "check the form", else the general one. */
export function useLeadErrorToast() {
  const t = useTranslations('admissions.leads');
  const describe = useErrorMessage();
  return (e: unknown) => {
    const code = errorCode(e);
    if (code && t.has(`errors.${code}`)) toast.error(t(`errors.${code}`));
    else if (e instanceof ApiError && (e.status === 400 || e.status === 422))
      toast.error(t('form.checkForm'));
    else toast.error(describe(e));
  };
}

/** An address whose enquiry id is not an id (or not there): said plainly, nothing asked of the API. */
export function LeadNotFound() {
  const t = useTranslations('admissions.leads');
  return (
    <Alert data-testid="lead-not-found">
      <AlertDescription>{t('notFound')}</AlertDescription>
    </Alert>
  );
}

/** OWNER or ADMIN: every enquiry, the forms, the CSV and the report. */
export function useIsAdmissionAdmin(): boolean {
  const { data } = useMeContext();
  return Boolean(data && (data.roles.includes('OWNER') || data.roles.includes('ADMIN')));
}

/** When the next follow-up is, said plainly; red once overdue. */
export function FollowUpBadge({ date, today }: { date: IsoDate | null; today: IsoDate }) {
  const t = useTranslations('admissions.leads.due');
  const locale = useLocale() as Locale;
  const bucket = followUpBucket(date, today);
  if (bucket === 'none') return <Pill tone="neutral">{t('none')}</Pill>;
  const when = formatDate(date!, locale);
  if (bucket === 'overdue') return <Pill tone="destructive">{t('overdue', { date: when })}</Pill>;
  if (bucket === 'today') return <Pill tone="warning">{t('today')}</Pill>;
  return <Pill tone="neutral">{t('on', { date: when })}</Pill>;
}

/** A phone number as a 44 px call button with the number visible (docs/design.md → Phone lists). */
export function CallLink({
  phone,
  name,
  className,
}: {
  phone: string;
  name: string;
  className?: string;
}) {
  const t = useTranslations('admissions.leads');
  const shown = formatBdPhone(phone);
  return (
    <a
      href={`tel:${phone}`}
      className={buttonVariants({
        variant: 'outline',
        className: cn('min-h-11 shrink-0 font-mono', className),
      })}
      aria-label={t('call', { name, phone: shown })}
      data-testid="call-link"
    >
      <PhoneIcon aria-hidden />
      {shown}
    </a>
  );
}

/** A few lines of text (a contact's note, a reason) inside a Field. */
export function NoteField({
  id,
  label,
  value,
  onChange,
  maxLength,
  error,
  hint,
  required,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  maxLength: number;
  error?: string | null;
  hint?: string;
  required?: boolean;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required}>
      <textarea
        id={id}
        dir="auto"
        rows={3}
        maxLength={maxLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring min-h-24 rounded-md border px-3 py-2 text-base outline-none focus-visible:ring-3"
      />
    </Field>
  );
}

/** One enquiry in a list: who, which class, where from, its stage and follow-up, a call button. */
export function LeadCard({
  lead,
  today,
  showCounselor,
}: {
  lead: AdmissionLeadListItem;
  today: IsoDate;
  showCounselor: boolean;
}) {
  const t = useTranslations('admissions.leads');
  const locale = useLocale() as Locale;
  return (
    <li
      className="bg-card flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="lead-card"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href={`/admission/leads/${idPart(lead.id)}`}
          className="font-medium break-words hover:underline"
        >
          {lead.childName}
        </Link>
        <span className="text-muted-foreground text-sm break-words">
          {displayName(lead.classLevel.nameBn, lead.classLevel.nameEn, locale)} ·{' '}
          {displayName(lead.source.nameBn, lead.source.nameEn, locale)}
          {lead.guardianName && ` · ${lead.guardianName}`}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <Pill tone={STAGE_TONE[lead.stage]}>{t(`stage.${lead.stage}`)}</Pill>
          {isLiveLeadStage(lead.stage) && (
            <FollowUpBadge date={lead.nextFollowUpOn} today={today} />
          )}
          {showCounselor && (
            <span className="text-muted-foreground text-sm">
              {lead.counselor
                ? displayUserName(lead.counselor, locale) || t('unnamed')
                : t('unassignedShort')}
            </span>
          )}
        </span>
      </div>
      <CallLink phone={lead.phone} name={lead.childName} />
    </li>
  );
}
