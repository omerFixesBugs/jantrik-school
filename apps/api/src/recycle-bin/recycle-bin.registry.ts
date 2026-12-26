import { Injectable, InternalServerErrorException } from '@nestjs/common';
import type {
  RecycleBinKind,
  RecycleBinPreviewBody,
  RecycleBinRollLeftOut,
  RecycleBinSummary,
} from '@jantrik/shared';
import type { BinSnapshot } from './bin-rows.js';

/** What a module's delete hands the bin, in its transaction, before its delete (P2-7a.1). */
export interface BinItemDraft {
  kind: RecycleBinKind;
  entityId: string;
  label: string;
  summary: RecycleBinSummary;
  snapshot: BinSnapshot;
  /** Stored files the item keeps until its purge (a question's picture, P2-7a.6). */
  heldFileIds: string[];
}

/** An item as the bin read it, for its kind's adapter. */
export interface LoadedBinItem {
  id: string;
  kind: RecycleBinKind;
  entityId: string;
  label: string;
  summary: RecycleBinSummary;
  snapshot: BinSnapshot;
  heldFileIds: string[];
}

/**
 * Who restores: OWNER/ADMIN (`isAdmin`), or a teacher restoring an item they deleted themselves
 * (the owner's decision of 20 Dec 2026, 7a), of a kind teachers restore (RECYCLE_BIN_TEACHER_KINDS).
 */
export interface BinCaller {
  userId: string;
  isAdmin: boolean;
}

/**
 * What the restore's request asks besides the item: `overrideCapacity`, a student restored into a
 * full section anyway (the owner's decision of 22 Dec 2026, 7a; OWNER/ADMIN only).
 */
export interface BinRestoreOptions {
  overrideCapacity: boolean;
}

/**
 * What a restore could not bring back, said in its answer: a student's rolls taken since, and the
 * current year they have no class in.
 */
export interface BinRestoreNote {
  rollsLeftOut: RecycleBinRollLeftOut[];
  notEnrolledIn: string | null;
}

/**
 * A kind's own code, in the module that owns its tables (rule 4: the bin never reads them). Each
 * runs in the request's transaction, under the item's row lock.
 */
export interface RecycleBinAdapter {
  readonly kind: RecycleBinKind;
  /**
   * Writes the rows back (restoreTable, parents first) after checking what they point at, so a
   * refusal names it; audits the entity's own CREATE with `restoredFrom` (P2-7a.3). A teacher
   * (`caller.isAdmin` false) is held to the module's own rule for a teacher's create or edit of
   * that work today (403 with its code, e.g. NOT_ASSIGNED). A kind that keeps no rows (a
   * deactivated student) undoes what its delete changed instead, and may say what it left out.
   */
  restore(
    item: LoadedBinItem,
    caller: BinCaller,
    options: BinRestoreOptions,
  ): Promise<BinRestoreNote | void>;
  /**
   * Counts and first lines from the snapshot (never raw rows). A teacher reads it only under the
   * same rule as the restore's (review round 3 of #168: 403 NOT_ASSIGNED for a subject they no
   * longer teach), and never learns of another person's item.
   */
  preview(item: LoadedBinItem, caller: BinCaller): Promise<RecycleBinPreviewBody>;
}

/** The adapters, one per kind, registered by their modules at start-up. */
@Injectable()
export class RecycleBinRegistry {
  private readonly adapters = new Map<RecycleBinKind, RecycleBinAdapter>();

  register(adapter: RecycleBinAdapter): void {
    if (this.adapters.has(adapter.kind)) {
      throw new Error(`A recycle bin adapter for ${adapter.kind} is registered already`);
    }
    this.adapters.set(adapter.kind, adapter);
  }

  get(kind: RecycleBinKind): RecycleBinAdapter {
    const adapter = this.adapters.get(kind);
    if (!adapter) throw new InternalServerErrorException(`No recycle bin adapter for ${kind}`);
    return adapter;
  }
}
