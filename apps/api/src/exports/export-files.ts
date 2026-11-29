import { mkdir, open, readdir, rm, statfs, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { exportKeys, type ExportKeys } from './export-crypto.js';

export const EXPORTS_QUEUE = 'institute-exports';
export const EXPORT_RUN_JOB = 'run';
export const EXPORT_SWEEP_JOB = 'expire-exports';
/** The snapshot transaction's limit (docs/exit.md → Size; to be measured in X1.5). */
export const EXPORT_TX_TIMEOUT_MS = 30 * 60_000;
/** A QUEUED export older than this was lost (its job too, and the sweep could not queue it). */
export const EXPORT_QUEUED_STALE_MS = 6 * 3600_000;
/**
 * A RUNNING export older than this cannot still be running (its transaction stops at 30 minutes):
 * a worker restart lost it. It fails as STALE (review round 1 of #58, should-fix 4).
 */
export const EXPORT_RUNNING_STALE_MS = EXPORT_TX_TIMEOUT_MS + 5 * 60_000;
/** A QUEUED export with no live job for this long gets its job again (should-fix 5). */
export const EXPORT_REQUEUE_AFTER_MS = 2 * 60_000;
/** Exports a day per institute, failed ones included (only one may succeed, decision X-C). */
export const EXPORT_TRIES_PER_DAY = 3;
/** Failures that are not the institute's doing (a restart, a key change, a lost volume): no try used. */
export const EXPORT_FREE_FAILURES = ['STALE', 'KEY_ROTATED', 'FILE_LOST'];
/** An export does not start with less free space on the volume (must-fix 1): FAILED DISK_FULL. */
export const EXPORT_MIN_FREE_BYTES = 1024 ** 3;
/** While an export is written, the volume's free space is checked again about this often. */
export const EXPORT_FREE_CHECK_BYTES = 64 * 1024 ** 2;
/**
 * The institutes with an export QUEUED or RUNNING: a Redis sorted set of lower-case ids scored by
 * the time they were added (before the row is stored). The daily sweep visits them besides the
 * folders on the volume, so a lost job is queued again, and forgets one only if its score did not
 * change meanwhile (review round 2 of #58, nit 7).
 */
export const EXPORT_OPEN_TENANTS_KEY = 'exports:open-institutes';

export interface ExportJobData {
  tenantId: string;
  exportId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An export's file, or one run's part file: `<id>.jxe`, `<id>.jxe.<claim>.part`. */
const FILE_NAME = /^([0-9a-f-]{36})\.jxe(\.\d{1,16}\.part)?$/;
/** Only these open errors mean the file is not there (FILE_LOST); others are passing trouble. */
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR']);

/**
 * Where export files live (EXPORT_DIR; production: the export volume, never in the backups):
 * `<dir>/<institute id>/<export id>.jxe`, written as `<export id>.jxe.<claim>.part` until
 * complete (each claim of an export its own part file). Folders 0700, files 0600. The names are
 * ids we made, checked before any path is built.
 */
@Injectable()
export class ExportFiles {
  readonly dir: string;
  readonly keys: ExportKeys;
  /** fs/promises `open`; replaced in tests. */
  opener: (path: string, flags: string) => Promise<FileHandle> = (p, flags) => open(p, flags);

  constructor(config: ConfigService<Env, true>) {
    this.dir = path.resolve(
      config.get('EXPORT_DIR', { infer: true }) ?? path.join(tmpdir(), 'jantrik-exports'),
    );
    this.keys = exportKeys({
      NODE_ENV: config.get('NODE_ENV', { infer: true }),
      EXPORT_FILES_KEY: config.get('EXPORT_FILES_KEY', { infer: true }),
      OTP_PEPPER: config.get('OTP_PEPPER', { infer: true }),
    });
  }

  private folder(tenantId: string): string {
    if (!UUID.test(tenantId)) throw new Error('Bad institute id');
    return path.join(this.dir, tenantId);
  }

  filePath(tenantId: string, exportId: string): string {
    if (!UUID.test(exportId)) throw new Error('Bad export id');
    return path.join(this.folder(tenantId), `${exportId}.jxe`);
  }

  /** One run's part file: `claim` is the run's start (ms), so two runs never share one. */
  partPath(tenantId: string, exportId: string, claim: number): string {
    if (!Number.isSafeInteger(claim) || claim < 0) throw new Error('Bad claim');
    return `${this.filePath(tenantId, exportId)}.${claim}.part`;
  }

  /** The export a file name of the folder belongs to, or null. */
  exportIdOf(name: string): string | null {
    const id = FILE_NAME.exec(name)?.[1];
    return id && UUID.test(id) ? id : null;
  }

  /**
   * The export's file opened for reading, or null when it is not there (ENOENT, ENOTDIR). Any
   * other error (too many open files, no permission, an I/O error) is thrown: it says nothing
   * about the file, so nothing is decided on it (review round 2 of #58, should-fix 2).
   */
  async openExisting(tenantId: string, exportId: string): Promise<FileHandle | null> {
    try {
      return await this.opener(this.filePath(tenantId, exportId), 'r');
    } catch (error) {
      if (NOT_THERE.has((error as NodeJS.ErrnoException).code ?? '')) return null;
      throw error;
    }
  }

  /** Free bytes on the export volume (for an unprivileged user). */
  async freeBytes(): Promise<number> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const s = await statfs(this.dir);
    return Number(s.bavail) * Number(s.bsize);
  }

  async prepare(tenantId: string): Promise<void> {
    await mkdir(this.folder(tenantId), { recursive: true, mode: 0o700 });
  }

  /** The export's file and every part file of it. */
  async remove(tenantId: string, exportId: string): Promise<void> {
    await rm(this.filePath(tenantId, exportId), { force: true });
    let names: string[] = [];
    try {
      names = await readdir(this.folder(tenantId));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const name of names) {
      if (name.startsWith(`${exportId}.jxe.`) && this.exportIdOf(name) === exportId) {
        await rm(path.join(this.folder(tenantId), name), { force: true });
      }
    }
  }

  /** The institutes that have a folder here (the daily sweep visits only those). */
  async institutes(): Promise<string[]> {
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      return entries.filter((e) => e.isDirectory() && UUID.test(e.name)).map((e) => e.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** The export ids with a file (or a partial one) in an institute's folder. */
  async exportsOf(tenantId: string): Promise<string[]> {
    try {
      const names = await readdir(this.folder(tenantId));
      const ids = names.map((n) => this.exportIdOf(n)).filter((id): id is string => !!id);
      return [...new Set(ids)];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
