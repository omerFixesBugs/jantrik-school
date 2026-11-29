import { mkdir, readdir, rm } from 'node:fs/promises';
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
/** A QUEUED or RUNNING export older than this was lost (a crash, a lost job): it fails as STALE. */
export const EXPORT_STALE_MS = 6 * 3600_000;
/** Exports a day per institute, failed ones included (only one may succeed, decision X-C). */
export const EXPORT_TRIES_PER_DAY = 3;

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
