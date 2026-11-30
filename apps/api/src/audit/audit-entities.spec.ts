import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { AUDIT_ENTITIES } from '@jantrik/db';

// Log retention X3 (decision X-K): an audit entry is kept 7 years for money and marks, 2 years for
// the rest, by its entity (AUDIT_ENTITIES in packages/db/src/exit/retention.ts). `AuditService`
// takes only a classified entity (TypeScript); this scan covers what the type does not see: the
// direct `auditLog.create` writes, and entities named through a constant. A new entity fails here
// (or in the type check) until it is classified, so none silently gets 2 years. (The database's
// own functions are checked in packages/db/test/log-retention.test.ts.)

const SRC = path.resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') ? [full] : [];
  });
}

const files = sources(SRC).map((file) => ({
  file: path.relative(SRC, file).replaceAll('\\', '/'),
  text: readFileSync(file, 'utf8'),
}));

describe('every audited entity is classified for retention', () => {
  it('every entity named in the source is in AUDIT_ENTITIES', () => {
    const CONSTANT = /(?:export )?const ([A-Z][A-Z_]*) = '([a-z_]+)'/g;
    const constantsIn = (text: string) =>
      new Map([...text.matchAll(CONSTANT)].map((m) => [m[1]!, m[2]!] as const));
    // Exported ones (DEVICE_PERSON), for a constant imported from another file.
    const exported = new Map<string, string>();
    for (const { text } of files) {
      for (const m of text.matchAll(/export const ([A-Z][A-Z_]*) = '([a-z_]+)'/g)) {
        exported.set(m[1]!, m[2]!);
      }
    }
    const named: string[] = [];
    const unresolved: string[] = [];
    for (const { file, text } of files) {
      const local = constantsIn(text);
      for (const m of text.matchAll(/\bentity: '([a-z_]+)'/g)) named.push(m[1]!);
      for (const m of text.matchAll(/\bentity: ([A-Z][A-Z_]*)\b/g)) {
        const value = local.get(m[1]!) ?? exported.get(m[1]!);
        if (value) named.push(value);
        else unresolved.push(`${file}: ${m[1]}`);
      }
    }
    expect(unresolved).toEqual([]);
    expect(named.length).toBeGreaterThan(100);
    expect([...new Set(named)].filter((e) => !(e in AUDIT_ENTITIES)).sort()).toEqual([]);
  });

  it('each direct audit_logs write names a classified entity (satisfies AuditEntity)', () => {
    const direct = files
      .map(({ file, text }) => ({
        file,
        writes: [...text.matchAll(/\.auditLog\.create(Many)?\(/g)].length,
        checked: [...text.matchAll(/entity: '[a-z_]+' satisfies AuditEntity/g)].length,
      }))
      .filter((f) => f.writes > 0 && !f.file.startsWith('audit/'));
    expect(direct.length).toBeGreaterThanOrEqual(2);
    expect(direct.filter((f) => f.checked !== f.writes)).toEqual([]);
  });
});
