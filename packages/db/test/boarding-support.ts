import { randomUUID } from 'node:crypto';
import { todayIn } from '@jantrik/shared';
import { findOrCreateUser, withTenant, type PrismaClient, type TenantTx } from '../src/index.js';
import { createTenant, randomPhone, testYear } from './helpers.js';

/**
 * Boarding test support (madrasa pack 2b): raw SQL as the API writes it, so the tests exercise the
 * database's own rules (grants, CHECKs, triggers) without the service in front of them.
 */
export const Y = testYear();
export const d = (md: string) => `${Y}-${md}`;
export const today = () => todayIn('Asia/Dhaka');

export interface Institute {
  tenantId: string;
  userId: string;
  students: string[];
  yearId: string;
}

export async function institute(app: PrismaClient): Promise<Institute> {
  const tenantId = (await createTenant(app)).id;
  return withTenant(app, tenantId, async (tx) => {
    const userId = await findOrCreateUser(tx, randomPhone(), 'Boarding Admin');
    await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
    const year = await tx.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const students: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await tx.student.create({
        data: { tenantId, studentCode: `B-${randomUUID().slice(0, 8)}`, nameEn: `Boarder ${i}` },
      });
      students.push(s.id);
    }
    return { tenantId, userId, students, yearId: year.id };
  });
}

export async function room(
  tx: TenantTx,
  s: Institute,
  capacity: number,
  name = `ঘর ${randomUUID().slice(0, 6)}`,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO boarding_rooms (id, tenant_id, name, capacity, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${name}, ${capacity}, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function allot(
  tx: TenantTx,
  s: Institute,
  studentId: string,
  roomId: string,
  from: string,
  seat: string | null = null,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO boarding_allotments (id, tenant_id, student_id, room_id, seat_label, from_date,
                                     created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${roomId}::uuid, ${seat},
            ${from}::date, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function end(
  tx: TenantTx,
  s: Institute,
  table: string,
  id: string,
  to: string | null,
) {
  await tx.$executeRawUnsafe(
    `UPDATE ${table} SET to_date = $1::date, end_reason = CASE WHEN $1::date IS NULL THEN NULL ELSE 'চলে গেছে' END,
       ended_by_id = CASE WHEN $1::date IS NULL THEN NULL ELSE $2::uuid END,
       ended_at = CASE WHEN $1::date IS NULL THEN NULL ELSE now() END, updated_at = now()
     WHERE id = $3::uuid`,
    to,
    s.userId,
    id,
  );
}

export async function plan(tx: TenantTx, s: Institute, meals = `{BREAKFAST,LUNCH,DINNER}`) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO meal_plans (id, tenant_id, name_bn, meals, created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${`পূর্ণ ${randomUUID().slice(0, 6)}`},
            ${meals}::meal_kind[], ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function member(
  tx: TenantTx,
  s: Institute,
  studentId: string,
  planId: string,
  from: string,
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO meal_plan_members (id, tenant_id, student_id, meal_plan_id, from_date,
                                   created_by_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${planId}::uuid,
            ${from}::date, ${s.userId}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

export async function head(
  tx: TenantTx,
  s: Institute,
  audience: string,
  opts: { frequency?: string; mealPlanId?: string | null } = {},
) {
  const frequency = opts.frequency ?? 'MONTHLY';
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fee_heads (id, tenant_id, name_bn, name_en, kind, frequency, due_day, audience,
                           meal_plan_id, updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${`বোর্ডিং ${randomUUID().slice(0, 6)}`},
            'Boarding', 'OTHER', ${frequency}::fee_frequency,
            ${frequency === 'MONTHLY' ? 15 : null}::smallint, ${audience}::fee_head_audience,
            ${opts.mealPlanId ?? null}::uuid, now())
    RETURNING id::text`;
  return row!.id;
}

/** A due for one month (as the generator writes it), optionally with something paid on it. */
export async function due(
  tx: TenantTx,
  s: Institute,
  studentId: string,
  headId: string,
  month: string,
  paidPaisa = 0,
  dueDate = d(`${month}-15`),
) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO fee_dues (id, tenant_id, student_id, fee_head_id, academic_year_id, period_key,
                          period_start, due_date, amount_paisa, fine_type, fine_amount_paisa,
                          updated_at)
    VALUES (gen_random_uuid(), ${s.tenantId}::uuid, ${studentId}::uuid, ${headId}::uuid,
            ${s.yearId}::uuid, ${`${Y}-${month}`}, ${d(`${month}-01`)}::date,
            ${dueDate}::date, 100000, 'NONE', 0, now())
    RETURNING id::text`;
  if (paidPaisa > 0) {
    await tx.$executeRaw`UPDATE fee_dues SET paid_principal_paisa = ${paidPaisa}
                         WHERE id = ${row!.id}::uuid`;
  }
  return row!.id;
}
