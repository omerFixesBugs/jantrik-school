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
 * PUT /plan/modules (OWNER, self-serve step 4b, SS-4b.8): every module to be on while the trial
 * runs; the others go off, and CORE stays on (never listed). Known keys, no repeats.
 */
export const trialModulesSchema = z.strictObject({
  modules: z
    .array(z.enum(LOCKABLE_MODULES))
    .max(LOCKABLE_MODULES.length)
    .refine((modules) => new Set(modules).size === modules.length, 'Each module once'),
});
export type TrialModulesInput = z.infer<typeof trialModulesSchema>;
