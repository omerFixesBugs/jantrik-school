import { Injectable } from '@nestjs/common';
import { dateFromDb, type StudentMealPlanRanges } from '@jantrik/shared';
import type { FeeAudienceRosterSet, StudentAudienceRanges } from '../fees/fee-audience.js';
import { Db } from '../tenancy/db.service.js';

/**
 * The boarding module's answer to the fees module (FeeAudienceRoster, madrasa pack 2b): who held
 * a seat or a meal plan when. It reads in the caller's transaction (a request or a fee job), so
 * the dues and the seats are read together. BOARDING off → nobody (MB-15). The rows are read FOR
 * SHARE: a seat ending at the same moment waits for these dues to commit (and then cancels them),
 * or these wait for the end, so a due is never made from a seat that has just ended.
 */
@Injectable()
export class BoardingRoster implements FeeAudienceRosterSet {
  constructor(private readonly db: Db) {}

  async enabled(): Promise<boolean> {
    const row = await this.db.tx.tenantModule.findFirst({
      where: { moduleKey: 'BOARDING', enabled: true },
      select: { id: true },
    });
    return row !== null;
  }

  async rangesOf(studentIds: string[]): Promise<Map<string, StudentAudienceRanges>> {
    const out = new Map<string, StudentAudienceRanges>();
    if (studentIds.length === 0 || !(await this.enabled())) return out;
    const tx = this.db.tx;
    const seats = await tx.$queryRaw<
      { student_id: string; from_date: Date; to_date: Date | null }[]
    >`
      SELECT student_id::text, from_date, to_date FROM boarding_allotments
      WHERE student_id = ANY(${studentIds}::uuid[])
      ORDER BY student_id, from_date
      FOR SHARE`;
    const members = await tx.$queryRaw<
      { student_id: string; meal_plan_id: string; from_date: Date; to_date: Date | null }[]
    >`
      SELECT student_id::text, meal_plan_id::text, from_date, to_date FROM meal_plan_members
      WHERE student_id = ANY(${studentIds}::uuid[])
      ORDER BY student_id, from_date
      FOR SHARE`;
    const get = (id: string) => {
      let r = out.get(id);
      if (!r) {
        r = { seats: [], mealPlans: [] };
        out.set(id, r);
      }
      return r;
    };
    for (const s of seats) {
      get(s.student_id).seats.push({
        from: dateFromDb(s.from_date),
        to: s.to_date ? dateFromDb(s.to_date) : null,
      });
    }
    for (const m of members) {
      const plans: StudentMealPlanRanges[] = get(m.student_id).mealPlans;
      let plan = plans.find((p) => p.planId === m.meal_plan_id);
      if (!plan) {
        plan = { planId: m.meal_plan_id, ranges: [] };
        plans.push(plan);
      }
      (plan.ranges as { from: string; to: string | null }[]).push({
        from: dateFromDb(m.from_date),
        to: m.to_date ? dateFromDb(m.to_date) : null,
      });
    }
    return out;
  }

  async mealPlans(ids: string[]) {
    const rows = await this.db.tx.mealPlan.findMany({
      where: { id: { in: ids } },
      select: { id: true, nameBn: true, nameEn: true, isActive: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }
}
