import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The public verification route never opens an institute's transaction (sprint 1 P9a): nothing
// in this folder may import Db, TenantJobRunner or AuditService, and it opens transactions only
// with no institute and no person. The code (a secret) is never logged.
describe('documents/public: no institute access', () => {
  const dir = import.meta.dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));

  it('finds the folder', () => {
    expect(files).toEqual(expect.arrayContaining(['verify.controller.ts', 'verify.service.ts']));
  });

  it.each(files)('%s imports none of Db, TenantJobRunner, AuditService', (file) => {
    const src = readFileSync(path.join(dir, file), 'utf8');
    for (const name of ['Db', 'TenantJobRunner', 'AuditService', 'withTenant', 'tenantClient']) {
      expect(src).not.toMatch(new RegExp(`\\bimport\\b[^;]*\\b${name}\\b[^;]*from`));
    }
    expect(src).not.toMatch(/tenancy\/db\.service|tenant-job-runner|audit\.module/);
    expect(src.match(/withContext\(\s*this\.prisma\.client,\s*\{\}/g)?.length ?? 0).toBe(
      src.match(/withContext\(/g)?.length ?? 0,
    );
  });

  it.each(files)('%s never logs the code', (file) => {
    const src = readFileSync(path.join(dir, file), 'utf8');
    for (const call of src.match(/logger\.\w+\([^;]*;/gs) ?? []) {
      expect(call).not.toMatch(/\bcode\b|bytes|raw/);
    }
  });
});
