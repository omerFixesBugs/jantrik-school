'use client';

import {
  BILLING_MODELS_VALUES,
  PLATFORM_MODULES,
  PLATFORM_SYSTEM_CAUSES,
  PRICED_MODULES,
  SIGNUP_MODES,
  formatBdPhone,
  formatCount,
  formatDate,
  formatTaka,
  formatTime,
  type PlatformAuditEntry,
} from '@jantrik/shared';
import { CogIcon, TerminalIcon, UserRoundIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { Locale } from '@/i18n/config';

const KNOWN_ACTIONS = new Set([
  'LOGIN',
  'LOGIN_FAILED',
  'LOGOUT',
  'ADMIN_CREATE',
  'ADMIN_PASSWORD',
  'ADMIN_DISABLE',
  'ADMIN_ENABLE',
  'ADMIN_RESET_2FA',
  'INSTITUTE_CREATE',
  'INSTITUTE_SUSPEND',
  'INSTITUTE_REACTIVATE',
  'INSTITUTE_MODULE_ON',
  'INSTITUTE_MODULE_OFF',
  'INSTITUTE_LIMITS',
  'INSTITUTE_OWNER_INVITE',
  'INSTITUTE_OWNER_REINVITE',
  'INSTITUTE_OWNER_CANCEL',
  'INSTITUTE_PLAN',
  'INSTITUTE_ACTIVATE',
  'INVOICE_ISSUE',
  'INVOICES_GENERATE',
  'PAYMENT_RECORD',
  'INVOICE_VOID',
  'SETTINGS_SMS_COST',
  // Self-serve step 2b: the list prices and the monthly minimum.
  'SETTINGS_MODULE_PRICES',
  'SETTINGS_MONTHLY_MINIMUM',
  // Self-serve step 2c: the list's packages and the billing models.
  'PACKAGE_CREATE',
  'PACKAGE_UPDATE',
  'PACKAGE_ORDER',
  'SETTINGS_BILLING_MODELS',
  // Support tickets and the trial-request inbox (phase 2 item 7b).
  'SUPPORT_REPLY',
  'SUPPORT_STATUS',
  'TRIAL_REQUEST_CLOSED',
  // A ticket's screenshot opened (the owner's decision of 20 Dec 2026: each view is audited).
  'SUPPORT_SCREENSHOT_VIEW',
  // The institute exit (X2) and its export; the system records one for a lapsed trial (4a).
  'INSTITUTE_EXIT_RECORDED',
  'INSTITUTE_EXIT_CANCELLED',
  'INSTITUTE_EXPORT_REQUESTED',
  // Self-serve step 4a: a self-serve trial's length and SMS a day.
  'SETTINGS_TRIAL',
  // Self-serve 5a-2: the daily sample of the day's student counts (SYSTEM).
  'STUDENT_DAYS_RECORD',
  // Self-serve 5b: Jantrik's bKash number, the owners' claims decided, and a lapsed trial's
  // deletion held while its first invoice is due (SYSTEM).
  'SETTINGS_BKASH_NUMBER',
  'PAYMENT_CLAIM_APPROVE',
  'PAYMENT_CLAIM_REJECT',
  'INSTITUTE_EXIT_DELETE_HELD',
  // Self-serve step 6c (SS-6c.10): sign-up's settings, a request approved or rejected, and
  // another trial granted to a phone.
  'SETTINGS_SIGNUP',
  'SIGNUP_APPROVED',
  'SIGNUP_REJECTED',
  'SIGNUP_TRIAL_RELEASED',
]);
const MODULES = new Set<string>(PLATFORM_MODULES);
const BILLING_MODELS = new Set<string>(BILLING_MODELS_VALUES);
const PRICED = new Set<string>(PRICED_MODULES);
/** SETTINGS_TRIAL's `from` and `to`: {trialDays, trialSmsDailyCap}. */
const isTrial = (v: unknown): v is { trialDays: number; trialSmsDailyCap: number } =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as Record<string, unknown>)['trialDays'] === 'number' &&
  typeof (v as Record<string, unknown>)['trialSmsDailyCap'] === 'number';
const SIGNUP_MODE_SET = new Set<string>(SIGNUP_MODES);
/** SETTINGS_SIGNUP's `from` and `to`: {signupMode, signupDailyCap}. */
const isSignup = (v: unknown): v is { signupMode: string; signupDailyCap: number } =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as Record<string, unknown>)['signupMode'] === 'string' &&
  SIGNUP_MODE_SET.has((v as Record<string, unknown>)['signupMode'] as string) &&
  typeof (v as Record<string, unknown>)['signupDailyCap'] === 'number';
const isPrices = (v: unknown): v is Record<string, number> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.values(v).every((x) => typeof x === 'number');

const KNOWN_REASONS = new Set(['BAD_CODE', 'CODE_REUSED', 'BAD_BACKUP_CODE', 'TOO_MANY_ATTEMPTS']);
/** Why a system function acted (self-serve step 3, SS-3.6): a SYSTEM entry's `details.cause`. */
const KNOWN_CAUSES = new Set<string>(PLATFORM_SYSTEM_CAUSES);

/** Platform audit entries: who did what, when (cards: they read well at 360 px and 1440 px). */
export function AuditList({ entries }: { entries: PlatformAuditEntry[] }) {
  const t = useTranslations('platform');
  const tModules = useTranslations('platformInstitutes.modules');
  const locale = useLocale() as Locale;
  const label = (action: string) => (KNOWN_ACTIONS.has(action) ? t(`action_${action}`) : action);
  /** A SYSTEM entry's cause as a label; an unknown one as its key. */
  const cause = (e: PlatformAuditEntry): string | null => {
    const c = e.actor === 'SYSTEM' ? e.details?.['cause'] : undefined;
    if (typeof c !== 'string') return null;
    return KNOWN_CAUSES.has(c) ? t(`cause_${c}`) : c;
  };
  const detail = (e: PlatformAuditEntry): string | null => {
    const d = e.details ?? {};
    const reason = d['reason'];
    if (typeof reason === 'string') {
      return KNOWN_REASONS.has(reason) ? t(`reason_${reason}`) : t('auditReason', { reason }); // free text, e.g. from the CLI
    }
    if (typeof d['method'] === 'string') return t(`method_${d['method']}`);
    if (e.action === 'SETTINGS_BKASH_NUMBER') {
      // {from, to}: "— → 01811-000005" (null: not set).
      const phone = (v: unknown) => (typeof v === 'string' ? formatBdPhone(v) : '—');
      return `${phone(d['from'])} → ${phone(d['to'])}`;
    }
    if (
      e.action === 'PAYMENT_CLAIM_APPROVE' &&
      typeof d['amountPaisa'] === 'number' &&
      typeof d['trxId'] === 'string'
    ) {
      return `${formatTaka(d['amountPaisa'], locale)} · ${d['trxId']}`;
    }
    if (
      e.action === 'INSTITUTE_EXIT_DELETE_HELD' &&
      typeof d['from'] === 'string' &&
      typeof d['to'] === 'string'
    ) {
      return t('auditDeleteHeld', {
        from: formatDate(d['from'], locale, 'medium'),
        to: formatDate(d['to'], locale, 'medium'),
      });
    }
    if (e.action === 'SETTINGS_MODULE_PRICES' && isPrices(d['to'])) {
      // {from: {CORE: 0}, to: {CORE: 1200}}: "Core ৳0 → ৳12".
      const from = isPrices(d['from']) ? d['from'] : {};
      return Object.entries(d['to'])
        .map(([m, to]) => {
          const name = PRICED.has(m) ? tModules(m) : m;
          const was = typeof from[m] === 'number' ? formatTaka(from[m], locale) : '—';
          return `${name} ${was} → ${formatTaka(to, locale)}`;
        })
        .join(', ');
    }
    if (
      (e.action === 'SETTINGS_SMS_COST' || e.action === 'SETTINGS_MONTHLY_MINIMUM') &&
      typeof d['to'] === 'number'
    ) {
      const from = typeof d['from'] === 'number' ? formatTaka(d['from'], locale) : '—';
      return `${from} → ${formatTaka(d['to'], locale)}`;
    }
    if (e.action === 'SETTINGS_TRIAL' && isTrial(d['from']) && isTrial(d['to'])) {
      const trial = (v: { trialDays: number; trialSmsDailyCap: number }) =>
        t('auditTrialSettings', {
          days: formatCount(v.trialDays, locale),
          sms: formatCount(v.trialSmsDailyCap, locale),
        });
      return `${trial(d['from'])} → ${trial(d['to'])}`;
    }
    if (e.action === 'SETTINGS_SIGNUP' && isSignup(d['from']) && isSignup(d['to'])) {
      // "Closed, 30 a day → Needs approval, 25 a day".
      const signup = (v: { signupMode: string; signupDailyCap: number }) =>
        t('auditSignupSettings', {
          mode: t(`signupMode_${v.signupMode}`),
          cap: formatCount(v.signupDailyCap, locale),
        });
      return `${signup(d['from'])} → ${signup(d['to'])}`;
    }
    if (e.action === 'SIGNUP_APPROVED' && typeof d['slug'] === 'string') {
      // The link name, or the admin's pick: "alor-poth → alor-poth-2".
      return typeof d['slugBefore'] === 'string' ? `${d['slugBefore']} → ${d['slug']}` : d['slug'];
    }
    if (
      e.action === 'STUDENT_DAYS_RECORD' &&
      typeof d['day'] === 'string' &&
      typeof d['institutes'] === 'number' &&
      typeof d['written'] === 'number'
    ) {
      // {day, institutes, written}: "15 Jan 2027: 3 of 12 institutes' counts recorded".
      return t('auditStudentDays', {
        day: formatDate(d['day'], locale, 'medium'),
        written: formatCount(d['written'], locale),
        institutes: formatCount(d['institutes'], locale),
      });
    }
    if (e.action === 'PACKAGE_CREATE' || e.action === 'PACKAGE_UPDATE') {
      // {after: {name_bn, name_en, …}}: the package's name as it is after the change.
      const after = d['after'];
      if (typeof after === 'object' && after !== null) {
        const a = after as Record<string, unknown>;
        const name = locale === 'bn' ? a['name_bn'] : a['name_en'];
        if (typeof name === 'string') return name;
      }
    }
    if (
      e.action === 'PACKAGE_ORDER' &&
      typeof d['from'] === 'number' &&
      typeof d['to'] === 'number'
    ) {
      return t('auditPackageOrder', {
        from: formatCount(d['from'] + 1, locale),
        to: formatCount(d['to'] + 1, locale),
      });
    }
    if (
      e.action === 'SETTINGS_BILLING_MODELS' &&
      typeof d['from'] === 'string' &&
      typeof d['to'] === 'string' &&
      BILLING_MODELS.has(d['from']) &&
      BILLING_MODELS.has(d['to'])
    ) {
      return `${t(`billingModels_${d['from']}`)} → ${t(`billingModels_${d['to']}`)}`;
    }
    if (typeof d['module'] === 'string' && MODULES.has(d['module'])) return tModules(d['module']);
    if (typeof d['phone'] === 'string') return formatBdPhone(d['phone']);
    return null;
  };
  if (entries.length === 0) return <p className="text-muted-foreground">{t('auditEmpty')}</p>;
  return (
    <ul
      className="flex flex-col divide-y rounded-xl border bg-card"
      data-testid="platform-audit-list"
    >
      {entries.map((e) => {
        const extra = detail(e);
        const why = cause(e);
        return (
          <li
            key={e.id}
            className="flex flex-col gap-1 px-4 py-3"
            data-testid="platform-audit-entry"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{label(e.action)}</span>
              {e.action === 'LOGIN_FAILED' && <Badge variant="warning">{t('failed')}</Badge>}
              {e.targetTenantName && <Badge variant="soft">{e.targetTenantName}</Badge>}
            </div>
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1" data-testid="platform-audit-actor">
                {e.actor === 'CLI' ? (
                  <TerminalIcon aria-hidden className="size-3.5" />
                ) : e.actor === 'SYSTEM' ? (
                  <CogIcon aria-hidden className="size-3.5" />
                ) : (
                  <UserRoundIcon aria-hidden className="size-3.5" />
                )}
                {e.actor === 'CLI'
                  ? t('actorCli')
                  : e.actor === 'SYSTEM'
                    ? t('actorSystem')
                    : (e.adminName ?? '—')}
              </span>
              {why && (
                <Badge variant="outline" data-testid="platform-audit-cause">
                  {why}
                </Badge>
              )}
              <span>
                {formatDate(new Date(e.createdAt), locale, 'medium')} ·{' '}
                {formatTime(new Date(e.createdAt), locale)}
              </span>
              {extra && <span className="break-words">{extra}</span>}
              {e.ip && (
                <span dir="ltr" className="font-numeric">
                  {e.ip}
                </span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
