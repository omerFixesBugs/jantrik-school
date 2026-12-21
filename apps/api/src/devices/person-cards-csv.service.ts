import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { parse as parseCsv } from 'csv-parse/sync';
import {
  CARD_IMPORT_MAX_ROWS,
  checkCardImport,
  formatCardNo,
  importStudentCode,
  localDateOf,
  personCardsCsvColumns,
  readCardCsvHeader,
  toCsv,
  type CardImportLine,
  type CardImportLookup,
  type CardImportResult,
  type DevicePersonRef,
  type KioskCardFormat,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../attendance/attendance-settings.service.js';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { ROLE_LABELS, localPhone } from './device-people-csv.service.js';
import {
  DevicePeopleRoster,
  holderKey,
  isUniqueViolation,
  personColumns,
  personKey,
  staffPersonRef,
  studentRef,
  type Roster,
} from './device-people-roster.js';
import { DevicePeopleService } from './device-people.service.js';
import {
  CARD_SELECT,
  PERSON_CARDS_BATCH,
  cardHolder,
  cardKey,
  cardTaken,
  type CardRow,
} from './person-cards.service.js';

/**
 * The cards CSV (phase 2 item 9b-1, P2-9.5 (2), P2-9.16): everyone with their active cards, and the
 * upload that adds cards from such a file (a preview, then the apply).
 */
@Injectable()
export class PersonCardsCsvService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly roster: DevicePeopleRoster,
    private readonly people: DevicePeopleService,
  ) {}

  /**
   * The device-ID roster (this year's active students by class, section and roll, then active
   * staff), then other students (not deleted) holding an active card: a row per active card, or
   * one row with an empty `card_no` for someone without one, so the file can be filled in and
   * uploaded. Card numbers as the institute's readers type them (`formatCardNo`), under a column
   * named by the format (`card_no` or `card_no_hex`), so the file uploads unchanged, and not at
   * all once the format has changed. Deleted students and former staff are left out: they hold no new card, and
   * the cards page lists their active ones to end. The header is the upload format in both
   * languages; names, classes and roles follow `locale`; numbers, codes and phones are ASCII.
   */
  async exportCsv(locale: 'bn' | 'en'): Promise<{ filename: string; csv: string }> {
    const tx = this.db.tx;
    const { timezone, settings } = await this.settings.load();
    const format = settings.kioskCardFormat;
    const r = await this.roster.load();
    const cards = await tx.personCard.findMany({
      where: { endedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: CARD_SELECT,
    });
    const byKey = new Map<string, CardRow[]>();
    for (const c of cards) {
      const key = cardKey(c);
      byKey.set(key, [...(byKey.get(key) ?? []), c]);
    }
    const bn = locale === 'bn';
    const rows: string[][] = [personCardsCsvColumns(format)];
    /** One row per card, or one empty row; `person` holds the other columns. */
    const push = (key: string, person: string[]) => {
      const mine = byKey.get(key) ?? [];
      byKey.delete(key);
      if (mine.length === 0) rows.push(withCard(person, '', ''));
      for (const c of mine) {
        rows.push(
          withCard(person, formatCardNo(c.cardNo, format), localDateOf(c.createdAt, timezone)),
        );
      }
    };
    for (const s of r.students) {
      push(s.key, [
        s.studentCode,
        '',
        (bn ? (s.nameBn ?? s.nameEn) : (s.nameEn ?? s.nameBn)) ?? '',
        bn ? s.classLevel.nameBn : s.classLevel.nameEn,
        s.section?.name ?? '',
        '',
      ]);
    }
    for (const s of r.staff) {
      push(s.key, [
        '',
        localPhone(s.phone),
        bn ? (s.nameBn ?? s.name) : s.name,
        '',
        '',
        s.roles.map((role) => ROLE_LABELS[locale][role]).join('; '),
      ]);
    }
    // Students outside the roster (not active, or not enrolled this year). Staff holders not on
    // the roster have left the staff: left out, as are deleted students.
    for (const [key, mine] of [...byKey]) {
      const student = mine[0]!.student;
      if (!student || student.deletedAt !== null) continue;
      const enrolment = student.enrolments[0];
      push(key, [
        student.studentCode,
        '',
        (bn ? (student.nameBn ?? student.nameEn) : (student.nameEn ?? student.nameBn)) ?? '',
        enrolment ? (bn ? enrolment.classLevel.nameBn : enrolment.classLevel.nameEn) : '',
        enrolment?.section?.name ?? '',
        '',
      ]);
    }
    return { filename: 'cards.csv', csv: toCsv(rows) };
  }

  /**
   * A CSV of `student_code` or `staff_phone` with the card column of the institute's format
   * (`card_no`, or `card_no_hex` under HEX; the other one is 422 CARD_FORMAT_MISMATCH) per row.
   * The preview writes nothing.
   * The apply takes the device-people lock, checks the file again against the database as it is
   * now, and writes only the OK rows: their cards, default device IDs for people without one
   * (sent to the active devices), audited as one batch.
   */
  async importCsv(
    file: { buffer: Buffer; originalname: string } | undefined,
    apply: boolean,
  ): Promise<CardImportResult> {
    if (!file) throw apiError(422, 'FILE_MISSING', 'Choose a file');
    const format = (await this.settings.load()).settings.kioskCardFormat;
    const lines = readCardCsv(file.buffer, file.originalname, format);
    if (apply) await this.roster.lock();
    const { lookup, refs } = await this.lookup();
    const checks = checkCardImport(lines, lookup, format);
    const counts = { ok: 0, unchanged: 0, error: 0 };
    for (const c of checks) {
      if (c.status === 'OK') counts.ok += 1;
      else if (c.status === 'UNCHANGED') counts.unchanged += 1;
      else counts.error += 1;
    }
    const result: CardImportResult = {
      applied: apply,
      rows: checks.map((c) => ({
        row: c.row,
        person: c.key === null ? null : refs.get(c.key)!,
        cardNo: c.cardNo,
        status: c.status,
        ...(c.error ? { error: c.error } : {}),
        ...(c.holder ? { holder: refs.get(c.holder)! } : {}),
        ...(c.newDeviceId ? { newDeviceId: c.newDeviceId } : {}),
      })),
      counts,
      deviceIdsGiven: 0,
      queued: 0,
    };
    const ok = checks.filter((c) => c.status === 'OK');
    if (!apply || ok.length === 0) return result;

    const me = this.context.requirePrincipal();
    try {
      await this.db.tx.personCard.createMany({
        data: ok.map((c) => ({
          tenantId: me.tenantId!,
          ...personColumns(c.key!),
          cardNo: c.cardNo!,
          createdById: me.userId,
        })),
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw cardTaken(null);
      throw error;
    }
    const given = new Map<string, string>();
    for (const c of ok) if (c.newDeviceId) given.set(c.key!, c.newDeviceId);
    result.queued = await this.people.giveDefaults(
      [...given].map(([key, deviceUserId]) => ({ key, deviceUserId })),
    );
    result.deviceIdsGiven = given.size;
    await this.audit.record({
      entity: PERSON_CARDS_BATCH,
      entityId: randomUUID(),
      action: 'CREATE',
      newValues: {
        source: 'IMPORT',
        cards: ok.map((c) => ({ ...personColumns(c.key!), cardNo: c.cardNo })),
        deviceIdsGiven: given.size,
      },
    });
    return result;
  }

  /**
   * Who a file can name: students not deleted (by code, any case) and staff with an active staff
   * role and a profile (by phone), as adding one card allows. A code or phone two people share
   * names nobody. Also the active cards, who has a device ID and the defaults the others get.
   */
  private async lookup(): Promise<{
    lookup: CardImportLookup;
    refs: Map<string, DevicePersonRef>;
  }> {
    const tx = this.db.tx;
    const refs = new Map<string, DevicePersonRef>();
    const students = new Map<string, string | null>();
    for (const s of await tx.student.findMany({
      where: { deletedAt: null },
      select: { id: true, nameBn: true, nameEn: true, studentCode: true },
    })) {
      const key = personKey('STUDENT', s.id);
      refs.set(key, studentRef(s));
      const code = importStudentCode(s.studentCode);
      students.set(code, students.has(code) ? null : key);
    }
    const roles = await this.roster.activeStaffRoles();
    const staff = new Map<string, string | null>();
    for (const p of await tx.staffProfile.findMany({
      where: { userId: { in: [...roles.keys()] } },
      select: { userId: true, name: true, nameBn: true, phone: true },
    })) {
      const key = personKey('STAFF', p.userId);
      refs.set(key, staffPersonRef(p.userId, p));
      staff.set(p.phone, staff.has(p.phone) ? null : key);
    }
    const active = new Map<string, string>();
    const activeCount = new Map<string, number>();
    for (const c of await tx.personCard.findMany({
      where: { endedAt: null },
      select: CARD_SELECT,
    })) {
      const key = cardKey(c);
      if (!refs.has(key)) refs.set(key, cardHolder(c));
      active.set(c.cardNo, key);
      activeCount.set(key, (activeCount.get(key) ?? 0) + 1);
    }
    const r: Roster = await this.roster.load();
    const named = (m: Map<string, string | null>) =>
      new Map([...m].flatMap(([k, v]) => (v === null ? [] : [[k, v] as const])));
    return {
      lookup: {
        students: named(students),
        staff: named(staff),
        active,
        activeCount,
        hasDeviceId: new Set([...r.holders.values()].map(holderKey)),
        defaults: r.suggested,
        inRoster: new Set([...r.students, ...r.staff].map((p) => p.key)),
      },
      refs,
    };
  }
}

/** The person's columns with the card's in their places (student_code, staff_phone, card_no…). */
function withCard(person: string[], cardNo: string, since: string): string[] {
  const [code, phone, name, cls, section, role] = person;
  return [code!, phone!, cardNo, name!, cls!, section!, role!, since];
}

/**
 * The uploaded file → its data rows. CSV only (the interceptor refuses more than 1 MB), a header
 * row naming the columns (`readCardCsvHeader`: any order and case, others ignored, the card column
 * of `format`), at most CARD_IMPORT_MAX_ROWS data rows. Blank rows are skipped but counted, so row
 * numbers match the spreadsheet's. (The same reading as the device-ID CSV's.)
 */
function readCardCsv(buffer: Buffer, fileName: string, format: KioskCardFormat): CardImportLine[] {
  if (buffer.length === 0) throw apiError(422, 'FILE_EMPTY', 'The file is empty');
  const isZip = buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  if (!fileName.toLowerCase().endsWith('.csv') || isZip) {
    throw apiError(422, 'FILE_TYPE', 'Upload a .csv file');
  }
  let grid: string[][];
  try {
    grid = parseCsv(buffer.toString('utf8'), { bom: true, relax_column_count: true }) as string[][];
  } catch {
    throw apiError(422, 'FILE_INVALID', 'Could not read the CSV file');
  }
  const blank = (r: string[]) => r.every((c) => c.trim() === '');
  const at = grid.findIndex((r) => !blank(r));
  if (at < 0) throw apiError(422, 'FILE_EMPTY', 'No rows in the file');
  const header = readCardCsvHeader(grid[at]!, format);
  if (!header.ok && header.code === 'CARD_FORMAT_MISMATCH') {
    throw apiError(
      422,
      'CARD_FORMAT_MISMATCH',
      `This file's card numbers are ${header.fileFormat === 'HEX' ? 'hexadecimal' : 'decimal'}; the readers here now type ${format === 'HEX' ? 'hexadecimal' : 'decimal'}: download a new file`,
      { fileFormat: header.fileFormat, format },
    );
  }
  if (!header.ok) {
    throw apiError(
      422,
      'MISSING_COLUMNS',
      `The header needs ${header.column} and student_code or staff_phone`,
      { column: header.column, missing: header.missing },
    );
  }
  const { studentCode: code, staffPhone: phone, cardNo: card } = header;
  const cell = (r: string[], i: number) => (i < 0 ? '' : (r[i] ?? ''));
  const lines: CardImportLine[] = [];
  for (let i = at + 1; i < grid.length; i += 1) {
    const r = grid[i]!;
    if (blank(r)) continue;
    lines.push({
      row: i + 1,
      studentCode: cell(r, code),
      staffPhone: cell(r, phone),
      cardNo: cell(r, card),
    });
  }
  if (lines.length === 0) throw apiError(422, 'NO_DATA_ROWS', 'Only a header row');
  if (lines.length > CARD_IMPORT_MAX_ROWS) {
    throw apiError(422, 'TOO_MANY_ROWS', `At most ${CARD_IMPORT_MAX_ROWS} rows`, {
      max: CARD_IMPORT_MAX_ROWS,
      rows: lines.length,
    });
  }
  return lines;
}
