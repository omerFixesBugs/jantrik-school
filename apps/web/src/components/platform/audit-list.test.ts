import type { PlatformAuditEntry } from '@jantrik/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AuditList } from './audit-list';

// Self-serve step 3 (SS-3.6): a system function's entries (actor SYSTEM: no admin, no ip, the cause
// in details.cause) show as "System" with the cause as a label, as the CLI's show as the server
// command. Messages: each call's namespace and key, as text.

vi.mock('next-intl', () => ({
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
  useLocale: () => 'en',
}));

const entry = (over: Partial<PlatformAuditEntry>): PlatformAuditEntry => ({
  id: '00000000-0000-4000-8000-000000000001',
  createdAt: '2026-12-01T00:00:00.000Z',
  actor: 'ADMIN',
  adminName: 'Rahim Uddin',
  action: 'INVOICES_GENERATE',
  targetTenantId: null,
  targetTenantName: null,
  entity: 'platform_invoice',
  entityId: null,
  details: { month: '2026-12-01', created: 3, skipped: {} },
  ip: '203.0.113.7',
  ...over,
});
const render = (e: PlatformAuditEntry) =>
  renderToStaticMarkup(createElement(AuditList, { entries: [e] }));
const actorOf = (html: string) =>
  /data-testid="platform-audit-actor"[^>]*>(.*?)<\/span>/.exec(html)?.[1] ?? '';

describe('the platform audit list: who acted', () => {
  it('a SYSTEM entry is "System", with its cause as a label and no admin or ip', () => {
    const html = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        details: { month: '2026-12-01', created: 3, skipped: {}, cause: 'MONTHLY_INVOICES' },
      }),
    );
    expect(actorOf(html)).toContain('platform.actorSystem');
    expect(html).toContain('data-testid="platform-audit-cause"');
    expect(html).toContain('platform.cause_MONTHLY_INVOICES');
    expect(html).toContain('platform.action_INVOICES_GENERATE');
    expect(html).not.toContain('—');
  });

  // Review round 2 of #212: a system run's entry also lists the institutes a void holds
  // (`details.voidedTenants`, ids). The entry renders as before: the list is not shown as a detail.
  it('a system run that names the institutes a void holds renders as before', () => {
    const html = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        details: {
          month: '2026-12-01',
          created: 3,
          skipped: { voided: 1 },
          cause: 'MONTHLY_INVOICES',
          voidedTenants: ['00000000-0000-4000-8000-0000000000aa'],
        },
      }),
    );
    expect(actorOf(html)).toContain('platform.actorSystem');
    expect(html).toContain('platform.cause_MONTHLY_INVOICES');
    expect(html).toContain('platform.action_INVOICES_GENERATE');
    expect(html).not.toContain('00000000-0000-4000-8000-0000000000aa');
  });

  it('an unknown cause shows as its key', () => {
    const html = render(
      entry({ actor: 'SYSTEM', adminName: null, ip: null, details: { cause: 'SOMETHING_NEW' } }),
    );
    expect(html).toMatch(/data-testid="platform-audit-cause"[^>]*>SOMETHING_NEW</);
  });

  // Self-serve step 4a: the daily trial job records a lapsed trial's exit as the system.
  it('a lapsed trial’s exit is "System", the cause TRIAL_LAPSED, with the exit’s reason', () => {
    const html = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        action: 'INSTITUTE_EXIT_RECORDED',
        targetTenantName: 'Green School',
        entity: 'tenant_exit',
        details: {
          cause: 'TRIAL_LAPSED',
          kind: 'TRIAL_LAPSED',
          reason: 'The free trial ended on 2026-12-27.',
          accessEndsOn: '2026-12-29',
        },
      }),
    );
    expect(actorOf(html)).toContain('platform.actorSystem');
    expect(html).toContain('platform.cause_TRIAL_LAPSED');
    expect(html).toContain('platform.action_INSTITUTE_EXIT_RECORDED');
    expect(html).toContain('platform.auditReason');
    expect(html).toContain('Green School');
  });

  // Self-serve 5a-2 (SS-5a2.2): the daily sample of the day's student counts, as the system, with
  // its day and counts, only when it wrote a row.
  it('a student-days sample is "System", the cause STUDENT_DAYS, with its day and counts', () => {
    const html = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        action: 'STUDENT_DAYS_RECORD',
        entity: 'tenant_student_days',
        details: { day: '2027-01-15', institutes: 12, written: 3, cause: 'STUDENT_DAYS' },
      }),
    );
    expect(actorOf(html)).toContain('platform.actorSystem');
    expect(html).toContain('platform.cause_STUDENT_DAYS');
    expect(html).toContain('platform.action_STUDENT_DAYS_RECORD');
    expect(html).toContain('platform.auditStudentDays');
  });

  it('a trial settings change shows both values', () => {
    const html = render(
      entry({
        action: 'SETTINGS_TRIAL',
        entity: 'platform_settings',
        details: {
          from: { trialDays: 15, trialSmsDailyCap: 30 },
          to: { trialDays: 21, trialSmsDailyCap: 0 },
        },
      }),
    );
    expect(html).toContain('platform.action_SETTINGS_TRIAL');
    expect(html).toContain('platform.auditTrialSettings → platform.auditTrialSettings');
  });

  // Self-serve step 5b: Jantrik's bKash number, a claim decided, a lapsed trial lifted when its
  // first invoice is paid, and its deletion held while that invoice is due.
  it('the bKash number’s change, a claim approved or rejected, a lift and a deletion held', () => {
    const number = render(
      entry({
        action: 'SETTINGS_BKASH_NUMBER',
        entity: 'platform_settings',
        details: { from: null, to: '+8801811000005' },
      }),
    );
    expect(number).toContain('platform.action_SETTINGS_BKASH_NUMBER');
    expect(number).toContain('— → 01811-000005');
    const approved = render(
      entry({
        action: 'PAYMENT_CLAIM_APPROVE',
        entity: 'platform_payment_claim',
        details: { amountPaisa: 50_000, claimedPaisa: 50_000, trxId: 'ABCD123456' },
      }),
    );
    expect(approved).toContain('platform.action_PAYMENT_CLAIM_APPROVE');
    expect(approved).toContain('৳500 · ABCD123456');
    const rejected = render(
      entry({
        action: 'PAYMENT_CLAIM_REJECT',
        entity: 'platform_payment_claim',
        details: { amountPaisa: 50_000, trxId: 'ABCD123456', reason: 'No such payment' },
      }),
    );
    expect(rejected).toContain('platform.action_PAYMENT_CLAIM_REJECT');
    expect(rejected).toContain('platform.auditReason');
    const lifted = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        action: 'INSTITUTE_EXIT_CANCELLED',
        entity: 'tenant_exit',
        details: { cause: 'INVOICE_PAID', reason: 'The first invoice was paid.' },
      }),
    );
    expect(lifted).toContain('platform.cause_INVOICE_PAID');
    expect(lifted).toContain('platform.action_INSTITUTE_EXIT_CANCELLED');
    const held = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        action: 'INSTITUTE_EXIT_DELETE_HELD',
        entity: 'tenant_exit',
        details: { cause: 'FIRST_INVOICE', from: '2027-02-20', to: '2027-03-12' },
      }),
    );
    expect(held).toContain('platform.action_INSTITUTE_EXIT_DELETE_HELD');
    expect(held).toContain('platform.auditDeleteHeld');
  });

  // Self-serve step 6c: the sign-up settings changed, a sign-up approved (its link name, or the
  // admin's pick), rejected or given another trial (the reason), and the institute a sign-up made.
  it('the sign-up settings, a sign-up approved, rejected or given another trial', () => {
    const settings = render(
      entry({
        action: 'SETTINGS_SIGNUP',
        entity: 'platform_settings',
        details: {
          from: { signupMode: 'CLOSED', signupDailyCap: 30 },
          to: { signupMode: 'APPROVAL', signupDailyCap: 25 },
        },
      }),
    );
    expect(settings).toContain('platform.action_SETTINGS_SIGNUP');
    expect(settings).toContain('platform.auditSignupSettings → platform.auditSignupSettings');
    const odd = render(
      entry({
        action: 'SETTINGS_SIGNUP',
        entity: 'platform_settings',
        details: { from: { signupMode: 'SOMETIMES', signupDailyCap: 30 }, to: null },
      }),
    );
    expect(odd).not.toContain('platform.auditSignupSettings');
    const approved = render(
      entry({
        action: 'SIGNUP_APPROVED',
        entity: 'signup_request',
        details: { slug: 'alor-poth', slugBefore: null, queuedReason: 'APPROVAL_MODE' },
      }),
    );
    expect(approved).toContain('platform.action_SIGNUP_APPROVED');
    expect(approved).toContain('alor-poth');
    expect(approved).not.toContain('→');
    const renamed = render(
      entry({
        action: 'SIGNUP_APPROVED',
        entity: 'signup_request',
        details: { slug: 'alor-poth-2', slugBefore: 'alor-poth' },
      }),
    );
    expect(renamed).toContain('alor-poth → alor-poth-2');
    const rejected = render(
      entry({
        action: 'SIGNUP_REJECTED',
        entity: 'signup_request',
        details: { reason: 'Not an institute', slug: 'alor-poth', queuedReason: 'DAILY_CAP' },
      }),
    );
    expect(rejected).toContain('platform.action_SIGNUP_REJECTED');
    expect(rejected).toContain('platform.auditReason');
    const released = render(
      entry({
        action: 'SIGNUP_TRIAL_RELEASED',
        entity: 'signup_request',
        targetTenantName: 'Alor Poth',
        details: { reason: 'The first one was a test', slug: 'alor-poth' },
      }),
    );
    expect(released).toContain('platform.action_SIGNUP_TRIAL_RELEASED');
    expect(released).toContain('platform.auditReason');
    const made = render(
      entry({
        actor: 'SYSTEM',
        adminName: null,
        ip: null,
        action: 'INSTITUTE_CREATE',
        entity: 'tenant',
        details: { cause: 'SELF_SERVE_SIGNUP' },
      }),
    );
    expect(made).toContain('platform.cause_SELF_SERVE_SIGNUP');
  });

  it('an admin’s and the CLI’s entries are as before, with no cause label', () => {
    const admin = render(entry({}));
    expect(actorOf(admin)).toContain('Rahim Uddin');
    expect(admin).toContain('203.0.113.7');
    expect(admin).not.toContain('platform-audit-cause');
    const cli = render(
      entry({ actor: 'CLI', adminName: null, ip: null, action: 'ADMIN_CREATE', details: {} }),
    );
    expect(actorOf(cli)).toContain('platform.actorCli');
    expect(cli).not.toContain('platform-audit-cause');
    // Only a SYSTEM entry's cause is a label.
    const notSystem = render(entry({ details: { cause: 'MONTHLY_INVOICES' } }));
    expect(notSystem).not.toContain('platform-audit-cause');
  });
});
