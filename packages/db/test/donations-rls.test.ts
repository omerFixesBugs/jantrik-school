import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import {
  balanceOf,
  createFund,
  nextReceiptNo,
  disburse,
  donate,
  donationsInstitute,
  today,
  transfer,
  voidEntry,
  type DonationsInstitute,
} from './donations-support.js';
import { APP_URL } from './env.js';
import { appClient, ownerClient, withTenantAt } from './helpers.js';

const TABLES = [
  'donation_funds',
  'donors',
  'donation_receipt_counters',
  'donations',
  'fund_disbursements',
  'fund_transfers',
] as const;

const DENIED = /permission denied/i;
const RESTRICTED = /DONATION_FUND_RESTRICTED/;
const LOW = /DONATION_FUND_BALANCE_LOW/;

/**
 * Donations (madrasa pack 2a, docs/donations.md): RLS, grants and the database's own money rules,
 * as jantrik_app (and the owner role where a rule must hold for it too).
 */
describe('donations: RLS, grants and fund separation', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let a: DonationsInstitute;
  let b: DonationsInstitute;

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    a = await donationsInstitute(app);
    b = await donationsInstitute(app);
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  /** An institute with zakat (Z, restricted), lillah (L, restricted) and general (G) funds. */
  async function funds(s: DonationsInstitute) {
    return withTenant(app, s.tenantId, async (tx) => ({
      zakat: await createFund(tx, s, { kind: 'ZAKAT', prefix: 'Z', restricted: true }),
      lillah: await createFund(tx, s, { kind: 'LILLAH', prefix: 'L', restricted: true }),
      general: await createFund(tx, s, { kind: 'GENERAL', prefix: 'G', restricted: false }),
    }));
  }

  it('every table has forced RLS: another institute sees and writes nothing of it', async () => {
    const f = await funds(a);
    await withTenant(app, a.tenantId, async (tx) => {
      const [donor] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO donors (id, tenant_id, name, phone, created_by_id, updated_at)
        VALUES (gen_random_uuid(), ${a.tenantId}::uuid, 'হাজী সাহেব', '+8801711000999',
                ${a.userId}::uuid, now()) RETURNING id::text`;
      await donate(tx, a, f.zakat, 50_000, { donorId: donor!.id });
      await disburse(tx, a, f.zakat, 10_000, 'student');
      await donate(tx, a, f.general, 30_000);
      await transfer(tx, a, f.general, f.zakat, 5_000);
    });
    for (const table of TABLES) {
      const [mine] = await withTenant(app, a.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      const [theirs] = await withTenant(app, b.tenantId, (tx) =>
        tx.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM ${table}`),
      );
      expect(Number(mine!.n), table).toBeGreaterThan(0);
      expect(Number(theirs!.n), table).toBe(0);
    }
    // No context: nothing at all.
    const [none] = await app.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM donations`;
    expect(Number(none!.n)).toBe(0);
    // B cannot write into A's fund (the composite key) or as A (the policy's WITH CHECK).
    await expect(
      withTenant(app, b.tenantId, (tx) => donate(tx, b, f.general, 100)),
    ).rejects.toThrow();
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        createFund(
          tx,
          { ...b, tenantId: a.tenantId },
          { kind: 'OTHER', prefix: 'X', restricted: false },
        ),
      ),
    ).rejects.toThrow();
    // B's balance of A's fund: nothing visible, so zero.
    expect(await withTenant(app, b.tenantId, (tx) => balanceOf(tx, f.zakat))).toBe(0);
    expect(await withTenant(app, a.tenantId, (tx) => balanceOf(tx, f.zakat))).toBe(45_000);
  });

  it('a disbursement names a student of its own institute only', async () => {
    const f = await funds(b);
    await withTenant(app, b.tenantId, (tx) => donate(tx, b, f.zakat, 10_000));
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        disburse(tx, { ...b, studentId: a.studentId }, f.zakat, 1_000, 'student'),
      ),
    ).rejects.toThrow();
  });

  it('no DELETE on any of the six tables', async () => {
    for (const table of TABLES) {
      await expect(
        withTenant(app, a.tenantId, (tx) => tx.$executeRawUnsafe(`DELETE FROM ${table}`)),
        table,
      ).rejects.toThrow(DENIED);
    }
  });

  it('money columns, a fund kind and its prefix cannot be updated', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const id = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 1_000));
    const attempts = [
      `UPDATE donations SET amount_paisa = 1 WHERE id = '${id}'`,
      `UPDATE donations SET fund_id = '${f.zakat}' WHERE id = '${id}'`,
      `UPDATE donations SET receipt_no = 99 WHERE id = '${id}'`,
      `UPDATE donation_funds SET kind = 'GENERAL' WHERE id = '${f.zakat}'`,
      `UPDATE donation_funds SET receipt_prefix = 'Q' WHERE id = '${f.zakat}'`,
      `UPDATE fund_disbursements SET amount_paisa = 1`,
      `UPDATE fund_transfers SET from_fund_id = to_fund_id`,
      `UPDATE donors SET tenant_id = tenant_id`,
    ];
    for (const sql of attempts) {
      await expect(
        withTenant(app, s.tenantId, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(DENIED);
    }
  });

  it('zakat and lillah are always restricted; a restriction is never lifted, by anyone', async () => {
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        createFund(tx, a, { kind: 'ZAKAT', prefix: 'ZA', restricted: false }),
      ),
    ).rejects.toThrow(/donation_funds_restricted_kinds/);
    await expect(
      withTenant(app, a.tenantId, (tx) =>
        createFund(tx, a, { kind: 'LILLAH', prefix: 'LA', restricted: false }),
      ),
    ).rejects.toThrow(/donation_funds_restricted_kinds/);
    const { construction } = await withTenant(app, a.tenantId, async (tx) => ({
      construction: await createFund(tx, a, {
        kind: 'CONSTRUCTION',
        prefix: 'C',
        restricted: false,
      }),
    }));
    // Turning a restriction on is allowed …
    await withTenant(
      app,
      a.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE donation_funds SET restricted = true WHERE id = ${construction}::uuid`,
    );
    // … turning it off never, not even as the owner role (FORCE RLS: in the institute's context).
    for (const client of [app, owner]) {
      await expect(
        withTenant(
          client,
          a.tenantId,
          (tx) =>
            tx.$executeRaw`UPDATE donation_funds SET restricted = false WHERE id = ${construction}::uuid`,
        ),
      ).rejects.toThrow(/DONATION_FUND_RESTRICTION_PERMANENT/);
    }
    await expect(
      withTenant(
        owner,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donation_funds SET kind = 'GENERAL' WHERE id = ${construction}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_FUND_FIXED/);
    await expect(
      withTenant(
        owner,
        a.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donation_funds SET receipt_prefix = 'Q' WHERE id = ${construction}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_FUND_FIXED/);
  });

  it('transfers: never out of zakat, lillah or a fund made restricted later; into them allowed', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const other = await withTenant(app, s.tenantId, (tx) =>
      createFund(tx, s, { kind: 'SADAQAH', prefix: 'S', restricted: false }),
    );
    await withTenant(app, s.tenantId, async (tx) => {
      await donate(tx, s, f.zakat, 100_000);
      await donate(tx, s, f.lillah, 100_000);
      await donate(tx, s, f.general, 100_000);
      await donate(tx, s, other, 100_000);
    });
    for (const [from, to] of [
      [f.zakat, f.general],
      [f.lillah, f.general],
      [f.zakat, f.lillah],
    ] as const) {
      await expect(
        withTenant(app, s.tenantId, (tx) => transfer(tx, s, from, to, 1_000)),
      ).rejects.toThrow(RESTRICTED);
    }
    await withTenant(app, s.tenantId, (tx) => transfer(tx, s, f.general, f.zakat, 20_000));
    await withTenant(app, s.tenantId, (tx) => transfer(tx, s, other, f.general, 1_000));
    await withTenant(
      app,
      s.tenantId,
      (tx) => tx.$executeRaw`UPDATE donation_funds SET restricted = true WHERE id = ${other}::uuid`,
    );
    await expect(
      withTenant(app, s.tenantId, (tx) => transfer(tx, s, other, f.general, 1_000)),
    ).rejects.toThrow(RESTRICTED);
    await expect(
      withTenant(app, s.tenantId, (tx) => transfer(tx, s, f.general, f.general, 1_000)),
    ).rejects.toThrow(/fund_transfers_two_funds/);
    await withTenant(app, s.tenantId, async (tx) => {
      expect(await balanceOf(tx, f.zakat)).toBe(120_000);
      expect(await balanceOf(tx, f.lillah)).toBe(100_000);
      expect(await balanceOf(tx, f.general)).toBe(81_000);
      expect(await balanceOf(tx, other)).toBe(99_000);
    });
  });

  it('a restricted fund pays out only to a named beneficiary', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, async (tx) => {
      await donate(tx, s, f.zakat, 10_000);
      await donate(tx, s, f.general, 10_000);
    });
    await expect(
      withTenant(app, s.tenantId, (tx) => disburse(tx, s, f.zakat, 1_000, null)),
    ).rejects.toThrow(/DONATION_BENEFICIARY_REQUIRED/);
    await withTenant(app, s.tenantId, async (tx) => {
      await disburse(tx, s, f.zakat, 1_000, 'student');
      await disburse(tx, s, f.zakat, 1_000, 'name');
      await disburse(tx, s, f.general, 1_000, null);
    });
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO fund_disbursements (id, tenant_id, fund_id, amount_paisa, paid_on, purpose,
            student_id, beneficiary_name, recorded_by_id, client_request_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.general}::uuid, 100, ${today()}::date,
            'x', ${s.studentId}::uuid, 'and a name', ${s.userId}::uuid, gen_random_uuid(), now())`,
      ),
    ).rejects.toThrow(/fund_disbursements_one_beneficiary/);
  });

  it('entries are created live and voided once; a void never changes the money', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const id = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 5_000));
    await withTenant(app, s.tenantId, (tx) => voidEntry(tx, s, 'donations', id));
    await expect(
      withTenant(app, s.tenantId, (tx) => voidEntry(tx, s, 'donations', id)),
    ).rejects.toThrow(/DONATION_ENTRY_VOID_ONLY/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donations SET void_reason = 'another reason' WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_ENTRY_VOID_ONLY/);
    // The owner role has every column, and still cannot change a donation's money.
    const live = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 5_000));
    await expect(
      withTenant(
        owner,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`UPDATE donations SET status = 'VOID', voided_at = now(),
          voided_by_id = ${s.userId}::uuid, void_reason = 'mistake', amount_paisa = 1
          WHERE id = ${live}::uuid`,
      ),
    ).rejects.toThrow(/DONATION_ENTRY_VOID_ONLY/);
    // A row cannot be created void (or half void).
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO fund_transfers (id, tenant_id, from_fund_id, to_fund_id, amount_paisa,
            transferred_on, reason, recorded_by_id, client_request_id, status, voided_at,
            voided_by_id, void_reason, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.general}::uuid, ${f.zakat}::uuid,
            100, ${today()}::date, 'x y z', ${s.userId}::uuid, gen_random_uuid(), 'VOID', now(),
            ${s.userId}::uuid, 'made void', now())`,
      ),
    ).rejects.toThrow(/DONATION_ENTRY_CREATED_LIVE/);
    expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.general))).toBe(5_000);
  });

  it('no fund goes below zero: a disbursement, a transfer out, or a void that would', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const gift = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 10_000));
    await expect(
      withTenant(app, s.tenantId, (tx) => disburse(tx, s, f.zakat, 10_001, 'name')),
    ).rejects.toThrow(LOW);
    await withTenant(app, s.tenantId, (tx) => disburse(tx, s, f.zakat, 6_000, 'name'));
    // The donation is spent in part: voiding it would leave −6 000.
    await expect(
      withTenant(app, s.tenantId, (tx) => voidEntry(tx, s, 'donations', gift)),
    ).rejects.toThrow(LOW);
    // General → zakat, then spend it: voiding that transfer would take zakat below zero.
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 5_000));
    await expect(
      withTenant(app, s.tenantId, (tx) => transfer(tx, s, f.general, f.zakat, 5_001)),
    ).rejects.toThrow(LOW);
    const moved = await withTenant(app, s.tenantId, (tx) =>
      transfer(tx, s, f.general, f.zakat, 5_000),
    );
    await withTenant(app, s.tenantId, (tx) => disburse(tx, s, f.zakat, 8_000, 'student'));
    await expect(
      withTenant(app, s.tenantId, (tx) => voidEntry(tx, s, 'fund_transfers', moved)),
    ).rejects.toThrow(LOW);
    await withTenant(app, s.tenantId, async (tx) => {
      expect(await balanceOf(tx, f.zakat)).toBe(1_000);
      expect(await balanceOf(tx, f.general)).toBe(0);
    });
  });

  it('two disbursements at once from one fund: exactly one commits', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 100));
    const other = appClient();
    try {
      const results = await Promise.allSettled([
        withTenant(app, s.tenantId, async (tx) => {
          await disburse(tx, s, f.general, 60, null);
          // Hold the fund's lock a moment, so the other transaction waits for this commit.
          await tx.$executeRaw`SELECT pg_sleep(0.4)`;
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 100));
          return withTenant(other, s.tenantId, (tx) => disburse(tx, s, f.general, 60, null));
        })(),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(LOW);
    } finally {
      await other.$disconnect();
    }
    expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.general))).toBe(40);
  });

  it('receipt numbers run per fund and year, and a rolled-back donation gives its number back', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, async (tx) => {
      await donate(tx, s, f.zakat, 100);
      await donate(tx, s, f.zakat, 100);
      await donate(tx, s, f.general, 100);
    });
    class Rollback extends Error {}
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        await donate(tx, s, f.zakat, 100);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 100));
    const rows = await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$queryRaw<{ prefix: string; no: number }[]>`
        SELECT f.receipt_prefix AS prefix, d.receipt_no AS no
        FROM donations d JOIN donation_funds f ON f.id = d.fund_id
        ORDER BY f.receipt_prefix, d.receipt_no`,
    );
    expect(rows.map((r) => `${r.prefix}${r.no}`)).toEqual(['G1', 'Z1', 'Z2', 'Z3']);
    // A receipt number is used once per fund and year.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO donations (id, tenant_id, fund_id, amount_paisa, method, received_on,
            receipt_year, receipt_no, collected_by_id, client_request_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.zakat}::uuid, 100, 'CASH',
            ${today()}::date, ${Number(today().slice(0, 4))}, 1, ${s.userId}::uuid,
            gen_random_uuid(), now())`,
      ),
    ).rejects.toThrow(
      /DONATION_RECEIPT_NOT_FROM_COUNTER|donations_tenant_id_fund_id_receipt_year_receipt_no_key|Unique/i,
    );
  });

  it('a bKash TrxID counts once among live donations; cash has no reference', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const first = await withTenant(app, s.tenantId, (tx) =>
      donate(tx, s, f.general, 100, { method: 'BKASH', reference: 'BK12345678' }),
    );
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        donate(tx, s, f.zakat, 100, { method: 'BKASH', reference: 'BK12345678' }),
      ),
    ).rejects.toThrow(/donations_live_trx|Unique/i);
    await withTenant(app, s.tenantId, (tx) => voidEntry(tx, s, 'donations', first));
    await withTenant(app, s.tenantId, (tx) =>
      donate(tx, s, f.zakat, 100, { method: 'BKASH', reference: 'BK12345678' }),
    );
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        donate(tx, s, f.zakat, 100, { method: 'CASH', reference: 'ABC123' }),
      ),
    ).rejects.toThrow(/donations_reference/);
    await expect(
      withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 100, { method: 'NAGAD' })),
    ).rejects.toThrow(/donations_reference/);
    // A cheque number may repeat (two banks).
    await withTenant(app, s.tenantId, async (tx) => {
      await donate(tx, s, f.general, 100, { method: 'BANK', reference: 'CHQ-001' });
      await donate(tx, s, f.general, 100, { method: 'BANK', reference: 'CHQ-001' });
    });
  });

  it('names and notes refuse hidden characters; amounts are whole positive paisa', async () => {
    const s = await donationsInstitute(app);
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        createFund(tx, s, { kind: 'OTHER', prefix: 'O', restricted: false, name: 'a\u202Eb' }),
      ),
    ).rejects.toThrow(/donation_funds_names/);
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        createFund(tx, s, { kind: 'OTHER', prefix: 'o1', restricted: false }),
      ),
    ).rejects.toThrow(/donation_funds_receipt_prefix/);
    const f = await funds(s);
    await expect(withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 0))).rejects.toThrow(
      /donations_amount/,
    );
    await expect(
      withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 1_000_000_001)),
    ).rejects.toThrow(/donations_amount/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO donors (id, tenant_id, name, phone, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, 'x', '01711000999', ${s.userId}::uuid, now())`,
      ),
    ).rejects.toThrow(/donors_phone/);
  });

  // Review round 1 of #54 (nit 6): an invisible name is no name, in the database too.
  it('a beneficiary, donor or fund name with format characters or no letter is refused', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 10_000));
    const pay = (name: string) =>
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO fund_disbursements (id, tenant_id, fund_id, amount_paisa, paid_on, purpose,
            beneficiary_name, recorded_by_id, client_request_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.zakat}::uuid, 100, ${today()}::date,
            'বই', ${name}, ${s.userId}::uuid, gen_random_uuid(), now())`,
      );
    for (const name of ['\u200B', 'a\u2060b', '\u00AD', '--']) {
      await expect(pay(name), JSON.stringify(name)).rejects.toThrow(
        /fund_disbursements_beneficiary_name/,
      );
    }
    await pay('রহিমা খাতুন');
    await expect(
      withTenant(app, s.tenantId, (tx) =>
        createFund(tx, s, { kind: 'OTHER', prefix: 'O', restricted: false, name: 'তহ\u200Bবিল' }),
      ),
    ).rejects.toThrow(/donation_funds_names/);
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO donors (id, tenant_id, name, created_by_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, '...', ${s.userId}::uuid, now())`,
      ),
    ).rejects.toThrow(/donors_name/);
    // Bangla's joiners stay allowed.
    await withTenant(app, s.tenantId, (tx) =>
      createFund(tx, s, {
        kind: 'OTHER',
        prefix: 'R',
        restricted: false,
        name: 'র\u200D্যাব তহবিল',
      }),
    );
  });

  // Review round 2 of #54 (nit 3): the database refuses the same invisible names as the API.
  it('Hangul fillers, the blank Braille pattern and tag characters are no name, in the database too', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 10_000));
    const cp = (...points: number[]) => String.fromCodePoint(...points);
    const pay = (name: string) =>
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO fund_disbursements (id, tenant_id, fund_id, amount_paisa, paid_on, purpose,
            beneficiary_name, recorded_by_id, client_request_id, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.zakat}::uuid, 100, ${today()}::date,
            'বই', ${name}, ${s.userId}::uuid, gen_random_uuid(), now())`,
      );
    for (const name of [
      cp(0x3164),
      cp(0x115f, 0x1160),
      cp(0xffa0),
      cp(0x2800),
      `a${cp(0xe0041)}b`,
      `a${cp(0xe0001)}`,
      '½',
    ]) {
      await expect(pay(name), JSON.stringify(name)).rejects.toThrow(
        /fund_disbursements_beneficiary_name/,
      );
    }
    await pay('한국어 이름');
  });

  // Review round 2 of #54 (nit 4): the counter check holds inside a released savepoint (the
  // counter remembers the top-level transaction that moved it), and raw SQL cannot make a counter
  // skip numbers.
  it('a number taken inside a released savepoint is accepted; a counter only moves one step', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const year = Number(today().slice(0, 4));
    await withTenant(app, s.tenantId, async (tx) => {
      await tx.$executeRawUnsafe('SAVEPOINT take_number');
      const no = await nextReceiptNo(tx, f.zakat, year);
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT take_number');
      await tx.$executeRaw`
        INSERT INTO donations (id, tenant_id, fund_id, amount_paisa, method, received_on,
          receipt_year, receipt_no, collected_by_id, client_request_id, updated_at)
        VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.zakat}::uuid, 100, 'CASH',
          ${today()}::date, ${year}, ${no}, ${s.userId}::uuid, gen_random_uuid(), now())`;
    });
    const STEP = /DONATION_COUNTER_STEP/;
    // A jump forward (numbers that would never be issued) or back (numbers issued twice).
    for (const change of ['next_value + 5', 'next_value - 1', 'next_value']) {
      await expect(
        withTenant(app, s.tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE donation_receipt_counters SET next_value = ${change} WHERE fund_id = $1::uuid`,
            f.zakat,
          ),
        ),
        change,
      ).rejects.toThrow(STEP);
    }
    // A new counter starts at receipt 1.
    await expect(
      withTenant(
        app,
        s.tenantId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
          VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.general}::uuid, ${year}, 10, now())`,
      ),
    ).rejects.toThrow(STEP);
    // The usual upsert still works, one number after another.
    const numbers = await withTenant(app, s.tenantId, async (tx) => [
      await nextReceiptNo(tx, f.general, year),
      await nextReceiptNo(tx, f.general, year),
    ]);
    expect(numbers).toEqual([1, 2]);
  });

  // Review round 1 of #54 (nit 5): rules the database keeps for any caller, not only the API.
  it('a closed fund takes no donation, payment out or transfer, also through raw SQL', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    await withTenant(app, s.tenantId, async (tx) => {
      await donate(tx, s, f.general, 10_000);
      await donate(tx, s, f.zakat, 10_000);
    });
    await withTenant(
      app,
      s.tenantId,
      (tx) =>
        tx.$executeRaw`UPDATE donation_funds SET is_active = false WHERE id = ${f.general}::uuid`,
    );
    const CLOSED = /DONATION_FUND_INACTIVE/;
    await expect(
      withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 100)),
    ).rejects.toThrow(CLOSED);
    await expect(
      withTenant(app, s.tenantId, (tx) => disburse(tx, s, f.general, 100, null)),
    ).rejects.toThrow(CLOSED);
    await expect(
      withTenant(app, s.tenantId, (tx) => transfer(tx, s, f.general, f.lillah, 100)),
    ).rejects.toThrow(CLOSED);
    // Into a closed fund too (from an open one).
    const other = await withTenant(app, s.tenantId, (tx) =>
      createFund(tx, s, { kind: 'OTHER', prefix: 'O', restricted: false }),
    );
    await withTenant(app, s.tenantId, (tx) => donate(tx, s, other, 1_000));
    await expect(
      withTenant(app, s.tenantId, (tx) => transfer(tx, s, other, f.general, 100)),
    ).rejects.toThrow(CLOSED);
    // Its balance stays, and a void of an old entry still works (it adds nothing new).
    expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.general))).toBe(10_000);
  });

  it('a receipt number comes only from its counter, upserted in the same transaction', async () => {
    const s = await donationsInstitute(app);
    const f = await funds(s);
    const year = Number(today().slice(0, 4));
    const insert = (tx: TenantTx, no: number, receiptYear = year, day = today()) =>
      tx.$executeRaw`
        INSERT INTO donations (id, tenant_id, fund_id, amount_paisa, method, received_on,
          receipt_year, receipt_no, collected_by_id, client_request_id, updated_at)
        VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${f.zakat}::uuid, 100, 'CASH',
          ${day}::date, ${receiptYear}, ${no}, ${s.userId}::uuid, gen_random_uuid(), now())`;
    const FROM_COUNTER = /DONATION_RECEIPT_NOT_FROM_COUNTER/;
    // No counter at all: a made-up number (and a made-up date) is refused.
    await expect(
      withTenant(app, s.tenantId, (tx) => insert(tx, 999, 2025, '2025-03-01')),
    ).rejects.toThrow(FROM_COUNTER);
    // A number the counter gave out in another (committed) transaction is refused.
    const given = await withTenant(app, s.tenantId, (tx) => nextReceiptNo(tx, f.zakat, year));
    await expect(withTenant(app, s.tenantId, (tx) => insert(tx, given))).rejects.toThrow(
      FROM_COUNTER,
    );
    // A number other than the one just taken is refused.
    await expect(
      withTenant(app, s.tenantId, async (tx) => {
        const no = await nextReceiptNo(tx, f.zakat, year);
        await insert(tx, no + 5);
      }),
    ).rejects.toThrow(FROM_COUNTER);
    // The number just taken, in the same transaction, is accepted.
    await withTenant(app, s.tenantId, async (tx) =>
      insert(tx, await nextReceiptNo(tx, f.zakat, year)),
    );
  });

  // Review round 1 of #54 (should-fix 1): a transaction at REPEATABLE READ must not let a fund go
  // below zero. A transaction that waited for the fund's lock would otherwise read the balance of
  // its own, older snapshot. The app's transactions are READ COMMITTED since MD-31 (a session or
  // database default no longer changes them); the fund lock stays a write as defence in depth, for
  // a transaction opened at REPEATABLE READ some other way (withTenantAt). Each side has its own
  // connection.
  describe('under REPEATABLE READ (a transaction opened at that level)', () => {
    const SERIALIZE = /could not serialize|40001/i;
    const rrClient = async () => createPrismaClient(APP_URL, { max: 1 });
    /**
     * The first transaction writes and holds the fund a moment; the second takes its snapshot
     * before the first commits, then writes the same fund.
     */
    async function race(
      s: DonationsInstitute,
      first: (tx: TenantTx) => Promise<unknown>,
      second: (tx: TenantTx) => Promise<unknown>,
    ) {
      const a = await rrClient();
      const b = await rrClient();
      const level = async (tx: TenantTx) => {
        const [row] = await tx.$queryRaw<{ level: string }[]>`
          SELECT current_setting('transaction_isolation') AS level`;
        expect(row!.level).toBe('repeatable read');
      };
      try {
        return await Promise.allSettled([
          withTenantAt(a, s.tenantId, 'REPEATABLE READ', async (tx) => {
            await level(tx);
            await first(tx);
            await tx.$executeRaw`SELECT pg_sleep(0.5)`;
          }),
          (async () => {
            await new Promise((r) => setTimeout(r, 100));
            return withTenantAt(b, s.tenantId, 'REPEATABLE READ', async (tx) => {
              await level(tx);
              await second(tx);
            });
          })(),
        ]);
      } finally {
        await Promise.all([a.$disconnect(), b.$disconnect()]);
      }
    }

    it('two disbursements of 60 from 100: one commits, the other fails to serialize', async () => {
      const s = await donationsInstitute(app);
      const f = await funds(s);
      await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.general, 100));
      const results = await race(
        s,
        (tx) => disburse(tx, s, f.general, 60, null),
        (tx) => disburse(tx, s, f.general, 60, null),
      );
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(SERIALIZE);
      expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.general))).toBe(40);
    });

    it('the void of a zakat donation racing a zakat disbursement: never below zero', async () => {
      const s = await donationsInstitute(app);
      const f = await funds(s);
      const gift = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 100));
      const results = await race(
        s,
        (tx) => voidEntry(tx, s, 'donations', gift),
        (tx) => disburse(tx, s, f.zakat, 100, 'student'),
      );
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failed.reason)).toMatch(SERIALIZE);
      expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.zakat))).toBe(0);
    });

    it('the other way round: the disbursement first, the void second', async () => {
      const s = await donationsInstitute(app);
      const f = await funds(s);
      const gift = await withTenant(app, s.tenantId, (tx) => donate(tx, s, f.zakat, 100));
      const results = await race(
        s,
        (tx) => disburse(tx, s, f.zakat, 100, 'name'),
        (tx) => voidEntry(tx, s, 'donations', gift),
      );
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await withTenant(app, s.tenantId, (tx) => balanceOf(tx, f.zakat))).toBe(0);
    });
  });
});
