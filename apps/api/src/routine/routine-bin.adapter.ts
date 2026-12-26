import { Injectable, InternalServerErrorException, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '@jantrik/db';
import { dateFromDb, dateToDb, todayAt, type RecycleBinPreviewBody } from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { parentGone, restoreTable, restoreTaken, snapshotTable } from '../recycle-bin/bin-rows.js';
import {
  RecycleBinRegistry,
  type LoadedBinItem,
  type RecycleBinAdapter,
} from '../recycle-bin/recycle-bin.registry.js';
import { RecycleBinService } from '../recycle-bin/recycle-bin.service.js';
import { Db } from '../tenancy/db.service.js';

/** The rows of a routine version's snapshot as `to_jsonb` keeps them (the columns a restore checks). */
interface VersionRow {
  id: string;
  academic_year_id: string;
  valid_from: string;
  note: string | null;
}
interface PeriodRow {
  kind: 'CLASS' | 'BREAK';
  label: string | null;
  shift_id: string | null;
  start_time: string;
  end_time: string;
}
interface EntryRow {
  section_id: string;
  class_level_id: string;
  subject_id: string | null;
  room_id: string | null;
}

/** "08:00:00" (a `time` in JSON) as the routine shows it: "08:00". */
const hhmm = (time: string) => time.slice(0, 5);

/**
 * The class routine's kind of the recycle bin (phase 2 item 7a, P2-7a.1): a version deleted before
 * it came into force (RT-2), kept 30 days with its bell and cells; restored only while its start
 * day is still ahead (P2-7a.3: it would otherwise rewrite days already past).
 */
@Injectable()
export class RoutineBinAdapter implements RecycleBinAdapter, OnModuleInit {
  readonly kind = 'ROUTINE_VERSION' as const;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly registry: RecycleBinRegistry,
    private readonly bin: RecycleBinService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  /** Keeps the version (its row locked by the caller), its bell and its cells; the item's id. */
  async keep(versionId: string): Promise<string> {
    const tx = this.db.tx;
    const version = await tx.routineVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: {
        academicYearId: true,
        validFrom: true,
        note: true,
        academicYear: { select: { name: true } },
      },
    });
    const of = Prisma.sql`version_id = ${versionId}::uuid`;
    const tables = [
      await snapshotTable(tx, 'routine_versions', Prisma.sql`id = ${versionId}::uuid`),
      await snapshotTable(tx, 'routine_periods', of),
      await snapshotTable(tx, 'routine_entries', of),
    ];
    const validFrom = dateFromDb(version.validFrom);
    return this.bin.put({
      kind: 'ROUTINE_VERSION',
      entityId: versionId,
      // ASCII digits: the screen shows the date from the summary in the reader's digits.
      label: validFrom,
      summary: {
        kind: 'ROUTINE_VERSION',
        academicYearId: version.academicYearId,
        year: version.academicYear.name,
        validFrom,
        note: version.note,
        periods: tables[1]!.rows.length,
        cells: tables[2]!.rows.length,
      },
      snapshot: { tables },
      heldFileIds: [],
    });
  }

  /**
   * Back with its bell and cells while its start day is ahead (409 RESTORE_TOO_LATE) and in its
   * year (409 OUTSIDE_YEAR), no other version of its year starts that day (409 RESTORE_TAKEN), and
   * its year, shifts, sections, subjects and rooms are still there (409 RESTORE_PARENT_GONE). Its cells keep their slots: the
   * periods come back under their own ids, so no other version's cell can clash with them.
   */
  async restore(item: LoadedBinItem): Promise<void> {
    const tx = this.db.tx;
    const v = this.version(item);
    const { timezone } = await tx.tenant.findFirstOrThrow({ select: { timezone: true } });
    if (v.valid_from <= todayAt(timezone, this.clock.now())) {
      throw apiError(
        409,
        'RESTORE_TOO_LATE',
        'Its start day has come: it would rewrite days past',
        {
          validFrom: v.valid_from,
        },
      );
    }
    if (await tx.routineVersion.findUnique({ where: { id: v.id }, select: { id: true } })) {
      throw restoreTaken('id');
    }
    const year = await tx.academicYear.findUnique({
      where: { id: v.academic_year_id },
      select: { startDate: true, endDate: true },
    });
    if (!year) throw parentGone('academicYear');
    // The create's rule (routine-setup.service.ts): its day in its year, whose dates may have been
    // edited since the delete (review round 1 of #168, S4). 409: it was valid when made.
    if (v.valid_from < dateFromDb(year.startDate) || v.valid_from > dateFromDb(year.endDate)) {
      throw apiError(409, 'OUTSIDE_YEAR', 'Its date is no longer in its academic year', {
        validFrom: v.valid_from,
        startDate: dateFromDb(year.startDate),
        endDate: dateFromDb(year.endDate),
      });
    }
    const same = await tx.routineVersion.findFirst({
      where: { academicYearId: v.academic_year_id, validFrom: dateToDb(v.valid_from) },
      select: { id: true },
    });
    if (same) throw restoreTaken('validFrom', { validFrom: v.valid_from });
    const periods = (item.snapshot.tables[1]?.rows ?? []) as unknown as PeriodRow[];
    const entries = (item.snapshot.tables[2]?.rows ?? []) as unknown as EntryRow[];
    await this.assertAll(
      'shift',
      periods.flatMap((p) => (p.shift_id ? [p.shift_id] : [])),
      (ids) => tx.shift.count({ where: { id: { in: ids } } }),
    );
    await this.assertAll(
      'section',
      entries.map((e) => e.section_id),
      (ids) => tx.section.count({ where: { id: { in: ids } } }),
    );
    await this.assertAll(
      'subject',
      entries.flatMap((e) => (e.subject_id ? [e.subject_id] : [])),
      (ids) => tx.subject.count({ where: { id: { in: ids } } }),
    );
    await this.assertAll(
      'room',
      entries.flatMap((e) => (e.room_id ? [e.room_id] : [])),
      (ids) => tx.classRoom.count({ where: { id: { in: ids } } }),
    );
    for (const table of item.snapshot.tables) await restoreTable(tx, table);
    await this.audit.record({
      entity: 'routine_version',
      entityId: v.id,
      action: 'CREATE',
      newValues: {
        academicYearId: v.academic_year_id,
        validFrom: v.valid_from,
        note: v.note,
        periods: periods.length,
        cells: entries.length,
        restoredFrom: item.id,
      },
    });
  }

  async preview(item: LoadedBinItem): Promise<RecycleBinPreviewBody> {
    this.version(item);
    const periods = (item.snapshot.tables[1]?.rows ?? []) as unknown as PeriodRow[];
    const entries = (item.snapshot.tables[2]?.rows ?? []) as unknown as EntryRow[];
    return {
      kind: 'ROUTINE_VERSION',
      periods: [...periods]
        .sort((a, b) => a.start_time.localeCompare(b.start_time))
        .map((p) => ({
          kind: p.kind,
          label: p.label,
          startTime: hhmm(p.start_time),
          endTime: hhmm(p.end_time),
        })),
      sections: new Set(entries.map((e) => e.section_id)).size,
    };
  }

  /** Every id still there (409 RESTORE_PARENT_GONE naming the kind and how many are gone). */
  private async assertAll(
    parent: string,
    ids: string[],
    count: (ids: string[]) => Promise<number>,
  ): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const found = await count(unique);
    if (found < unique.length) throw parentGone(parent, { missing: unique.length - found });
  }

  private version(item: LoadedBinItem): VersionRow {
    const rows = item.snapshot.tables[0]?.rows ?? [];
    const v = rows[0] as unknown as VersionRow | undefined;
    if (rows.length !== 1 || !v || v.id !== item.entityId) {
      throw new InternalServerErrorException('A routine item without its version');
    }
    return v;
  }
}
