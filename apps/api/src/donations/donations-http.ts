import { Param, ParseUUIDPipe, type PipeTransform } from '@nestjs/common';
import type { Response } from 'express';

/**
 * A route id, checked and in lower case as the database returns it (review round 2 of #54): the
 * services compare ids as strings (a fund's view, a transfer's direction on a statement).
 */
const lowerCase: PipeTransform<string, string> = {
  transform: (value: string) => value.toLowerCase(),
};
export const Id = () => Param('id', ParseUUIDPipe, lowerCase);

/** A CSV download (fees' pattern): UTF-8 with BOM, an ASCII filename, never cached. */
export function sendCsv(res: Response, file: { filename: string; csv: string }): string {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  return file.csv;
}
