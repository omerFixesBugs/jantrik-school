import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { ExportFiles } from './export-files.js';

// Opening an export file for a download (review round 2 of #58, should-fix 2): only "not there"
// (ENOENT, ENOTDIR) means the file is gone, which fails the export for good (FILE_LOST). Any
// other error (too many open files, no permission, an I/O error, busy) is passing trouble: it is
// thrown, so the download answers 503 and nothing changes.

const config = {
  get: (key: string) =>
    ({ NODE_ENV: 'test', OTP_PEPPER: 'p'.repeat(40), EXPORT_DIR: undefined })[key],
} as unknown as ConfigService<Env, true>;

const failing = (code: string) => async () => {
  throw Object.assign(new Error(`${code}: refused`), { code });
};

describe('ExportFiles.openExisting', () => {
  const tenant = randomUUID();
  const exportId = randomUUID();

  it.each(['ENOENT', 'ENOTDIR'])('%s: the file is gone (null)', async (code) => {
    const files = new ExportFiles(config);
    files.opener = failing(code);
    await expect(files.openExisting(tenant, exportId)).resolves.toBeNull();
  });

  it.each(['EMFILE', 'ENFILE', 'EACCES', 'EIO', 'EBUSY', 'EPERM'])(
    '%s: passing trouble, thrown (never FILE_LOST)',
    async (code) => {
      const files = new ExportFiles(config);
      files.opener = failing(code);
      await expect(files.openExisting(tenant, exportId)).rejects.toMatchObject({ code });
    },
  );
});

describe('part files (review round 2 of #58, nit 8)', () => {
  it('each claim of an export writes its own part file, and the sweep still knows its export', () => {
    const files = new ExportFiles(config);
    const tenant = randomUUID();
    const id = randomUUID();
    expect(files.partPath(tenant, id, 1)).not.toBe(files.partPath(tenant, id, 2));
    expect(files.partPath(tenant, id, 1).endsWith(`${id}.jxe.1.part`)).toBe(true);
    expect(files.exportIdOf(`${id}.jxe.1764500000000.part`)).toBe(id);
    expect(files.exportIdOf(`${id}.jxe`)).toBe(id);
    expect(files.exportIdOf('notes.txt')).toBeNull();
  });
});
