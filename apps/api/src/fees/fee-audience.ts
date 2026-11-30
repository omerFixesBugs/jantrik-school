import { Injectable } from '@nestjs/common';
import type { DateRange, StudentMealPlanRanges } from '@jantrik/shared';

/** One student's seats and meal plan memberships (madrasa pack 2b). */
export interface StudentAudienceRanges {
  seats: DateRange[];
  mealPlans: StudentMealPlanRanges[];
}

export interface FeeAudienceRosterSet {
  /**
   * In the current transaction: the seats and memberships of these students (missing = none).
   * Answers "nobody" when the institute has BOARDING off (MB-15). Locks what it reads FOR SHARE,
   * so a seat ending at the same time waits for these dues (or they for it).
   */
  rangesOf(studentIds: string[]): Promise<Map<string, StudentAudienceRanges>>;
  /** Is BOARDING on for the institute (in the current transaction)? */
  enabled(): Promise<boolean>;
  /** Meal plans by id (their names for the fee head list; missing = not of this institute). */
  mealPlans(
    ids: string[],
  ): Promise<Map<string, { id: string; nameBn: string; nameEn: string | null; isActive: boolean }>>;
}

/**
 * Where the boarding module plugs into fees (madrasa pack 2b), registered once at start like
 * FeeOnlineHooks: the fees module never reads the boarding tables and imports nothing from that
 * module (modules talk through service interfaces). Without it (or with BOARDING off) nobody
 * holds a seat or a meal plan, so a BOARDERS or MEAL_PLAN head charges nobody.
 */
@Injectable()
export class FeeAudienceRoster {
  private roster: FeeAudienceRosterSet | null = null;

  register(roster: FeeAudienceRosterSet): void {
    this.roster = roster;
  }

  rangesOf(studentIds: string[]): Promise<Map<string, StudentAudienceRanges>> {
    return this.roster && studentIds.length > 0
      ? this.roster.rangesOf(studentIds)
      : Promise.resolve(new Map());
  }

  enabled(): Promise<boolean> {
    return this.roster ? this.roster.enabled() : Promise.resolve(false);
  }

  mealPlans(
    ids: string[],
  ): Promise<
    Map<string, { id: string; nameBn: string; nameEn: string | null; isActive: boolean }>
  > {
    return this.roster && ids.length > 0 ? this.roster.mealPlans(ids) : Promise.resolve(new Map());
  }
}
