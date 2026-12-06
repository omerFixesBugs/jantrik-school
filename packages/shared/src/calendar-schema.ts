import { z } from 'zod';
import { HIJRI_ADJUST_DAYS } from './hijri.js';
import { ACADEMIC_YEAR_CALENDARS } from './hijri-year.js';

// The API's request schema for the calendar settings (hijri.ts → CalendarSettings), apart from it
// so the browser never loads zod (see dates-schema.ts).

/**
 * PUT /setup/calendar (OWNER, ADMIN): show the Hijri date, the day to shift it by, and how new
 * academic years are proposed (build program item 1; left as it is when omitted).
 */
export const calendarSettingsSchema = z.object({
  showHijri: z.boolean(),
  hijriAdjustDays: z.literal([...HIJRI_ADJUST_DAYS]),
  academicYearCalendar: z.enum(ACADEMIC_YEAR_CALENDARS).optional(),
});
export type CalendarSettingsInput = z.infer<typeof calendarSettingsSchema>;
