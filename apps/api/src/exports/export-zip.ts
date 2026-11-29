import { createHash, type Hash } from 'node:crypto';
import { once } from 'node:events';
import type { WriteStream } from 'node:fs';
import { Zip, ZipDeflate, ZipPassThrough, type ZipInputFile } from 'fflate';
import type { ExportEncryptor } from './export-crypto.js';

/**
 * Over this the ZIP would need ZIP64, which the writer does not make (fflate): the export stops
 * with EXPORT_TOO_LARGE instead of writing a file no program opens. Far above an institute's
 * expected size (images are capped at 1 GB per institute, docs/files.md); measured in X1.5.
 */
export const ZIP_MAX_BYTES = 4 * 1024 ** 3 - 64 * 1024 ** 2;

export class ExportTooLarge extends Error {
  constructor() {
    super('EXPORT_TOO_LARGE');
    this.name = 'ExportTooLarge';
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
 */
export class ExportZip {
  private readonly zip: Zip;
  private readonly hash: Hash = createHash('sha256');
  private out: Uint8Array[] = [];
  private failure: Error | null = null;
  private size = 0;
  private open = false;
  private ended = false;
  private readonly mtime: Date;

  constructor(
    private readonly file: WriteStream,
    private readonly encryptor: ExportEncryptor,
    at: Date,
    private readonly maxBytes = ZIP_MAX_BYTES,
  ) {
    this.mtime = at;
    this.zip = new Zip((error, chunk) => {
      if (error) this.failure = error;
      else if (chunk.length > 0) this.out.push(chunk);
    });
  }

  /** The ZIP's own size and SHA-256 so far (final after finish()). */
  get facts(): { bytes: number; sha256: string } {
    if (!this.ended) throw new Error('ExportZip: not finished');
    return { bytes: this.size, sha256: this.digest };
  }

  private digest = '';

  entry(path: string, opts: { compress: boolean }): ZipEntryWriter {
    if (this.open) throw new Error('ExportZip: one entry at a time');
    if (this.ended) throw new Error('ExportZip: finished');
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
        const chunk = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
        if (chunk.length === 0) return;
        entryHash.update(chunk);
        bytes += chunk.length;
        input.push(chunk, false);
        await this.drain();
      },
      end: async () => {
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

  /** The central directory, then the last encrypted chunk; the file is closed. */
  async finish(): Promise<{ bytes: number; sha256: string }> {
    if (this.open) throw new Error('ExportZip: an entry is still open');
    this.zip.end();
    await this.drain();
    await this.send(this.encryptor.final());
    this.ended = true;
    this.digest = this.hash.digest('hex');
    this.file.end();
    await once(this.file, 'finish');
    return this.facts;
  }

  private async drain(): Promise<void> {
    if (this.failure) throw this.failure;
    const chunks = this.out;
    this.out = [];
    for (const chunk of chunks) {
      this.size += chunk.length;
      if (this.size > this.maxBytes) throw new ExportTooLarge();
      this.hash.update(chunk);
      await this.send(this.encryptor.update(chunk));
    }
  }

  private async send(sealed: Buffer[]): Promise<void> {
    for (const part of sealed) {
      if (!this.file.write(part)) await once(this.file, 'drain');
    }
  }
}
