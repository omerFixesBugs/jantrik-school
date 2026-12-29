/** Self-serve UX's request schemas (phase 2 item 1); its views and helpers: self-serve.ts. */
import { z } from 'zod';
import { LOCKABLE_MODULES } from './self-serve.js';

/** PUT /setup/checklist (OWNER): hide the checklist from the dashboard, or show it again. */
export const setupChecklistUpdateSchema = z.strictObject({ hidden: z.boolean() });
export type SetupChecklistUpdateInput = z.infer<typeof setupChecklistUpdateSchema>;

/** POST /plan/module-requests (OWNER): ask Jantrik for a trial of a module not in the plan. */
export const moduleTrialRequestSchema = z.strictObject({ module: z.enum(LOCKABLE_MODULES) });
export type ModuleTrialRequestInput = z.infer<typeof moduleTrialRequestSchema>;

/**
 * PUT /plan/modules (OWNER, self-serve step 4b, SS-4b.8): one module switched on or off while the
 * trial runs. A module key other than CORE (always on), and its new state. One module per call,
 * so two owners, or an owner and a platform admin, never undo each other's switch of another.
 */
export const trialModuleSchema = z.strictObject({
  module: z.enum(LOCKABLE_MODULES),
  enabled: z.boolean(),
});
export type TrialModuleInput = z.infer<typeof trialModuleSchema>;
