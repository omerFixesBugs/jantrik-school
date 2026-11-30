import { z } from 'zod';
import { HIJRI_ADJUST_DAYS } from './hijri.js';

// The API's request schema for the calendar settings (hijri.ts → CalendarSettings), apart from it
// so the browser never loads zod (see dates-schema.ts).

/** PUT /setup/calendar (OWNER, ADMIN): show the Hijri date, and the day to shift it by. */
export const calendarSettingsSchema = z.object({
  showHijri: z.boolean(),
  hijriAdjustDays: z.literal([...HIJRI_ADJUST_DAYS]),
});
export type CalendarSettingsInput = z.infer<typeof calendarSettingsSchema>;
