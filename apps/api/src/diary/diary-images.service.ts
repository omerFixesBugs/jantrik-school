import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { DiaryEntry, Role } from '@jantrik/db';
import {
  DIARY_MAX_IMAGES,
  DIARY_STORAGE_SHARE,
  type DiaryEntryResponse,
  type DiaryImageCopyResponse,
  type DiaryImageExpect,
  type IsoDate,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { ImageUploads, type UploadedImage } from '../files/files.module.js';
import { Db } from '../tenancy/db.service.js';
import { RequestTransaction } from '../tenancy/request-transaction.service.js';
import { DiaryService } from './diary.service.js';

/** The diary's staff roles, checked again inside an upload's own transactions. */
export const DIARY_STAFF_ROLES = ['OWNER', 'ADMIN', 'TEACHER'] as const satisfies readonly Role[];

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * Photos on diary entries (diary item 11, DI-1, docs/diary.md → Photos): at most 3 per entry
 * (HW-8), changed by the entry's writers under the text's rules (DiaryService.lockForPhotos).
 * Replacing or removing one deletes its file in the same transaction; diary photos may use at most
 * half of the institute's file total (413 DIARY_STORAGE_FULL, HW-10). "Also post to" copies an
 * entry's photos to its copies in the class's other sections on the server, so a phone uploads
 * each photo once.
 */
@Injectable()
export class DiaryImagesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly diary: DiaryService,
    private readonly audit: AuditService,
    private readonly uploads: ImageUploads,
    private readonly transaction: RequestTransaction,
    @Inject(FILE_STORE) private readonly files: FileStore,
  ) {}

  /**
   * PUT /diary/entries/:id/images/:position, an @OwnTransaction route (docs/files.md): a short
   * transaction refuses a wrong entry or a lost right before anything is decoded; the image is
   * then re-encoded holding no database connection; one short transaction stores it, replacing
   * the photo at that position. The same photo again (a retry) changes nothing; `expect` refuses
   * a position that holds something else (409 POSITION_TAKEN).
   */
  async put(
    entryId: string,
    position: number,
    upload: UploadedImage | undefined,
    expect?: DiaryImageExpect,
  ): Promise<DiaryEntryResponse> {
    assertPosition(position);
    await this.transaction.run(() => this.diary.lockForPhotos([entryId], 'add'), {
      roles: DIARY_STAFF_ROLES,
    });
    const image = await this.uploads.prepare('DIARY_IMAGE', upload);
    const hash = sha256(image.bytes);
    return this.transaction.run(
      async () => {
        const { entries, caller, today } = await this.diary.lockForPhotos([entryId], 'add');
        const entry = entries.get(entryId)!;
        await this.files.lock();
        const current = await this.db.tx.diaryEntryImage.findFirst({
          where: { entryId, position },
          select: { id: true, fileId: true },
        });
        const old = current ? await this.files.meta(current.fileId) : null;
        if (old && old.sha256 === hash) return this.diary.entryAnswer(entry, today, true);
        await this.assertExpected(current, expect, entry, today);
        await this.assertShare(image.bytes.length - (old?.sizeBytes ?? 0));
        const stored = await this.uploads.store(image, current?.fileId ?? null);
        if (current) await this.removeRow(current);
        await this.db.tx.diaryEntryImage.create({
          data: {
            tenantId: this.context.requireTenantId(),
            entryId,
            position,
            fileId: stored.id,
            addedById: caller.userId,
          },
          select: { id: true },
        });
        await this.audit.record({
          entity: 'diary_entry',
          entityId: entryId,
          action: 'UPDATE',
          oldValues: current ? { image: { position, fileId: current.fileId } } : undefined,
          newValues: { image: { position, fileId: stored.id, sizeBytes: stored.sizeBytes } },
        });
        return this.diary.entryAnswer(entry, today, false);
      },
      { roles: DIARY_STAFF_ROLES },
    );
  }

  /**
   * DELETE /diary/entries/:id/images/:position: also on a withdrawn entry. A second one changes
   * nothing; `expect` refuses a photo that changed meanwhile (409 POSITION_TAKEN).
   */
  async remove(
    entryId: string,
    position: number,
    expect?: DiaryImageExpect,
  ): Promise<DiaryEntryResponse> {
    assertPosition(position);
    const { entries, today } = await this.diary.lockForPhotos([entryId], 'remove');
    const entry = entries.get(entryId)!;
    await this.files.lock();
    const current = await this.db.tx.diaryEntryImage.findFirst({
      where: { entryId, position },
      select: { id: true, fileId: true },
    });
    if (!current) return this.diary.entryAnswer(entry, today, true);
    await this.assertExpected(current, expect, entry, today);
    await this.removeRow(current);
    await this.audit.record({
      entity: 'diary_entry',
      entityId: entryId,
      action: 'UPDATE',
      oldValues: { image: { position, fileId: current.fileId } },
      newValues: { image: null, position },
    });
    return this.diary.entryAnswer(entry, today, false);
  }

  /**
   * POST /diary/entries/:id/images/copy: after "also post to", the entry's photos onto its copies
   * (the same day, subject, kind and text in other sections of the class), which the caller
   * writes: an entry someone wrote differently there keeps its own photos.
   * Each copy ends with the same photos at the same positions (one it already has is kept); each
   * is its own file, so removing a photo from one section never touches another.
   */
  async copy(sourceId: string, entryIds: readonly string[]): Promise<DiaryImageCopyResponse> {
    if (entryIds.includes(sourceId)) {
      throw apiError(422, 'NOT_A_COPY', 'Choose the other sections’ entries');
    }
    const { entries, caller, today } = await this.diary.lockForPhotos(
      [sourceId, ...entryIds],
      'add',
    );
    const source = entries.get(sourceId)!;
    const targets = entryIds.map((id) => entries.get(id)!);
    for (const t of targets) {
      if (!isCopyOf(t, source)) {
        throw apiError(
          422,
          'NOT_A_COPY',
          'Photos are copied to the same day’s entry of another section',
          {
            entryId: t.id,
          },
        );
      }
    }
    await this.files.lock();
    const tx = this.db.tx;
    const all = await tx.diaryEntryImage.findMany({
      where: { entryId: { in: [sourceId, ...entryIds] } },
      select: { id: true, entryId: true, position: true, fileId: true },
    });
    const metas = new Map(
      (await this.files.metaMany(all.map((i) => i.fileId))).map((m) => [m.id, m]),
    );
    const at = (entryId: string, position: number) =>
      all.find((i) => i.entryId === entryId && i.position === position) ?? null;

    // What changes, and the diary's share checked once for all of it.
    const plan: {
      target: DiaryEntry;
      position: number;
      from: string | null;
      old: (typeof all)[number] | null;
    }[] = [];
    let growth = 0;
    for (const target of targets) {
      for (let position = 1; position <= DIARY_MAX_IMAGES; position++) {
        const from = at(sourceId, position);
        const old = at(target.id, position);
        const fromMeta = from ? metas.get(from.fileId) : undefined;
        const oldMeta = old ? metas.get(old.fileId) : undefined;
        if (!from && !old) continue;
        if (fromMeta && oldMeta && fromMeta.sha256 === oldMeta.sha256) continue;
        growth += (fromMeta?.sizeBytes ?? 0) - (oldMeta?.sizeBytes ?? 0);
        plan.push({ target, position, from: from?.fileId ?? null, old });
      }
    }
    await this.assertShare(growth);

    const tenantId = this.context.requireTenantId();
    const changed = new Map<
      string,
      { position: number; oldFileId: string | null; newFileId: string | null }[]
    >();
    // Each source photo read once, however many sections it goes to.
    const sources = new Map<string, Awaited<ReturnType<FileStore['get']>>>();
    for (const step of plan) {
      let newFileId: string | null = null;
      if (step.from) {
        if (!sources.has(step.from)) sources.set(step.from, await this.files.get(step.from));
        const file = sources.get(step.from);
        if (!file) throw apiError(409, 'BUSY', 'A photo changed meanwhile; try again');
        const stored = await this.files.put(
          {
            kind: 'DIARY_IMAGE',
            mime: file.mime,
            bytes: file.bytes,
            width: file.width,
            height: file.height,
          },
          { replaces: step.old?.fileId ?? null },
        );
        newFileId = stored.id;
        if (step.old) await this.removeRow(step.old);
        await tx.diaryEntryImage.create({
          data: {
            tenantId,
            entryId: step.target.id,
            position: step.position,
            fileId: stored.id,
            addedById: caller.userId,
          },
          select: { id: true },
        });
      } else if (step.old) {
        await this.removeRow(step.old);
      }
      changed.set(step.target.id, [
        ...(changed.get(step.target.id) ?? []),
        { position: step.position, oldFileId: step.old?.fileId ?? null, newFileId },
      ]);
    }
    for (const [entryId, images] of changed) {
      await this.audit.record({
        entity: 'diary_entry',
        entityId: entryId,
        action: 'UPDATE',
        newValues: { imagesCopiedFrom: sourceId, images },
      });
    }
    return { today, entries: await this.diary.entryViews(targets) };
  }

  /** The file of the photo at a position (null: none), for the entity routes. */
  async fileId(entryId: string, position: number): Promise<string | null> {
    assertPosition(position);
    const row = await this.db.tx.diaryEntryImage.findFirst({
      where: { entryId, position },
      select: { fileId: true },
    });
    return row?.fileId ?? null;
  }

  /** `expect` against what the position holds now; 409 with the entry as it is now otherwise. */
  private async assertExpected(
    current: { fileId: string } | null,
    expect: DiaryImageExpect,
    entry: DiaryEntry,
    today: IsoDate,
  ): Promise<void> {
    if (expect === undefined) return;
    if (expect === 'empty' ? current === null : current?.fileId === expect) return;
    const { entry: now } = await this.diary.entryAnswer(entry, today, true);
    throw apiError(409, 'POSITION_TAKEN', 'These photos changed meanwhile', { entry: now });
  }

  /** The row first (nothing may point at a file being deleted), then its file. */
  private async removeRow(row: { id: string; fileId: string }): Promise<void> {
    await this.db.tx.diaryEntryImage.delete({ where: { id: row.id }, select: { id: true } });
    await this.files.delete(row.fileId);
  }

  /** HW-10: diary photos stay within their share of the institute's file total. */
  private async assertShare(growth: number): Promise<void> {
    if (growth <= 0) return;
    const { capBytes } = await this.files.usage();
    const share = Math.floor(capBytes * DIARY_STORAGE_SHARE);
    const used = await this.files.kindBytes('DIARY_IMAGE');
    if (used + growth > share) {
      throw apiError(
        413,
        'DIARY_STORAGE_FULL',
        'The diary’s share of the storage for images is full',
        {
          bytesUsed: used,
          capBytes: share,
        },
      );
    }
  }
}

function assertPosition(position: number): void {
  if (!Number.isInteger(position) || position < 1 || position > DIARY_MAX_IMAGES) {
    throw apiError(404, 'NOT_FOUND', `A photo's position is 1 to ${DIARY_MAX_IMAGES}`);
  }
}

/**
 * The same day's entry of the same subject (or general note), kind and text, in another section of
 * the class: what "also post to" wrote there.
 */
const isCopyOf = (t: DiaryEntry, source: DiaryEntry) =>
  t.sectionId !== source.sectionId &&
  t.body === source.body &&
  t.classLevelId === source.classLevelId &&
  t.entryDate.getTime() === source.entryDate.getTime() &&
  t.subjectId === source.subjectId &&
  t.kind === source.kind;
