import { readFileSync } from 'node:fs';
import path from 'node:path';

// Log retention X3, review round 2 of #70 (MF1): the check after the steps counts what is still
// past a limit with the same cut-offs as the database functions, retention_cut(now(), …): never
// early on the institute's calendar (Asia/Dhaka) or on UTC's. A cut-off of its own (one calendar)
// would report rows the functions rightly kept, or miss rows they left. The cut-off itself is
// tested with fixed times in packages/db/test/log-retention.test.ts.

const source = readFileSync(path.resolve(import.meta.dirname, 'log-retention.service.ts'), 'utf8');

describe('the check after the retention steps', () => {
  it('takes each of its four cut-offs from retention_cut(now(), …), no calendar of its own', () => {
    const cuts = [
      ...source.matchAll(/public\.retention_cut\(\s*now\(\),\s*make_interval\((\w+) =>/g),
    ];
    expect(cuts.map((m) => m[1])).toEqual(['months', 'days', 'years', 'years']);
    expect(source).not.toMatch(/AT TIME ZONE/i);
  });
});
