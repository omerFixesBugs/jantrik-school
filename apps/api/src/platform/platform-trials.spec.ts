import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  invoiceReference,
  invoiceSmsText,
  trialReminderSmsText,
  type PlatformGenerateResult,
} from '@jantrik/shared';
import type { Job, Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.js';
import type { ExitMove, InstituteExitService } from '../exits/institute-exit.service.js';
import type { SmsService } from '../sms/sms.service.js';
import type {
  InvoiceReminder,
  LapsedTrial,
  PlatformSystemService,
  TrialLapse,
  TrialReminder,
} from './platform-system.js';
import {
  PlatformTrialsProcessor,
  PlatformTrialsService,
  TRIAL_DAILY_JOB,
} from './platform-trials.js';

// The daily trial job (self-serve step 4a, SS-4a.5): after the lapse, each institute with an
// open TRIAL_LAPSED exit not yet read-only (those lapsed now, and any an earlier run left) goes
// the way an admin's exit does (listed for the sweep, then moved at once), one failing stops none
// of the rest, and the log carries counts only. Then the reminders (self-serve step 4b, SS-4b.4):
// claimed, then one SMS per owner's phone; one failing stops none of the rest, and every failure
// is counted so the job fails for its retry. Last, the first invoices (self-serve step 5a,
// SS-5a.7): a failed run counts one failure. After the lapse and its moves, the lift's safety run
// (self-serve step 5b, SS-5b.11): a failed run counts one failure, and stops nothing after it.
// After the trial lapse, the unpaid lapse (self-serve step 5c, SS-5c.1 to SS-5c.4): each institute
// lapsed now is listed for the sweep (its access ends tomorrow), and any whose access has ended is
// moved, as the trial's. Last, the invoice SMS (SS-5c.9): claimed after the first invoices (so an
// invoice issued this morning gets its issue-day SMS), then one SMS per owner's phone.

const lapsed: LapsedTrial[] = [
  { tenantId: '0190a000-0000-7000-8000-000000000001', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000002', accessEndsOn: '2027-01-02' },
  { tenantId: '0190a000-0000-7000-8000-000000000003', accessEndsOn: '2027-01-02' },
];

const job = (
  moves: (ExitMove | Error)[],
  reminders: TrialReminder[] = [],
  web: string | null = 'https://app.example.com/',
  invoices: InvoiceReminder[] = [],
) => {
  const calls: string[] = [];
  const system = {
    lapseTrials: vi.fn((): Promise<TrialLapse> => {
      calls.push('lapse');
      return Promise.resolve({ lapsed, pending: lapsed });
    }),
    trialReminders: vi.fn((): Promise<TrialReminder[]> => {
      calls.push('claim');
      return Promise.resolve(reminders);
    }),
    firstInvoices: vi.fn((): Promise<PlatformGenerateResult> => {
      calls.push('first invoices');
      return Promise.resolve({ created: 0, skipped: {} });
    }),
    lift: vi.fn((): Promise<{ lifted: string[] }> => {
      calls.push('lift');
      return Promise.resolve({ lifted: [] });
    }),
    lapseUnpaid: vi.fn((): Promise<TrialLapse> => {
      calls.push('unpaid lapse');
      return Promise.resolve({ lapsed: [], pending: [] });
    }),
    invoiceReminders: vi.fn((): Promise<InvoiceReminder[]> => {
      calls.push('invoice claim');
      return Promise.resolve(invoices);
    }),
  };
  const exits = {
    track: vi.fn((id: string) => {
      calls.push(`track ${id}`);
      return Promise.resolve();
    }),
    archiveIfDue: vi.fn((id: string) => {
      calls.push(`move ${id}`);
      const m = moves[calls.filter((c) => c.startsWith('move')).length - 1]!;
      return m instanceof Error ? Promise.reject(m) : Promise.resolve(m);
    }),
  };
  const sms = {
    send: vi.fn((to: string, text: string, purpose: string) => {
      calls.push(`sms ${to} ${purpose}`);
      return Promise.resolve();
    }),
  };
  const config = { get: vi.fn(() => web ?? undefined) };
  const service = new PlatformTrialsService(
    system as unknown as PlatformSystemService,
    exits as unknown as InstituteExitService,
    sms as unknown as SmsService,
    config as unknown as ConfigService<Env, true>,
  );
  /** The calls of the lapse's moves only. */
  const moveCalls = () => calls.filter((c) => c.startsWith('track') || c.startsWith('move'));
  return { service, calls, moveCalls, system, exits, sms };
};

const reminder = (n: number, over: Partial<TrialReminder> = {}): TrialReminder => ({
  tenantId: `0190b000-0000-7000-8000-00000000000${n}`,
  name: `Shapla ${n}`,
  locale: 'bn',
  trialEndsOn: '2027-01-08',
  daysLeft: 7,
  phones: [`+88017000000${n}1`, `+88017000000${n}2`],
  ...over,
});
const noReminders = {
  unpaid: 0,
  lifted: 0,
  reminded: 0,
  invoiceReminded: 0,
  smsQueued: 0,
  firstInvoices: 0,
};
/** An invoice SMS claimed by the run (SS-5c.9). */
const invoiceReminder = (n: number, over: Partial<InvoiceReminder> = {}): InvoiceReminder => ({
  tenantId: `0190e000-0000-7000-8000-00000000000${n}`,
  invoiceId: `0190f000-0000-7000-8000-0000000000${n}${n}`,
  kind: 'ISSUE',
  name: `Kamini ${n}`,
  locale: 'bn',
  duePaisa: 125_000,
  dueOn: '2027-01-10',
  readOnlyOn: '2027-01-26',
  phones: [`+88019000000${n}1`],
  ...over,
});

afterEach(() => vi.restoreAllMocks());

describe('PlatformTrialsService', () => {
  it('lists each lapsed institute for the sweep, then moves it; logs counts only', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, moveCalls } = job(['ARCHIVED', 'NOT_DUE', new Error('boom 0190a000')]);
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 1,
      ...noReminders,
      failures: 1,
    });
    expect(moveCalls()).toEqual(
      lapsed.flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    );
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 0 unpaid, 0 re-driven, 1 read-only, ' +
        '0 lifted, 0 reminded, 0 invoice reminders, 0 SMS queued, ' +
        '0 first invoices, 1 failures',
    );
    // The failure by its error's name, never its message or the institute.
    expect(error).toHaveBeenCalledWith('Trial lapse: a move to read-only failed: Error');
    for (const [line] of [...log.mock.calls, ...error.mock.calls]) {
      expect(String(line)).not.toMatch(/0190a000|boom/);
    }
  });

  // The review of #213 (SF1): listing and moving are tried apart, so a listing that fails (Redis)
  // still tries the move, and a move that fails was still listed for the sweep (above).
  it('a listing for the sweep that fails still tries the move', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, moveCalls, exits } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED']);
    exits.track.mockRejectedValueOnce(new Error('redis down 0190a000'));
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 3,
      ...noReminders,
      failures: 1,
    });
    expect(exits.archiveIfDue).toHaveBeenCalledWith(lapsed[0]!.tenantId);
    expect(moveCalls()).toEqual([
      `move ${lapsed[0]!.tenantId}`,
      ...lapsed.slice(1).flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    ]);
    expect(error).toHaveBeenCalledWith('Trial lapse: a listing for the sweep failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190a000|redis/);
  });

  it('an institute whose listing and move both fail counts as one failure', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, exits } = job([new Error('db'), 'ARCHIVED', 'ARCHIVED']);
    exits.track.mockRejectedValueOnce(new Error('redis'));
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 2,
      ...noReminders,
      failures: 1,
    });
    expect(error).toHaveBeenCalledTimes(2);
  });

  // SF1: an earlier run's lapse whose move failed or never ran (the worker stopped after the
  // lapse's commit) is moved by this run, beside the ones it lapses now.
  it('moves, beside those it lapses now, the lapsed institutes an earlier run left unmoved', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, moveCalls, system } = job(['ARCHIVED', 'ARCHIVED']);
    system.lapseTrials.mockResolvedValueOnce({
      lapsed: [lapsed[1]!],
      pending: [lapsed[0]!, lapsed[1]!],
    });
    await expect(service.run()).resolves.toEqual({
      lapsed: 1,
      redriven: 1,
      readOnly: 2,
      ...noReminders,
      failures: 0,
    });
    expect(moveCalls()).toEqual(
      lapsed.slice(0, 2).flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    );
    expect(log).toHaveBeenCalledWith(
      'Trial job: 1 lapsed, 0 unpaid, 1 re-driven, 2 read-only, ' +
        '0 lifted, 0 reminded, 0 invoice reminders, 0 SMS queued, ' +
        '0 first invoices, 0 failures',
    );
  });

  it('a run that lapses nothing and finds nothing unmoved moves nothing', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, moveCalls, system } = job([]);
    system.lapseTrials.mockResolvedValueOnce({ lapsed: [], pending: [] });
    await expect(service.run()).resolves.toEqual({
      lapsed: 0,
      redriven: 0,
      readOnly: 0,
      ...noReminders,
      failures: 0,
    });
    expect(moveCalls()).toEqual([]);
  });

  // ─────────────── The reminders (self-serve step 4b, SS-4b.2 to SS-4b.4) ───────────────

  it('claims the reminders after the lapse and the moves, then queues one SMS per owner’s phone', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const english = reminder(2, { locale: 'en', daysLeft: 0, phones: ['+8801800000021'] });
    const { service, calls, sms } = job(
      ['ARCHIVED', 'ARCHIVED', 'ARCHIVED'],
      [reminder(1), english],
    );
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 3,
      unpaid: 0,
      lifted: 0,
      reminded: 2,
      invoiceReminded: 0,
      smsQueued: 3,
      firstInvoices: 0,
      failures: 0,
    });
    expect(calls).toEqual([
      'lapse',
      ...lapsed.flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
      'unpaid lapse',
      'lift',
      'claim',
      ...reminder(1).phones.map((p) => `sms ${p} TRIAL_REMINDER`),
      'sms +8801800000021 TRIAL_REMINDER',
      'first invoices',
      'invoice claim',
    ]);
    // The institute's language and name, the link to /billing on the public web address (self-serve
    // step 5a: where the owner chooses a plan).
    const link = 'https://app.example.com/billing';
    expect(sms.send.mock.calls[0]![1]).toBe(
      trialReminderSmsText({ locale: 'bn', daysLeft: 7, name: 'Shapla 1', link }),
    );
    expect(sms.send.mock.calls[2]![1]).toBe(
      trialReminderSmsText({ locale: 'en', daysLeft: 0, name: 'Shapla 2', link }),
    );
    expect(sms.send.mock.calls[2]![1]).toContain(link);
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 0 unpaid, 0 re-driven, 3 read-only, ' +
        '0 lifted, 2 reminded, 0 invoice reminders, 3 SMS queued, ' +
        '0 first invoices, 0 failures',
    );
    for (const [line] of log.mock.calls) expect(String(line)).not.toMatch(/0190|\+880|Shapla/);
  });

  it('without a public web address, the SMS asks without a link', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, sms } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)], null);
    await service.run();
    expect(sms.send.mock.calls[0]![1]).toBe(
      trialReminderSmsText({ locale: 'bn', daysLeft: 7, name: 'Shapla 1', link: null }),
    );
  });

  it('an SMS that cannot be queued counts one failure and stops none of the rest', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, sms } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1), reminder(2)]);
    sms.send.mockRejectedValueOnce(new Error('redis down +880170000011'));
    await expect(service.run()).resolves.toMatchObject({
      lifted: 0,
      reminded: 2,
      smsQueued: 3,
      failures: 1,
    });
    expect(sms.send).toHaveBeenCalledTimes(4);
    expect(error).toHaveBeenCalledWith('Trial reminders: an SMS could not be queued: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/\+880|redis/);
  });

  it('a claim that fails counts one failure; a lapse that fails still sends the reminders', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const claimFails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    claimFails.system.trialReminders.mockRejectedValueOnce(new Error('deadlock 0190b000'));
    await expect(claimFails.service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 0,
      readOnly: 3,
      ...noReminders,
      failures: 1,
    });
    expect(claimFails.sms.send).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('Trial reminders: the claim failed: Error');

    const lapseFails = job([], [reminder(1)]);
    lapseFails.system.lapseTrials.mockRejectedValueOnce(new Error('timeout 0190a000'));
    await expect(lapseFails.service.run()).resolves.toEqual({
      lapsed: 0,
      redriven: 0,
      readOnly: 0,
      unpaid: 0,
      lifted: 0,
      reminded: 1,
      invoiceReminded: 0,
      smsQueued: 2,
      firstInvoices: 0,
      failures: 1,
    });
    expect(lapseFails.moveCalls()).toEqual([]);
    expect(error).toHaveBeenCalledWith('Trial lapse: the lapse failed: Error');
    for (const [line] of error.mock.calls)
      expect(String(line)).not.toMatch(/0190|deadlock|timeout/);
  });

  it('issues the first invoices before the invoice SMS; a run that fails counts one failure', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const issued = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    issued.system.firstInvoices.mockImplementationOnce(() => {
      issued.calls.push('first invoices');
      return Promise.resolve({ created: 2, skipped: { exists: 5 } });
    });
    await expect(issued.service.run()).resolves.toMatchObject({ firstInvoices: 2, failures: 0 });
    expect(issued.calls.slice(-2)).toEqual(['first invoices', 'invoice claim']);
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 0 unpaid, 0 re-driven, 3 read-only, ' +
        '0 lifted, 1 reminded, 0 invoice reminders, 2 SMS queued, ' +
        '2 first invoices, 0 failures',
    );

    const fails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    fails.system.firstInvoices.mockRejectedValueOnce(new Error('deadlock 0190c000'));
    await expect(fails.service.run()).resolves.toMatchObject({
      lifted: 0,
      reminded: 1,
      smsQueued: 2,
      firstInvoices: 0,
      failures: 1,
    });
    expect(error).toHaveBeenCalledWith('First invoices: the run failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|deadlock/);
  });

  // ───────── The lift's safety run (self-serve step 5b, SS-5b.11) ─────────

  it('lifts after the lapse and its moves, before the reminders; counts what it lifted', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const lifts = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    lifts.system.lift.mockImplementationOnce(() => {
      lifts.calls.push('lift');
      return Promise.resolve({ lifted: [lapsed[0]!.tenantId, lapsed[1]!.tenantId] });
    });
    await expect(lifts.service.run()).resolves.toMatchObject({ lifted: 2, failures: 0 });
    const order = lifts.calls.filter((c) => !c.startsWith('track') && !c.startsWith('sms'));
    expect(order).toEqual([
      'lapse',
      ...lapsed.map((l) => `move ${l.tenantId}`),
      'unpaid lapse',
      'lift',
      'claim',
      'first invoices',
      'invoice claim',
    ]);
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 0 unpaid, 0 re-driven, 3 read-only, ' +
        '2 lifted, 1 reminded, 0 invoice reminders, 2 SMS queued, ' +
        '0 first invoices, 0 failures',
    );
    // Counts only: never an institute.
    for (const [line] of log.mock.calls) expect(String(line)).not.toMatch(/0190a000/);
  });

  it('a lift that fails counts one failure; the reminders and the first invoices still run', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    fails.system.lift.mockRejectedValueOnce(new Error('deadlock 0190d000'));
    await expect(fails.service.run()).resolves.toMatchObject({
      lifted: 0,
      reminded: 1,
      smsQueued: 2,
      failures: 1,
    });
    expect(fails.calls.slice(-2)).toEqual(['first invoices', 'invoice claim']);
    expect(error).toHaveBeenCalledWith('Lift: the run failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|deadlock/);
  });

  // ───────── The unpaid lapse (self-serve step 5c, SS-5c.1 to SS-5c.4) ─────────

  const unpaid: LapsedTrial[] = [
    // An earlier run's: its access ended today, the sweep has not moved it.
    { tenantId: '0190e000-0000-7000-8000-0000000000a1', accessEndsOn: '2027-01-02' },
    // Lapsed now: read-only from tomorrow.
    { tenantId: '0190e000-0000-7000-8000-0000000000a2', accessEndsOn: '2027-01-03' },
  ];

  it('after the trial lapse, lists each unpaid lapse for the sweep and moves those due', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, moveCalls, system, calls } = job([
      'ARCHIVED',
      'ARCHIVED',
      'ARCHIVED',
      'ARCHIVED',
      'NOT_DUE',
    ]);
    system.lapseUnpaid.mockImplementationOnce(() => {
      calls.push('unpaid lapse');
      return Promise.resolve({ lapsed: [unpaid[1]!], pending: [unpaid[0]!] });
    });
    await expect(service.run()).resolves.toEqual({
      lapsed: 3,
      redriven: 1,
      readOnly: 4,
      ...noReminders,
      unpaid: 1,
      failures: 0,
    });
    expect(moveCalls().slice(6)).toEqual(
      unpaid.flatMap((l) => [`track ${l.tenantId}`, `move ${l.tenantId}`]),
    );
    expect(calls.indexOf('unpaid lapse')).toBeGreaterThan(
      calls.indexOf(`move ${lapsed[2]!.tenantId}`),
    );
    expect(calls.indexOf('unpaid lapse')).toBeLessThan(calls.indexOf('lift'));
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 1 unpaid, 1 re-driven, 4 read-only, ' +
        '0 lifted, 0 reminded, 0 invoice reminders, 0 SMS queued, ' +
        '0 first invoices, 0 failures',
    );
    for (const [line] of log.mock.calls) expect(String(line)).not.toMatch(/0190e000/);
  });

  it('an unpaid lapse that fails counts one failure; the lift, the reminders and the SMS still run', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)], undefined, [
      invoiceReminder(1),
    ]);
    fails.system.lapseUnpaid.mockRejectedValueOnce(new Error('deadlock 0190e000'));
    await expect(fails.service.run()).resolves.toMatchObject({
      unpaid: 0,
      reminded: 1,
      invoiceReminded: 1,
      smsQueued: 3,
      failures: 1,
    });
    expect(fails.system.lift).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('Unpaid lapse: the lapse failed: Error');
    for (const [line] of error.mock.calls) expect(String(line)).not.toMatch(/0190|deadlock/);
  });

  it('an unpaid lapse’s listing or move that fails counts one failure per institute', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, system, calls, exits } = job([
      'ARCHIVED',
      'ARCHIVED',
      'ARCHIVED',
      new Error('db 0190e000'),
      'NOT_DUE',
    ]);
    system.lapseUnpaid.mockImplementationOnce(() => {
      calls.push('unpaid lapse');
      return Promise.resolve({ lapsed: [unpaid[1]!], pending: [unpaid[0]!] });
    });
    exits.track.mockImplementation((id: string) => {
      calls.push(`track ${id}`);
      return id === unpaid[1]!.tenantId ? Promise.reject(new Error('redis')) : Promise.resolve();
    });
    await expect(service.run()).resolves.toMatchObject({ unpaid: 1, readOnly: 3, failures: 2 });
    expect(error).toHaveBeenCalledWith('Unpaid lapse: a move to read-only failed: Error');
    expect(error).toHaveBeenCalledWith('Unpaid lapse: a listing for the sweep failed: Error');
  });

  // ───────── The invoice SMS (self-serve step 5c, SS-5c.9, SS-5c.10) ─────────

  it('claims the invoice SMS last, then queues one per owner’s phone in the institute’s language', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const english = invoiceReminder(2, {
      locale: 'en',
      kind: 'OVERDUE',
      duePaisa: 30_050,
      phones: ['+8801900000021', '+8801900000022'],
    });
    const { service, calls, sms } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)], null, [
      invoiceReminder(1),
      english,
    ]);
    await expect(service.run()).resolves.toMatchObject({
      reminded: 1,
      invoiceReminded: 2,
      smsQueued: 5,
      failures: 0,
    });
    expect(calls.slice(calls.indexOf('first invoices'))).toEqual([
      'first invoices',
      'invoice claim',
      'sms +8801900000011 INVOICE_REMINDER',
      'sms +8801900000021 INVOICE_REMINDER',
      'sms +8801900000022 INVOICE_REMINDER',
    ]);
    const texts = sms.send.mock.calls.filter((c) => c[2] === 'INVOICE_REMINDER').map((c) => c[1]);
    expect(texts[0]).toBe(
      invoiceSmsText({
        locale: 'bn',
        kind: 'ISSUE',
        duePaisa: 125_000,
        dueOn: '2027-01-10',
        reference: invoiceReference(invoiceReminder(1).invoiceId),
        readOnlyOn: '2027-01-26',
        name: 'Kamini 1',
      }),
    );
    expect(texts[1]).toBe(
      invoiceSmsText({
        locale: 'en',
        kind: 'OVERDUE',
        duePaisa: 30_050,
        dueOn: '2027-01-10',
        reference: invoiceReference(english.invoiceId),
        readOnlyOn: '2027-01-26',
        name: 'Kamini 2',
      }),
    );
    expect(texts[2]).toBe(texts[1]);
    expect(log).toHaveBeenCalledWith(
      'Trial job: 3 lapsed, 0 unpaid, 0 re-driven, 3 read-only, ' +
        '0 lifted, 1 reminded, 2 invoice reminders, 5 SMS queued, ' +
        '0 first invoices, 0 failures',
    );
    for (const [line] of log.mock.calls) expect(String(line)).not.toMatch(/0190|\+880|Kamini/);
  });

  it('an invoice SMS claim that fails counts one failure; an SMS not queued counts one', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const claimFails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [], null, [invoiceReminder(1)]);
    claimFails.system.invoiceReminders.mockRejectedValueOnce(new Error('timeout 0190f000'));
    await expect(claimFails.service.run()).resolves.toMatchObject({
      invoiceReminded: 0,
      smsQueued: 0,
      failures: 1,
    });
    expect(error).toHaveBeenCalledWith('Invoice SMS: the claim failed: Error');

    const sendFails = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [], null, [
      invoiceReminder(1, { phones: ['+8801900000011', '+8801900000012'] }),
      invoiceReminder(2),
    ]);
    sendFails.sms.send.mockRejectedValueOnce(new Error('redis down +8801900000011'));
    await expect(sendFails.service.run()).resolves.toMatchObject({
      invoiceReminded: 2,
      smsQueued: 2,
      failures: 1,
    });
    expect(sendFails.sms.send).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalledWith('Invoice SMS: an SMS could not be queued: Error');
    for (const [line] of error.mock.calls) {
      expect(String(line)).not.toMatch(/0190|\+880|redis|timeout/);
    }
  });
});

describe('PlatformTrialsProcessor', () => {
  // One scheduler for all instances at 09:00 Dhaka (SS-4a.5); a failed run is tried twice more,
  // a minute and then two later (the review of #213, N5): the run is idempotent, and a retry also
  // makes the moves still pending (SF1).
  it('upserts the 09:00 Dhaka scheduler with three attempts and exponential backoff', async () => {
    const queue = { upsertJobScheduler: vi.fn(() => Promise.resolve()) };
    const processor = new PlatformTrialsProcessor(
      queue as unknown as Queue,
      {} as unknown as PlatformTrialsService,
    );
    await processor.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      TRIAL_DAILY_JOB,
      { pattern: '0 9 * * *', tz: 'Asia/Dhaka' },
      {
        name: TRIAL_DAILY_JOB,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      },
    );
  });

  // A listing or move that failed fails the job after the run, so BullMQ's retry makes it a
  // minute later; the other institutes were all handled first (the review of #213, round 2).
  const processorWith = (result: { failures: number }) => {
    const trials = {
      run: vi.fn(() =>
        Promise.resolve({ lapsed: 3, redriven: 0, readOnly: 2, ...noReminders, ...result }),
      ),
    };
    const processor = new PlatformTrialsProcessor(
      {} as unknown as Queue,
      trials as unknown as PlatformTrialsService,
    );
    return { processor, trials };
  };

  it('fails the job after the run when anything failed, so BullMQ retries it', async () => {
    const { processor, trials } = processorWith({ failures: 1 });
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).rejects.toThrow(
      'Trial job: 1 failures; retrying',
    );
    expect(trials.run).toHaveBeenCalledTimes(1);
  });

  it('completes the job when nothing failed, and runs nothing for another job name', async () => {
    const { processor, trials } = processorWith({ failures: 0 });
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).resolves.toBeUndefined();
    await expect(processor.process({ name: 'other' } as Job)).resolves.toBeUndefined();
    expect(trials.run).toHaveBeenCalledTimes(1);
  });

  it('a real run with a failed move fails the job after moving the rest', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, calls } = job(['ARCHIVED', new Error('boom'), 'ARCHIVED'], [reminder(1)]);
    const processor = new PlatformTrialsProcessor({} as unknown as Queue, service);
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).rejects.toThrow(
      'Trial job: 1 failures; retrying',
    );
    expect(calls.filter((c) => c.startsWith('move'))).toHaveLength(3);
    // The reminders still went, after the moves.
    expect(calls.filter((c) => c.startsWith('sms'))).toHaveLength(2);
  });

  it('a real run whose reminder SMS could not be queued fails the job for its retry', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { service, sms } = job(['ARCHIVED', 'ARCHIVED', 'ARCHIVED'], [reminder(1)]);
    sms.send.mockRejectedValueOnce(new Error('redis'));
    const processor = new PlatformTrialsProcessor({} as unknown as Queue, service);
    await expect(processor.process({ name: TRIAL_DAILY_JOB } as Job)).rejects.toThrow(
      'Trial job: 1 failures; retrying',
    );
  });
});
