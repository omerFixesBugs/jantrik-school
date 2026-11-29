import fs, { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ExportEncryptor } from './export-crypto.js';
import { once } from 'node:events';
import { ExportDiskFull, ExportTooLarge, ExportZip, ZIP_MAX_ENTRIES } from './export-zip.js';

// The ZIP writer against a disk that fails (review round 1 of #58, must-fix 1) and its entry
// limit (should-fix 2): a write error rejects the export's next step, never an unhandled
// 'error' event that takes the whole worker down.

const enospc = () =>
  Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const fullDisk = {
  open: fs.open,
  close: fs.close,
  write: (...args: unknown[]) => setImmediate(() => (args.at(-1) as (e: Error) => void)(enospc())),
  writev: (...args: unknown[]) => setImmediate(() => (args.at(-1) as (e: Error) => void)(enospc())),
};
const key = Buffer.alloc(32, 1);
const part = (name: string) => path.join(tmpdir(), `x1-zip-${process.pid}-${name}.jxe.part`);

describe('the export ZIP on a failing disk', () => {
  afterAll(() => {
    for (const n of ['full', 'big', 'count', 'floor']) fs.rmSync(part(n), { force: true });
  });

  it('a full disk rejects the next step of the export (no unhandled error)', async () => {
    const file = createWriteStream(part('full'), { fs: fullDisk } as never);
    const zip = new ExportZip(
      file,
      new ExportEncryptor(key, { keyId: 'a1b2c3d4e5f60718' }),
      new Date(),
    );
    const entry = zip.entry('data/academic_years.csv', { compress: true });
    await entry.write('﻿id,name\r\n');
    // The job goes back to the database while the disk answers.
    await new Promise((r) => setTimeout(r, 100));
    await expect(
      (async () => {
        await entry.write('x'.repeat(200_000));
        await entry.end();
        await zip.finish();
      })(),
    ).rejects.toThrow(/ENOSPC/);
    file.destroy();
  });

  it('a file that cannot be opened rejects the export’s first step', async () => {
    const file = createWriteStream(path.join(tmpdir(), 'x1-no-such-folder', 'x.jxe.part'));
    const zip = new ExportZip(
      file,
      new ExportEncryptor(key, { keyId: 'a1b2c3d4e5f60718' }),
      new Date(),
    );
    await new Promise((r) => setTimeout(r, 100));
    await expect(zip.put('README.md', 'x', { compress: true })).rejects.toThrow(/ENOENT/);
  });

  it('finish() rejects when the last write fails', async () => {
    const file = createWriteStream(part('big'), { fs: fullDisk } as never);
    const zip = new ExportZip(
      file,
      new ExportEncryptor(key, { keyId: 'a1b2c3d4e5f60718' }),
      new Date(),
    );
    await expect(zip.finish()).rejects.toThrow(/ENOSPC/);
    file.destroy();
  });

  it('more entries than a ZIP without ZIP64 can name stop as EXPORT_TOO_LARGE (should-fix 2)', async () => {
    const file = createWriteStream(part('count'));
    const zip = new ExportZip(
      file,
      new ExportEncryptor(key, { keyId: 'a1b2c3d4e5f60718' }),
      new Date(),
      { maxEntries: 3 },
    );
    for (let i = 0; i < 3; i++) await zip.put(`files/${i}.jpg`, 'x', { compress: false });
    expect(() => zip.entry('files/3.jpg', { compress: false })).toThrow(ExportTooLarge);
    // The 16-bit entry count of a ZIP's end record; 0xFFFF itself is the ZIP64 marker
    // (review round 2 of #58, nit 9).
    expect(ZIP_MAX_ENTRIES).toBe(65_534);
    // Closed before the file is deleted, so no stray .part is left in the temporary folder
    // (nit 10).
    file.destroy();
    await once(file, 'close');
    fs.rmSync(part('count'), { force: true });
    expect(fs.existsSync(part('count'))).toBe(false);
  });

  it('stops with DISK_FULL when the volume falls under the floor while it writes (should-fix 3)', async () => {
    const file = createWriteStream(part('floor'));
    let free = 10 * 1024 ** 2;
    const checks: number[] = [];
    const zip = new ExportZip(
      file,
      new ExportEncryptor(key, { keyId: 'a1b2c3d4e5f60718' }),
      new Date(),
      {
        freeSpace: {
          every: 64 * 1024,
          min: 1024 * 1024,
          check: async () => {
            checks.push(free);
            free -= 4 * 1024 ** 2;
            return free;
          },
        },
      },
    );
    const entry = zip.entry('files/big.bin', { compress: false });
    const chunk = Buffer.alloc(32 * 1024, 7);
    await expect(
      (async () => {
        for (let i = 0; i < 64; i++) await entry.write(chunk);
      })(),
    ).rejects.toBeInstanceOf(ExportDiskFull);
    // Checked about every 64 KiB written, not on every write.
    expect(checks.length).toBeGreaterThanOrEqual(2);
    expect(checks.length).toBeLessThanOrEqual(4);
    file.destroy();
    await once(file, 'close');
    fs.rmSync(part('floor'), { force: true });
  });
});
