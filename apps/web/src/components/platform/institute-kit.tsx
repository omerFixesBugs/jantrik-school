'use client';

import type {
  ExitKind,
  InstituteStatus,
  PlatformInstituteDetail,
  PlatformOwnerStatus,
  TenantOrigin,
} from '@jantrik/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { ApiError } from '@/lib/api/errors';
import { useErrorMessage } from '@/lib/hooks';

const STATUS_VARIANT = {
  TRIAL: 'soft',
  ACTIVE: 'success',
  SUSPENDED: 'destructive',
  ARCHIVED: 'secondary',
  DELETED: 'outline',
} as const;

/** An institute's status as a pill with a dot (never colour alone). */
export function InstituteStatusBadge({
  status,
  trialEnded = false,
}: {
  status: InstituteStatus;
  trialEnded?: boolean;
}) {
  const t = useTranslations('platformInstitutes');
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant={STATUS_VARIANT[status]} data-testid="institute-status">
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        {t(`status_${status}`)}
      </Badge>
      {trialEnded && <Badge variant="warning">{t('trialEnded')}</Badge>}
    </span>
  );
}

/**
 * Self-serve step 4a (SS-4a.8): an institute that signed itself up, and whether its free trial
 * lapsed or (step 5c, SS-5c.11) an invoice went unpaid: its open exit is the system's
 * TRIAL_LAPSED or UNPAID. Nothing for a platform-made institute.
 */
export function SelfServeBadge({
  origin,
  exitKind = null,
}: {
  origin: TenantOrigin;
  /** The open exit's kind, if any. */
  exitKind?: ExitKind | null;
}) {
  const t = useTranslations('platformInstitutes');
  if (origin !== 'SELF_SERVE') return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Badge variant="info" data-testid="self-serve-badge">
        {t('selfServe')}
      </Badge>
      {exitKind === 'TRIAL_LAPSED' && (
        <Badge variant="warning" data-testid="trial-lapsed-badge">
          {t('exitKind_TRIAL_LAPSED')}
        </Badge>
      )}
      {exitKind === 'UNPAID' && (
        <Badge variant="warning" data-testid="unpaid-badge">
          {t('exitKind_UNPAID')}
        </Badge>
      )}
    </span>
  );
}

const OWNER_VARIANT = {
  ACTIVE: 'success',
  INVITED: 'soft',
  EXPIRED: 'warning',
  DECLINED: 'destructive',
  DISABLED: 'secondary',
} as const;

export function OwnerStatusBadge({ status }: { status: PlatformOwnerStatus }) {
  const t = useTranslations('platformInstitutes');
  return (
    <Badge variant={OWNER_VARIANT[status]} data-testid="owner-status">
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {t(`owner_${status}`)}
    </Badge>
  );
}

/** API refusals on the platform institute screens, in the reader's language. */
export function usePlatformError() {
  const t = useTranslations('platformInstitutes');
  const tBilling = useTranslations('platformBilling');
  const tPackages = useTranslations('platformPackages');
  const tSettings = useTranslations('platformSettings');
  const describe = useErrorMessage();
  return (e: unknown): string => {
    if (e instanceof ApiError) {
      const known: Record<string, string> = {
        SLUG_TAKEN: t('errorSlugTaken'),
        // Self-serve step 6c (SS-6c.9): a link name a sign-up request holds; (SS-6c.1, SS-6c.2)
        // the sign-up card's refusals.
        SLUG_HELD: t('errorSlugHeld'),
        TERMS_NOT_PUBLISHED: tSettings('errorSignupTerms'),
        BAD_SIGNUP_SETTINGS: tSettings('errorSignupSettings'),
        UNKNOWN_INSTITUTE_TYPE: t('errorType'),
        ALREADY_STAFF: t('errorAlreadyStaff'),
        INSTITUTE_HAS_OWNER: t('errorHasOwner'),
        OWNER_INVITED: t('errorOwnerInvited'),
        NOT_REINVITABLE: t('errorNotReinvitable'),
        NOT_INVITED: t('errorNotInvited'),
        BAD_STATUS: t('errorBadStatus'),
        REASON_REQUIRED: t('errorReason'),
        SLUG_MISMATCH: t('errorSlugMismatch'),
        EXIT_OPEN: t('errorExitOpen'),
        EXIT_ACCESS_DATE: t('exitErrorAccess'),
        EXIT_EXPORT_DATE: t('exitErrorExport'),
        EXIT_DELETE_DATE: t('exitErrorDelete'),
        NO_OPEN_EXIT: t('errorNoOpenExit'),
        EXIT_PURGED: t('errorExitPurged'),
        BAD_AMOUNT: tBilling('errorAmount'),
        BAD_DATE: tBilling('errorDate'),
        INVOICE_CLOSED: tBilling('errorClosed'),
        // Self-serve step 5b (SS-5b.9): a bKash TrxID already on a payment, by either path.
        BKASH_REFERENCE_USED: tBilling('errorReferenceUsed'),
        BKASH_REFERENCE_SHAPE: tBilling('errorReferenceShape'),
        HAS_PAYMENTS: tBilling('errorHasPayments'),
        BAD_MONTH: tBilling('errorMonth'),
        BAD_RATE: tBilling('errorRate'),
        BAD_PRICES: t('errorMoney'),
        // Self-serve step 2c: a package refused, or changed by someone meanwhile.
        BAD_PACKAGE: tPackages('errorBadPackage'),
        BAD_BILLING_MODELS: tPackages('errorBillingModels'),
        STALE: tPackages('errorStale'),
      };
      if (e.code && known[e.code]) return known[e.code]!;
      if (e.status === 400) return t('errorCheckForm');
      if (e.status === 404) return t('errorNotFound');
    }
    return describe(e);
  };
}

/** Field paths a 400 (zod) or a known 409/422 points at, e.g. `owner.phone` or `slug`. */
export function fieldErrorsOf(e: unknown): Set<string> {
  const out = new Set<string>();
  if (!(e instanceof ApiError)) return out;
  const body = e.body as { errors?: { path: string }[]; field?: string } | null;
  for (const x of body?.errors ?? []) out.add(x.path);
  if (body?.field) out.add(body.field);
  return out;
}

/**
 * A YYYY-MM-DD date as a Date that shows as that same day in any time zone (UTC noon), for
 * formatDate (which formats in Asia/Dhaka).
 */
export const calendarDate = (d: string): Date => new Date(`${d.slice(0, 10)}T12:00:00Z`);

/** "50" → 50; "" → null (no limit); anything else → undefined (invalid). */
export function parseLimit(value: string, min: number): number | null | undefined {
  const v = value.trim();
  if (v === '') return null;
  if (!/^\d{1,7}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= min && n <= 1_000_000 ? n : undefined;
}

/** A platform action on this institute: the response is the new detail. */
export function useInstituteAction<V>(
  id: string,
  request: (vars: V) => Promise<PlatformInstituteDetail>,
  done: string,
  onDone?: () => void,
) {
  const queryClient = useQueryClient();
  const explain = usePlatformError();
  return useMutation({
    mutationFn: request,
    onSuccess: (detail) => {
      queryClient.setQueryData(['platform-institute', id], detail);
      void queryClient.invalidateQueries({ queryKey: ['platform-institutes'] });
      toast.success(done);
      onDone?.();
    },
    onError: (e) => toast.error(explain(e)),
  });
}
