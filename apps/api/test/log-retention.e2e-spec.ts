import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { SMS_TEXT_REMOVED, withTenant, type TenantTx } from '@jantrik/db';
import type { Job, Queue } from 'bullmq';
import {
  RETENTION_BATCH,
  RETENTION_JOB,
  RETENTION_QUEUE,
} from '../src/retention/log-retention.constants.js';
import { LogRetentionProcessor } from '../src/retention/log-retention.module.js';
import { LogRetentionService } from '../src/retention/log-retention.service.js';
import { createHarness, createTenant, randomPhone, type Harness } from './support/harness.js';
import { ownerClient } from './support/platform.js';

// Institute exit X3 (docs/exit.md → Retention; X-J, X-K): the daily job visits every institute
// (retention_institutes, outside any context), and for each, in its own signed transactions of at
// most RETENTION_BATCH rows: SMS rows of 13 months deleted, SMS texts of 90 days replaced by the
// marker (not those still waiting to be sent), audit entries past 2 or 7 years deleted. Read-only
// institutes too (their export window). It skips nothing silently: a failure, an unsent text kept
// and anything still past its limit after the run are logged. The exact limits are tested in
// packages/db/test/log-retention.test.ts; here the rows are well inside or well past them.

type Status = 'QUEUED' | 'SENT' | 'FAILED';

describe('log retention: the daily job', () => {
  let h: Harness;
  let retention: LogRetentionService;
  let processor: LogRetentionProcessor;

  beforeAll(async () => {
    h = await createHarness();
    retention = h.app.get(LogRetentionService);
    processor = h.app.get(LogRetentionProcessor);
  });
  afterAll(async () => {
    await h.close();
  });
  afterEach(() => vi.restoreAllMocks());

  /** `age` before now() on whichever calendar (UTC, Asia/Dhaka) gives the earlier time (MF1). */
  const created = (age: string) => {
    const on = (zone: string) =>
      `((date_trunc('milliseconds', now()) AT TIME ZONE '${zone}') - interval '${age}') AT TIME ZONE '${zone}'`;
    return `LEAST(${on('UTC')}, ${on('Asia/Dhaka')})`;
  };
  const sms = async (tx: TenantTx, tenantId: string, age: string, status: Status = 'SENT') => {
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO sms_logs (id, tenant_id, phone, purpose, status, segments, body, local_date,
                             created_at, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, 'FEE_RECEIPT', $4::sms_status, 1, 'Paid 500 taka',
               (${created(age)})::date, ${created(age)}, ${created(age)})`,
      id,
      tenantId,
      randomPhone(),
      status,
    );
    return id;
  };
  const audit = async (tx: TenantTx, tenantId: string, entity: string, age: string) => {
    const id = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO audit_logs (id, tenant_id, entity, entity_id, action, created_at)
       VALUES ($1::uuid, $2::uuid, $3, gen_random_uuid(), 'UPDATE', ${created(age)})`,
      id,
      tenantId,
      entity,
    );
    return id;
  };
  /** One of each: past its limit, and inside it. */
  const seed = (tenantId: string) =>
    withTenant(h.prisma, tenantId, async (tx) => ({
      oldText: await sms(tx, tenantId, '100 days'),
      unsentText: await sms(tx, tenantId, '100 days', 'QUEUED'),
      newText: await sms(tx, tenantId, '10 days', 'FAILED'),
      oldRow: await sms(tx, tenantId, '14 months'),
      keptRow: await sms(tx, tenantId, '12 months'),
      oldEntry: await audit(tx, tenantId, 'attendance_session', '3 years'),
      moneyEntry: await audit(tx, tenantId, 'fee_payment', '3 years'),
      oldMoneyEntry: await audit(tx, tenantId, 'exam_mark_sheet', '8 years'),
      newEntry: await audit(tx, tenantId, 'student', '1 year'),
    }));
  type Seeded = Awaited<ReturnType<typeof seed>>;
  const state = (tenantId: string, ids: Seeded) =>
    withTenant(h.prisma, tenantId, async (tx) => {
      const sms = await tx.smsLog.findMany({ select: { id: true, body: true } });
      const audit = await tx.auditLog.findMany({ select: { id: true } });
      const body = (id: string) => sms.find((s) => s.id === id)?.body ?? null;
      const has = (id: string) => audit.some((a) => a.id === id);
      return {
        oldText: body(ids.oldText),
        unsentText: body(ids.unsentText),
        newText: body(ids.newText),
        oldRow: body(ids.oldRow),
        keptRow: body(ids.keptRow),
        oldEntry: has(ids.oldEntry),
        moneyEntry: has(ids.moneyEntry),
        oldMoneyEntry: has(ids.oldMoneyEntry),
        newEntry: has(ids.newEntry),
      };
    });
  const AFTER = {
    oldText: SMS_TEXT_REMOVED,
    unsentText: 'Paid 500 taka',
    newText: 'Paid 500 taka',
    oldRow: null,
    // The row stays 13 months; its text goes at 90 days like any other.
    keptRow: SMS_TEXT_REMOVED,
    oldEntry: false,
    moneyEntry: true,
    oldMoneyEntry: false,
    newEntry: true,
  };

  it('removes what is past its limit, keeps the rest, and changes nothing the second time', async () => {
    const t = await createTenant(h);
    const ids = await seed(t.id);
    expect(await retention.runInstitute(t.id)).toEqual({
      smsDeleted: 1,
      textsRemoved: 2,
      auditDeleted: 2,
      textsKeptUnsent: 1,
      leftBehind: 0,
    });
    expect(await state(t.id, ids)).toEqual(AFTER);
    expect(await retention.runInstitute(t.id)).toEqual({
      smsDeleted: 0,
      textsRemoved: 0,
      auditDeleted: 0,
      textsKeptUnsent: 1,
      leftBehind: 0,
    });
    expect(await state(t.id, ids)).toEqual(AFTER);
  });

  it('runs for a read-only institute too (its export window)', async () => {
    const t = await createTenant(h, { status: 'ARCHIVED' });
    const ids = await seed(t.id);
    await retention.runInstitute(t.id);
    expect(await state(t.id, ids)).toEqual(AFTER);
  });

  it('works through more than one batch in one run, each batch its own transaction', async () => {
    const t = await createTenant(h);
    await withTenant(h.prisma, t.id, async (tx) => {
      for (let i = 0; i < 5; i++) {
        await sms(tx, t.id, `${14 + i} months`);
        await sms(tx, t.id, `${100 + i} days`);
        await audit(tx, t.id, 'student', `${3 + i} years`);
      }
    });
    const batch = vi.spyOn(retention, 'batch');
    expect(await retention.runInstitute(t.id, 2)).toEqual({
      smsDeleted: 5,
      textsRemoved: 5,
      auditDeleted: 5,
      textsKeptUnsent: 0,
      leftBehind: 0,
    });
    // 2 + 2 + 1 for each of the three.
    expect(batch).toHaveBeenCalledTimes(9);
  });

  it('lists every institute but the deleted ones (the purge owns them, review round 1 nit 8)', async () => {
    const a = await createTenant(h);
    const b = await createTenant(h, { status: 'ARCHIVED' });
    const gone = await createTenant(h, { status: 'ARCHIVED' });
    const owner = ownerClient();
    try {
      await withTenant(owner, gone.id, (tx) =>
        tx.tenant.update({ where: { id: gone.id }, data: { status: 'DELETED' } }),
      );
    } finally {
      await owner.$disconnect();
    }
    const listed = await retention.institutes();
    expect(listed).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(listed).not.toContain(gone.id);
  });

  it('a row that crossed its limit while the job ran is not an error: the check allows an hour', async () => {
    const t = await createTenant(h);
    await withTenant(h.prisma, t.id, async (tx) => {
      // Just past each limit (as if the step ran a moment before it was due), then 2 hours past.
      await sms(tx, t.id, '90 days 30 minutes');
      await sms(tx, t.id, '90 days 2 hours');
      await sms(tx, t.id, '13 months 30 minutes', 'QUEUED');
      await sms(tx, t.id, '13 months 2 hours', 'QUEUED');
      await audit(tx, t.id, 'student', '2 years 30 minutes');
      await audit(tx, t.id, 'student', '2 years 2 hours');
      await audit(tx, t.id, 'fee_payment', '7 years 30 minutes');
      await audit(tx, t.id, 'fee_payment', '7 years 2 hours');
    });
    // The steps found nothing due when they ran.
    vi.spyOn(retention, 'batch').mockResolvedValue(0);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(await retention.runInstitute(t.id)).toEqual({
      smsDeleted: 0,
      textsRemoved: 0,
      auditDeleted: 0,
      textsKeptUnsent: 2,
      // Only those 2 hours past: a text, a row, a two-year entry, a money entry.
      leftBehind: 4,
    });
  });

  describe('the sweep skips nothing silently', () => {
    it('visits every institute; a failing one is logged and stops none of the rest', async () => {
      const a = await createTenant(h);
      const failing = await createTenant(h);
      const closed = await createTenant(h, { status: 'ARCHIVED' });
      const ia = await seed(a.id);
      const ic = await seed(closed.id);
      vi.spyOn(retention, 'institutes').mockResolvedValue([a.id, failing.id, closed.id]);
      const batch = retention.batch.bind(retention);
      vi.spyOn(retention, 'batch').mockImplementation(async (tenantId, step, max) => {
        if (tenantId === failing.id) throw new TypeError('boom');
        return batch(tenantId, step, max);
      });
      const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const warnings = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await processor.process({ name: RETENTION_JOB } as Job);

      expect(await state(a.id, ia)).toEqual(AFTER);
      expect(await state(closed.id, ic)).toEqual(AFTER);
      // Never the message (database errors can hold row values): the institute and the name.
      expect(errors.mock.calls.map((c) => c[0])).toEqual([
        `Log retention failed for ${failing.id}: TypeError`,
      ]);
      expect(warnings.mock.calls.map((c) => c[0])).toEqual([
        `Log retention for ${a.id}: 1 SMS older than 90 days not sent yet, their text kept`,
        `Log retention for ${closed.id}: 1 SMS older than 90 days not sent yet, their text kept`,
      ]);
      const lines = info.mock.calls.map((c) => c[0]);
      expect(lines).toContain(
        `Log retention for ${a.id}: 2 SMS texts removed, 1 SMS deleted, 2 audit entries deleted`,
      );
      expect(lines).toContain(
        'Log retention: 3 institutes, 4 SMS texts removed, 2 SMS deleted, 4 audit entries deleted, 1 failures',
      );
    });

    it('anything still past its limit after the run is an error, never passed over', async () => {
      const t = await createTenant(h);
      await seed(t.id);
      vi.spyOn(retention, 'institutes').mockResolvedValue([t.id]);
      // As if the text step did nothing (a bug, a policy refusing it).
      const batch = retention.batch.bind(retention);
      vi.spyOn(retention, 'batch').mockImplementation(async (tenantId, step, max) =>
        step === 'retention_sms_redact' ? 0 : batch(tenantId, step, max),
      );
      const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await retention.sweep();

      expect(errors.mock.calls.map((c) => c[0])).toEqual([
        `Log retention for ${t.id} left 2 rows past their limit`,
      ]);
      expect(info.mock.calls.map((c) => c[0])).toContain(
        'Log retention: 1 institutes, 0 SMS texts removed, 1 SMS deleted, 2 audit entries deleted, 1 failures',
      );
    });
  });

  it('is scheduled daily at 01:00 in Dhaka, in batches of RETENTION_BATCH', async () => {
    expect(RETENTION_BATCH).toBe(5000);
    const queue = h.app.get<Queue>(getQueueToken(RETENTION_QUEUE));
    await processor.onModuleInit();
    try {
      const scheduler = await queue.getJobScheduler(RETENTION_JOB);
      expect(scheduler).toMatchObject({ pattern: '0 1 * * *', tz: 'Asia/Dhaka' });
    } finally {
      await queue.removeJobScheduler(RETENTION_JOB);
    }
  });
});
