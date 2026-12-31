import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DROPPED_QUEUES, KEPT_QUEUES } from './exit-queues.js';

// Institute exit X2.2 (decision X-N): when an institute becomes read-only its queued jobs are
// dropped from every queue whose jobs act for one institute, except the export's (its owners
// export during read-only) and the exits' own. A new queue fails here until it is in one list.

const SRC = path.resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [full] : [];
  });
}

describe('the queues dropped at read-only', () => {
  it('names every queue a worker processes: dropped, or kept on purpose', () => {
    const constants = new Map<string, string>();
    const processed = new Set<string>();
    for (const file of sources(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/export const (\w+_QUEUE) = '([^']+)'/g)) {
        constants.set(m[1]!, m[2]!);
      }
      for (const m of text.matchAll(/@Processor\(\s*(\w+|'[^']+')\s*\)/g)) processed.add(m[1]!);
    }
    const names = [...processed].map((n) =>
      n.startsWith("'") ? n.slice(1, -1) : constants.get(n),
    );
    expect(names.filter((n) => n === undefined)).toEqual([]);
    expect(processed.size).toBeGreaterThanOrEqual(12);
    expect([...new Set(names)].sort()).toEqual([...DROPPED_QUEUES, ...KEPT_QUEUES].sort());
    expect(KEPT_QUEUES).toEqual([
      'institute-exports',
      'institute-exits',
      'log-retention',
      'platform-trials',
      'platform-billing',
      'platform-signups',
    ]);
  });

  it("registers no other module's queue again (a second Queue of a name is another instance)", () => {
    const text = readFileSync(path.join(SRC, 'exits', 'exits.module.ts'), 'utf8');
    const registered = [...text.matchAll(/registerQueue\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    expect(registered).toEqual(['{ name: EXITS_QUEUE }']);
  });
});
