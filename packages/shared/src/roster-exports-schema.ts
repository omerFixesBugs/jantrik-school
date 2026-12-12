import { z } from 'zod';

/**
 * GET /roster-exports/:kind (workload item 4): a class (and section) of a year, or the whole
 * institute. The stipend list needs a class (400 CLASS_REQUIRED).
 */
export const rosterExportQuerySchema = z.strictObject({
  /** The year whose enrolment is listed; the current year when not given. */
  academicYearId: z.uuid().optional(),
  classLevelId: z.uuid().optional(),
  sectionId: z.uuid().optional(),
});
export type RosterExportQuery = z.output<typeof rosterExportQuerySchema>;
