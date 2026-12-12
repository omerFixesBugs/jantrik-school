import { z } from 'zod';
import { DEVICE_LOG_MAX_COLUMNS, type DeviceLogMapping } from './device-log.js';
import { toAsciiDigits } from './digits.js';

// Apart from device-log.ts, so the browser can use the rules without loading zod.

const column = z
  .string()
  .transform((v) => toAsciiDigits(v).trim())
  .pipe(z.string().regex(/^\d{1,2}$/))
  .transform(Number)
  .pipe(
    z
      .number()
      .int()
      .min(0)
      .max(DEVICE_LOG_MAX_COLUMNS - 1),
  )
  .optional();

/**
 * The device log upload's query (preview and confirm): the device, and either no mapping (it is
 * detected) or a whole one: the ID column and a date-time column, or a date and a time column;
 * the state column is optional; no column twice.
 */
export const deviceLogQuerySchema = z
  .object({
    deviceId: z.uuid(),
    header: z.enum(['0', '1']).optional(),
    id: column,
    dateTime: column,
    date: column,
    time: column,
    state: column,
  })
  .superRefine((q, ctx) => {
    const given = [q.id, q.dateTime, q.date, q.time, q.state].filter((c) => c !== undefined);
    if (given.length === 0 && q.header === undefined) return;
    const timeOk =
      q.dateTime !== undefined
        ? q.date === undefined && q.time === undefined
        : q.date !== undefined && q.time !== undefined;
    if (q.id === undefined || !timeOk) {
      ctx.addIssue({ code: 'custom', message: 'An ID column and the time column(s) are needed' });
    }
    if (new Set(given).size !== given.length) {
      ctx.addIssue({ code: 'custom', message: 'A column is used twice' });
    }
  })
  .transform((q) => ({
    deviceId: q.deviceId,
    mapping:
      q.id === undefined
        ? null
        : ({
            header: q.header !== '0',
            id: q.id,
            dateTime: q.dateTime ?? null,
            date: q.date ?? null,
            time: q.time ?? null,
            state: q.state ?? null,
          } satisfies DeviceLogMapping),
  }));
export type DeviceLogQuery = z.infer<typeof deviceLogQuerySchema>;
