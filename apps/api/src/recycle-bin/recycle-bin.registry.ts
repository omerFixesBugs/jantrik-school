import { Injectable, InternalServerErrorException } from '@nestjs/common';
import type {
  RecycleBinKind,
  RecycleBinPreviewBody,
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
 * A kind's own code, in the module that owns its tables (rule 4: the bin never reads them). Each
 * runs in the request's transaction, under the item's row lock.
 */
export interface RecycleBinAdapter {
  readonly kind: RecycleBinKind;
  /**
   * Writes the rows back (restoreTable, parents first) after checking what they point at, so a
   * refusal names it; audits the entity's own CREATE with `restoredFrom` (P2-7a.3).
   */
  restore(item: LoadedBinItem): Promise<void>;
  /** Counts and first lines from the snapshot (never raw rows). */
  preview(item: LoadedBinItem): Promise<RecycleBinPreviewBody>;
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
