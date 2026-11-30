import { createHash, type Hash } from 'node:crypto';
import type { WriteStream } from 'node:fs';
import { Zip, ZipDeflate, ZipPassThrough, type ZipInputFile } from 'fflate';
import type { ExportEncryptor } from './export-crypto.js';

/**
 * Over this the ZIP would need ZIP64, which the writer does not make (fflate): the export stops
 * with EXPORT_TOO_LARGE instead of writing a file no program opens. Far above an institute's
 * expected size (images are capped at 1 GB per institute, docs/files.md); measured in X1.5.
 */
export const ZIP_MAX_BYTES = 4 * 1024 ** 3 - 64 * 1024 ** 2;
/**
 * The entry count of a ZIP's end record is 16 bits: past it, without ZIP64, readers see only
 * the count modulo 65 536 (review round 1 of #58, should-fix 2), and 0xFFFF itself tells them to
 * look for a ZIP64 record (round 2, nit 9). EXPORT_TOO_LARGE as well.
 */
export const ZIP_MAX_ENTRIES = 65_534;

export class ExportTooLarge extends Error {
  constructor() {
    super('EXPORT_TOO_LARGE');
    this.name = 'ExportTooLarge';
  }
}

/** The disk refused (full, read-only, no permission, too many files…): the export fails cleanly. */
/** The volume fell under its free-space floor while the export was written: DISK_FULL. */
export class ExportDiskFull extends Error {
  constructor() {
    super('DISK_FULL');
    this.name = 'ExportDiskFull';
  }
}

/**
 * The volume's free space, checked about every `every` bytes written (review round 2 of #58,
 * should-fix 3): the export volume shares the server's disk with the database by default, so an
 * export stops before it fills the disk under Postgres.
 */
export interface FreeSpaceGuard {
  check: () => Promise<number>;
  min: number;
  every: number;
}

export class ExportDiskError extends Error {
  constructor(override readonly cause: Error) {
    super(`DISK_ERROR: ${(cause as NodeJS.ErrnoException).code ?? cause.name}`);
    this.name = 'ExportDiskError';
  }
}

export interface ZipEntryFacts {
  path: string;
  bytes: number;
  sha256: string;
}

/** One entry being written; `end()` before the next one starts. */
export interface ZipEntryWriter {
  write(data: Uint8Array | string): Promise<void>;
  end(): Promise<ZipEntryFacts>;
}

/**
 * A ZIP written as a stream, one entry at a time, straight into the export file through its
 * encryptor: never the whole file, nor one table, in memory. Text entries are deflated, images
 * stored as they are. Waits for the disk (backpressure) after every write.
 *
 * The file's 'error' event is always listened to (must-fix 1 of review round 1): a full or
 * unwritable disk makes the next step reject with ExportDiskError, never an unhandled 'error'
 * event that would take the whole worker down.
 */
export class ExportZip {
  private readonly zip: Zip;
  private readonly hash: Hash = createHash('sha256');
  private out: Uint8Array[] = [];
  private failure: Error | null = null;
  private diskError: ExportDiskError | null = null;
  private size = 0;
  private entries = 0;
  private open = false;
  private ended = false;
  private digest = '';
  private readonly mtime: Date;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  /** Wakes a write that waits for 'drain' (or an error). */
  private wake: (() => void) | null = null;
  private readonly freeSpace: FreeSpaceGuard | null;
  private sinceCheck = 0;

  constructor(
    private readonly file: WriteStream,
    private readonly encryptor: ExportEncryptor,
    at: Date,
    limits: { maxBytes?: number; maxEntries?: number; freeSpace?: FreeSpaceGuard } = {},
  ) {
    this.mtime = at;
    this.maxBytes = limits.maxBytes ?? ZIP_MAX_BYTES;
    this.maxEntries = limits.maxEntries ?? ZIP_MAX_ENTRIES;
    this.freeSpace = limits.freeSpace ?? null;
    this.zip = new Zip((error, chunk) => {
      if (error) this.failure = error;
      else if (chunk.length > 0) this.out.push(chunk);
    });
    file.on('error', (error: Error) => {
      this.diskError ??= new ExportDiskError(error);
      this.wake?.();
    });
    file.on('drain', () => this.wake?.());
  }

  /** The ZIP's own size and SHA-256 (after finish()). */
  get facts(): { bytes: number; sha256: string } {
    if (!this.ended) throw new Error('ExportZip: not finished');
    return { bytes: this.size, sha256: this.digest };
  }

  entry(path: string, opts: { compress: boolean }): ZipEntryWriter {
    if (this.open) throw new Error('ExportZip: one entry at a time');
    if (this.ended) throw new Error('ExportZip: finished');
    if (this.entries >= this.maxEntries) throw new ExportTooLarge();
    this.entries++;
    this.open = true;
    const input: ZipInputFile & { push(chunk: Uint8Array, final?: boolean): void } = opts.compress
      ? new ZipDeflate(path, { level: 6 })
      : new ZipPassThrough(path);
    input.mtime = this.mtime;
    this.zip.add(input);
    const entryHash = createHash('sha256');
    let bytes = 0;
    return {
      write: async (data) => {
        this.check();
        const chunk = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        if (chunk.length === 0) return;
        entryHash.update(chunk);
        bytes += chunk.length;
        input.push(chunk, false);
        await this.drain();
      },
      end: async () => {
        this.check();
        input.push(new Uint8Array(0), true);
        await this.drain();
        this.open = false;
        return { path, bytes, sha256: entryHash.digest('hex') };
      },
    };
  }

  /** Writes a whole small entry. */
  async put(path: string, data: Uint8Array | string, opts: { compress: boolean }) {
    const e = this.entry(path, opts);
    await e.write(data);
    return e.end();
  }

  /** The central directory, then the last encrypted chunk; the file is closed and on disk. */
  async finish(): Promise<{ bytes: number; sha256: string }> {
    if (this.open) throw new Error('ExportZip: an entry is still open');
    this.check();
    this.zip.end();
    await this.drain();
    await this.send(this.encryptor.final());
    // Closed (the descriptor too), so the file can be renamed on every system.
    await new Promise<void>((resolve, reject) => {
      if (this.diskError) return reject(this.diskError);
      this.file.once('error', (error: Error) =>
        reject(this.diskError ?? new ExportDiskError(error)),
      );
      this.file.once('close', () => (this.diskError ? reject(this.diskError) : resolve()));
      this.file.end();
    });
    this.check();
    this.ended = true;
    this.digest = this.hash.digest('hex');
    return this.facts;
  }

  private check(): void {
    if (this.diskError) throw this.diskError;
    if (this.failure) throw this.failure;
  }

  private async drain(): Promise<void> {
    this.check();
    const chunks = this.out;
    this.out = [];
    for (const chunk of chunks) {
      this.size += chunk.length;
      if (this.size > this.maxBytes) throw new ExportTooLarge();
      this.sinceCheck += chunk.length;
      if (this.freeSpace && this.sinceCheck >= this.freeSpace.every) {
        this.sinceCheck = 0;
        if ((await this.freeSpace.check()) < this.freeSpace.min) throw new ExportDiskFull();
      }
      this.hash.update(chunk);
      await this.send(this.encryptor.update(chunk));
    }
  }

  private async send(sealed: Buffer[]): Promise<void> {
    for (const part of sealed) {
      this.check();
      if (!this.file.write(part)) {
        await new Promise<void>((resolve) => {
          this.wake = () => {
            this.wake = null;
            resolve();
          };
        });
      }
    }
    this.check();
  }
}
