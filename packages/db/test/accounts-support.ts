import { randomUUID } from 'node:crypto';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { createTenant, randomPhone } from './helpers.js';

/**
 * Accounts test support (build program item 3): raw SQL as the API writes it, so the tests
 * exercise the database's own rules (grants, CHECKs, triggers, the commit-time check) without the
 * service in front of them. Dates are fixed: the database never knows "today".
 */
export const START = '2026-01-01';

export interface AccountsInstitute {
  tenantId: string;
  userId: string;
  /** The default chart's accounts by system key (CASH, BANK, FOOD, OPENING_BALANCE, …). */
  acc: Record<string, string>;
  general: string;
}

/** An institute (the chart copied at provisioning) whose books start on START. */
export async function accountsInstitute(
  app: PrismaClient,
  opts: { started?: boolean } = {},
): Promise<AccountsInstitute> {
  const tenantId = (await createTenant(app, { modules: ['ACCOUNTS'] })).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Accounts Admin');
    await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
    if (opts.started !== false) {
      await tx.$executeRaw`
        INSERT INTO accounts_settings (id, tenant_id, books_start_date, updated_by_id, updated_at)
        VALUES (gen_random_uuid(), ${tenantId}::uuid, ${START}::date, ${userId}::uuid, now())`;
    }
    const accounts = await tx.account.findMany({ select: { id: true, systemKey: true } });
    const general = await tx.accountFund.findFirstOrThrow({ where: { isGeneral: true } });
    return {
      tenantId,
      userId,
      acc: Object.fromEntries(accounts.map((a) => [a.systemKey ?? a.id, a.id])),
      general: general.id,
    };
  });
}

export async function addFund(
  tx: TenantTx,
  s: AccountsInstitute,
  name: string,
  restricted = false,
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO account_funds (id, tenant_id, name_bn, restricted, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${name}, ${restricted}, now())
    RETURNING id::text`;
  return row!.id;
}

/** The API's counter upsert: rolls back with the voucher (no gaps). */
export async function nextNumber(tx: TenantTx, type: string, year: number): Promise<number> {
  const [row] = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO voucher_counters (id, tenant_id, type, year, next_value, updated_at)
    VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${type}::voucher_type, ${year}, 2, now())
    ON CONFLICT (tenant_id, type, year)
      DO UPDATE SET next_value = voucher_counters.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS seq`;
  return Number(row!.seq);
}

export interface Line {
  account: string;
  fund: string;
  side: 'DEBIT' | 'CREDIT';
  amount: number;
}

export const dr = (account: string, fund: string, amount: number): Line => ({
  account,
  fund,
  side: 'DEBIT',
  amount,
});
export const cr = (account: string, fund: string, amount: number): Line => ({
  account,
  fund,
  side: 'CREDIT',
  amount,
});

/** A voucher with its lines, as the API writes it (counter, voucher, lines in one transaction). */
export async function voucher(
  tx: TenantTx,
  s: AccountsInstitute,
  type: 'RECEIPT' | 'PAYMENT' | 'CONTRA' | 'JOURNAL',
  lines: Line[],
  opts: {
    date?: string;
    purpose?: 'ORDINARY' | 'OPENING' | 'FUND_TRANSFER';
    number?: number;
    sourceKey?: string;
    /** 3b: the posted voucher this one reverses. */
    reversesId?: string;
  } = {},
): Promise<string> {
  const date = opts.date ?? '2026-03-01';
  const year = Number(date.slice(0, 4));
  const no = opts.number ?? (await nextNumber(tx, type, year));
  const posted = opts.sourceKey !== undefined;
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO vouchers (id, tenant_id, type, purpose, year, number, voucher_date, narration,
                          client_request_id, created_by_id, source_key, reverses_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${type}::voucher_type,
            ${opts.purpose ?? 'ORDINARY'}::voucher_purpose, ${year}, ${no}, ${date}::date,
            'পরীক্ষার ভাউচার', gen_random_uuid(), ${posted ? null : s.userId}::uuid,
            ${opts.sourceKey ?? null}, ${opts.reversesId ?? null}::uuid, now())
    RETURNING id::text`;
  let n = 0;
  for (const l of lines) {
    n += 1;
    await tx.$executeRaw`
      INSERT INTO voucher_lines (id, tenant_id, voucher_id, line_no, account_id, fund_id, side,
                                 amount_paisa, updated_at)
      VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${row!.id}::uuid, ${n}, ${l.account}::uuid,
              ${l.fund}::uuid, ${l.side}::voucher_side, ${l.amount}, now())`;
  }
  return row!.id;
}

export async function voidVoucher(tx: TenantTx, s: AccountsInstitute, id: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE vouchers SET status = 'VOID', voided_at = now(), voided_by_id = ${s.userId}::uuid,
      void_reason = 'ভুল এন্ট্রি', updated_at = now()
    WHERE id = ${id}::uuid`;
}

export async function moneyOf(tx: TenantTx, fundId: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ money: bigint }[]>`
    SELECT account_fund_money(${fundId}::uuid) AS money`;
  return Number(row!.money);
}

/** A receipt of `amount` into a fund's cash, as fee income (money in). */
export const receipt = (
  tx: TenantTx,
  s: AccountsInstitute,
  fund: string,
  amount: number,
  date?: string,
) =>
  voucher(tx, s, 'RECEIPT', [dr(s.acc.CASH!, fund, amount), cr(s.acc.FEE_INCOME!, fund, amount)], {
    date,
  });

/** A payment of `amount` from a fund's cash, for food (money out). */
export const payment = (
  tx: TenantTx,
  s: AccountsInstitute,
  fund: string,
  amount: number,
  date?: string,
) =>
  voucher(tx, s, 'PAYMENT', [dr(s.acc.FOOD!, fund, amount), cr(s.acc.CASH!, fund, amount)], {
    date,
  });

export const uuid = () => randomUUID();
