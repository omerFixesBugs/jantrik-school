/** The invigilation roster's request schemas (workload item 9); its views: exam-invigilation.ts. */
import { z } from 'zod';
import { isoDateSchema } from './dates-schema.js';
import { INVIGILATION_ROLES, MAX_INVIGILATORS_PER_ROOM } from './exam-invigilation.js';

const timeSchema = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:MM');

/** Generate (or regenerate, IV-3) the roster; `perRoom` overrides IV-1's default per room. */
export const generateInvigilationSchema = z.strictObject({
  perRoom: z
    .array(
      z.strictObject({
        roomId: z.uuid(),
        count: z.int().min(0).max(MAX_INVIGILATORS_PER_ROOM),
      }),
    )
    .max(500)
    .refine((rs) => new Set(rs.map((r) => r.roomId)).size === rs.length, 'A room is listed twice')
    .default([]),
});
export type GenerateInvigilationInput = z.infer<typeof generateInvigilationSchema>;

/** Add a duty by hand. */
export const addInvigilationSchema = z.strictObject({
  date: isoDateSchema,
  startTime: timeSchema,
  roomId: z.uuid(),
  teacherId: z.uuid(),
  role: z.enum(INVIGILATION_ROLES),
});
export type AddInvigilationInput = z.infer<typeof addInvigilationSchema>;

/** Give a duty to another teacher, or change its role (it becomes a hand-set duty). */
export const updateInvigilationSchema = z
  .strictObject({
    teacherId: z.uuid().optional(),
    role: z.enum(INVIGILATION_ROLES).optional(),
  })
  .refine((v) => v.teacherId !== undefined || v.role !== undefined, 'Nothing to change');
export type UpdateInvigilationInput = z.infer<typeof updateInvigilationSchema>;

/** Swap the teachers of two duties (both become hand-set). */
export const swapInvigilationSchema = z
  .strictObject({ a: z.uuid(), b: z.uuid() })
  .refine((v) => v.a !== v.b, 'Two different duties');
export type SwapInvigilationInput = z.infer<typeof swapInvigilationSchema>;
