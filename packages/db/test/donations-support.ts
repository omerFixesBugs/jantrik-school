import { randomUUID } from 'node:crypto';
import { todayIn } from '@jantrik/shared';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { createTenant, randomPhone } from './helpers.js';

/**
 * Donations test support (madrasa pack 2a): raw SQL as the API writes it, so the tests exercise
 * the database's own rules (grants, CHECKs, triggers) without the service in front of them.
 */
export interface DonationsInstitute {
  tenantId: string;
  userId: string;
  studentId: string;
}

export async function donationsInstitute(app: PrismaClient): Promise<DonationsInstitute> {
  const tenantId = (await createTenant(app)).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Donations Admin');
    await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
    const student = await tx.student.create({
      data: { tenantId, studentCode: `D-${randomUUID().slice(0, 8)}`, nameEn: 'Poor Student' },
    });
    return { tenantId, userId, studentId: student.id };
  });
}

export const today = () => todayIn('Asia/Dhaka');

export async function createFund(
  tx: TenantTx,
  s: DonationsInstitute,
  opts: { kind: string; prefix: string; restricted: boolean; name?: string },
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donation_funds (id, tenant_id, kind, name_bn, receipt_prefix, restricted,
                                created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${opts.kind}::donation_fund_kind,
            ${opts.name ?? `তহবিল ${opts.prefix}`}, ${opts.prefix}, ${opts.restricted},
            ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/** The next receipt number of a fund's year (the API's upsert: it rolls back with the row). */
export async function nextReceiptNo(tx: TenantTx, fundId: string, year: number): Promise<number> {
  const [row] = await tx.$queryRaw<{ seq: number }[]>`
    INSERT INTO donation_receipt_counters (id, tenant_id, fund_id, year, next_value, updated_at)
    VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${fundId}::uuid, ${year}, 2, now())
    ON CONFLICT (tenant_id, fund_id, year)
      DO UPDATE SET next_value = donation_receipt_counters.next_value + 1, updated_at = now()
    RETURNING next_value - 1 AS seq`;
  return Number(row!.seq);
}

export async function donate(
  tx: TenantTx,
  s: DonationsInstitute,
  fundId: string,
  amountPaisa: number,
  opts: { method?: string; reference?: string | null; donorId?: string | null } = {},
): Promise<string> {
  const day = today();
  const year = Number(day.slice(0, 4));
  const no = await nextReceiptNo(tx, fundId, year);
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO donations (id, tenant_id, fund_id, donor_id, amount_paisa, method, reference,
                           received_on, receipt_year, receipt_no, collected_by_id,
                           client_request_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${fundId}::uuid, ${opts.donorId ?? null}::uuid,
            ${amountPaisa}, ${opts.method ?? 'CASH'}::donation_method, ${opts.reference ?? null},
            ${day}::date, ${year}, ${no}, ${s.userId}::uuid, gen_random_uuid(), now())
    RETURNING id::text`;
  return row!.id;
}

export async function disburse(
  tx: TenantTx,
  s: DonationsInstitute,
  fundId: string,
  amountPaisa: number,
  beneficiary: 'student' | 'name' | null = 'name',
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fund_disbursements (id, tenant_id, fund_id, amount_paisa, paid_on, purpose,
                                    student_id, beneficiary_name, recorded_by_id,
                                    client_request_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${fundId}::uuid, ${amountPaisa},
            ${today()}::date, 'বই কেনা',
            ${beneficiary === 'student' ? s.studentId : null}::uuid,
            ${beneficiary === 'name' ? 'আব্দুল্লাহ' : null}, ${s.userId}::uuid,
            gen_random_uuid(), now())
    RETURNING id::text`;
  return row!.id;
}

export async function transfer(
  tx: TenantTx,
  s: DonationsInstitute,
  fromFundId: string,
  toFundId: string,
  amountPaisa: number,
): Promise<string> {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fund_transfers (id, tenant_id, from_fund_id, to_fund_id, amount_paisa,
                                transferred_on, reason, recorded_by_id, client_request_id,
                                updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${fromFundId}::uuid, ${toFundId}::uuid,
            ${amountPaisa}, ${today()}::date, 'তহবিল স্থানান্তর', ${s.userId}::uuid,
            gen_random_uuid(), now())
    RETURNING id::text`;
  return row!.id;
}

export type MoneyTable = 'donations' | 'fund_disbursements' | 'fund_transfers';

export async function voidEntry(
  tx: TenantTx,
  s: DonationsInstitute,
  table: MoneyTable,
  id: string,
): Promise<void> {
  await tx.$executeRawUnsafe(
    `UPDATE ${table} SET status = 'VOID', voided_at = now(), voided_by_id = $1::uuid,
       void_reason = 'ভুল এন্ট্রি', updated_at = now() WHERE id = $2::uuid`,
    s.userId,
    id,
  );
}

export async function balanceOf(tx: TenantTx, fundId: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ balance: bigint }[]>`
    SELECT donation_fund_balance(${fundId}::uuid) AS balance`;
  return Number(row!.balance);
}
