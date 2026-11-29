import { mkdir, readdir, rm, statfs } from 'node:fs/promises';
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
/**
 * The institutes with an export QUEUED or RUNNING (a Redis set, added before the row is stored):
 * the daily sweep visits them besides the folders on the volume, so a lost job is queued again.
 */
export const EXPORT_OPEN_TENANTS_KEY = 'exports:open-tenants';

export interface ExportJobData {
  tenantId: string;
  exportId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Where export files live (EXPORT_DIR; production: the export volume, never in the backups):
 * `<dir>/<institute id>/<export id>.jxe`, written as `.part` until complete. Folders 0700,
 * files 0600. The names are ids we made, checked before any path is built.
 */
@Injectable()
export class ExportFiles {
  readonly dir: string;
  readonly keys: ExportKeys;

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

  partPath(tenantId: string, exportId: string): string {
    return `${this.filePath(tenantId, exportId)}.part`;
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

  async remove(tenantId: string, exportId: string): Promise<void> {
    await rm(this.filePath(tenantId, exportId), { force: true });
    await rm(this.partPath(tenantId, exportId), { force: true });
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
      const ids = names
        .map((n) => /^([0-9a-f-]{36})\.jxe(\.part)?$/.exec(n)?.[1])
        .filter((id): id is string => !!id && UUID.test(id));
      return [...new Set(ids)];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}
