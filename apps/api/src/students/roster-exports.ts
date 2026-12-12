import {
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  BANBEIS_HEADERS,
  ROSTER_COLUMNS,
  ROSTER_EXPORT_KINDS,
  ROSTER_HEADERS,
  ROSTER_README_LINES,
  dateFromDb,
  dateToDb,
  isGeneratedGuardianName,
  rosterExportQuerySchema,
  todayIn,
  type IsoDate,
  type RosterExportKind,
  type RosterExportQuery,
  type RosterField,
} from '@jantrik/shared';
import type { Response } from 'express';
import writeXlsxFile from 'write-excel-file/node';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { AttendanceStatsService } from '../attendance/attendance-stats.service.js';
import { onRegisterOn } from '../attendance/on-register.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequireModule, Roles } from '../common/decorators.js';
import { RequestContext } from '../common/request-context.js';
import { zodDto } from '../common/zod.js';
import { Db } from '../tenancy/db.service.js';
import { TenantAccessService } from '../tenancy/tenant-access.service.js';

// Ready Excel lists for the government's forms (workload item 4, docs/students.md → Excel lists):
// the board's registration data, the stipend list and the BANBEIS counts, from what Jantrik holds.
// Every layout is a draft (verify against a real sample): the column lists live in shared
// (roster-exports.ts) as data. OWNER and ADMIN only: the lists carry birth registration numbers
// and guardians' phones in full, which only they see.

class RosterExportQueryDto extends zodDto(rosterExportQuerySchema) {}

/** One student's row: every field a list may use, as the forms are filled in. */
type RosterRow = Record<RosterField, string | number | null> & {
  /** For the counts: a class is one by its id (two may share an English name). */
  classLevelId: string;
};

const GENDER_EN = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' } as const;
const RELIGION_EN = {
  ISLAM: 'Islam',
  HINDUISM: 'Hinduism',
  CHRISTIANITY: 'Christianity',
  BUDDHISM: 'Buddhism',
  OTHER: 'Other',
} as const;

/** 2014-03-09 → 09/03/2014, as the board's and the stipend's forms write a date. */
const formDate = (date: Date | null): string | null => {
  if (!date) return null;
  const [y, m, d] = dateFromDb(date).split('-');
  return `${d}/${m}/${y}`;
};
/** +8801712345678 → 01712345678, as a form takes a mobile number. */
const localPhone = (e164: string | null | undefined): string | null =>
  e164 ? e164.replace(/^\+88/, '') : null;

@Injectable()
export class RosterExportsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly access: TenantAccessService,
    private readonly attendance: AttendanceStatsService,
  ) {}

  /** The year asked for (or the current one); 404 for none of this institute's. */
  private async year(query: RosterExportQuery) {
    const year = await this.db.tx.academicYear.findFirst({
      where: query.academicYearId ? { id: query.academicYearId } : { isCurrent: true },
      select: { id: true, name: true, startDate: true, endDate: true },
    });
    if (!year) throw apiError(404, 'YEAR_NOT_FOUND', 'No such academic year');
    return year;
  }

  /**
   * The year's days that matter: `asOf`, the day the list stands on (today within the year, its
   * end once it is over, its start while it is ahead); `to`, the last day of attendance so far
   * (today or the end, before the start for a year ahead).
   */
  private async days(year: {
    startDate: Date;
    endDate: Date;
  }): Promise<{ from: IsoDate; to: IsoDate; asOf: IsoDate }> {
    const tenant = await this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.context.requireTenantId() },
      select: { timezone: true },
    });
    const today = todayIn(tenant.timezone, this.clock.now());
    const from = dateFromDb(year.startDate);
    const end = dateFromDb(year.endDate);
    const to = today < end ? today : end;
    return { from, to, asOf: to < from ? from : to };
  }

  /**
   * The year's students of the class (and section) still on its register on its last day so far
   * (a student who left — dropped out, transferred — is not; a past year keeps its graduates,
   * who left on its last day), by class, section and roll.
   */
  async rows(
    kind: RosterExportKind,
    query: RosterExportQuery,
  ): Promise<{ rows: RosterRow[]; yearId: string; asOf: IsoDate }> {
    const tx = this.db.tx;
    const year = await this.year(query);
    // The stipend list reads a whole year's attendance per student: one class at a time.
    if (kind === 'stipend' && !query.classLevelId) {
      throw apiError(400, 'CLASS_REQUIRED', 'Pick a class for the stipend list');
    }
    const days = await this.days(year);
    const enrolments = await tx.enrolment.findMany({
      where: {
        academicYearId: year.id,
        ...(query.classLevelId ? { classLevelId: query.classLevelId } : {}),
        ...(query.sectionId ? { sectionId: query.sectionId } : {}),
        student: onRegisterOn(days.asOf),
      },
      select: {
        roll: true,
        classLevelId: true,
        classLevel: { select: { nameEn: true, sortOrder: true } },
        section: { select: { name: true, sortOrder: true } },
        studyGroup: { select: { nameEn: true } },
        student: {
          select: {
            id: true,
            studentCode: true,
            nameBn: true,
            nameEn: true,
            fatherNameBn: true,
            fatherNameEn: true,
            motherNameBn: true,
            motherNameEn: true,
            dateOfBirth: true,
            gender: true,
            religion: true,
            birthRegistrationNo: true,
            presentAddress: true,
            permanentAddress: true,
            guardians: {
              where: { isPrimary: true },
              select: { guardian: { select: { nameBn: true, nameEn: true, phone: true } } },
              take: 1,
            },
          },
        },
      },
    });
    enrolments.sort(
      (a, b) =>
        a.classLevel.sortOrder - b.classLevel.sortOrder ||
        (a.section?.sortOrder ?? 0) - (b.section?.sortOrder ?? 0) ||
        (a.section?.name ?? '').localeCompare(b.section?.name ?? '') ||
        (a.roll ?? Number.MAX_SAFE_INTEGER) - (b.roll ?? Number.MAX_SAFE_INTEGER) ||
        a.student.studentCode.localeCompare(b.student.studentCode),
    );

    const percent =
      kind === 'stipend'
        ? await this.attendanceOf(
            enrolments.map((e) => e.student.id),
            days.from,
            days.to,
          )
        : null;
    const rows = enrolments.map((e) => {
      const s = e.student;
      const g = s.guardians[0]?.guardian;
      return {
        classLevelId: e.classLevelId,
        studentCode: s.studentCode,
        className: e.classLevel.nameEn,
        section: e.section?.name ?? null,
        group: e.studyGroup?.nameEn ?? null,
        roll: e.roll,
        nameEn: s.nameEn,
        nameBn: s.nameBn,
        fatherNameEn: s.fatherNameEn,
        fatherNameBn: s.fatherNameBn,
        motherNameEn: s.motherNameEn,
        motherNameBn: s.motherNameBn,
        dateOfBirth: formDate(s.dateOfBirth),
        gender: s.gender ? GENDER_EN[s.gender] : null,
        religion: s.religion ? RELIGION_EN[s.religion] : null,
        birthRegistrationNo: s.birthRegistrationNo,
        // "<student>-এর অভিভাবক" (a list that named no guardian) is no name for a form.
        guardianName: g && !isGeneratedGuardianName(g) ? (g.nameBn ?? g.nameEn) : null,
        guardianPhone: localPhone(g?.phone),
        attendancePercent: percent?.get(s.id) ?? null,
        presentAddress: s.presentAddress,
        permanentAddress: s.permanentAddress,
      };
    });
    return { rows, yearId: year.id, asOf: days.asOf };
  }

  /**
   * The year's attendance so far (its start to today, or to its end when it is over), only when
   * the institute takes attendance in Jantrik; through the attendance module's own service.
   */
  private async attendanceOf(
    studentIds: string[],
    from: IsoDate,
    to: IsoDate,
  ): Promise<Map<string, number | null> | null> {
    const modules = await this.access.getEnabledModules(this.context.requireTenantId());
    if (!modules.includes('ATTENDANCE')) return null;
    if (to < from || studentIds.length === 0) return null;
    const stats = await this.attendance.percentByStudent(studentIds, from, to);
    return new Map([...stats].map(([id, s]) => [id, s.percent]));
  }

  /** One sheet per file: README first (the draft warning), then the list. */
  async file(kind: RosterExportKind, query: RosterExportQuery): Promise<Buffer> {
    const header = (titles: readonly string[]) =>
      titles.map((value) => ({ value, fontWeight: 'bold' as const, type: String }));
    const { rows, yearId, asOf } = await this.rows(kind, query);
    // The day the list stands on: who was still on the register then (a leaver before it is not).
    const readme = [
      ...ROSTER_README_LINES,
      `তালিকার তারিখ / As of: ${formDate(dateToDb(asOf))}`,
    ].map((line) => [{ value: line, type: String }]);
    let data;
    let widths: number[];
    if (kind === 'banbeis') {
      const sections = await this.db.tx.section.findMany({
        where: { academicYearId: yearId, isActive: true },
        select: { classLevelId: true },
      });
      data = [header(BANBEIS_HEADERS), ...banbeisCounts(rows, sections)];
      widths = BANBEIS_HEADERS.map((h) => Math.max(10, Math.min(24, h.length)));
    } else {
      const fields = ROSTER_COLUMNS[kind];
      data = [
        header(fields.map((f) => ROSTER_HEADERS[f])),
        ...rows.map((r) =>
          fields.map((f) => {
            const value = r[f];
            if (value === null || value === undefined || value === '') return null;
            // IDs, rolls and phones stay text, so a spreadsheet never turns them into numbers.
            return typeof value === 'number' && f === 'attendancePercent'
              ? { value, type: Number }
              : { value: String(value), type: String };
          }),
        ),
      ];
      widths = fields.map((f) => (f.endsWith('Address') ? 40 : f.startsWith('name') ? 24 : 16));
    }
    return writeXlsxFile([
      { sheet: 'README', data: readme, columns: [{ width: 110 }] },
      {
        sheet: kind === 'banbeis' ? 'Counts' : 'Students',
        data,
        columns: widths.map((width) => ({ width })),
        stickyRowsCount: 1,
      },
    ]).toBuffer();
  }
}

/**
 * The BANBEIS counts: one row per class with students, in class order, with a total row last. The
 * sections are the year's active sections of that class (an empty one still counts).
 */
export function banbeisCounts(
  rows: RosterRow[],
  sections: { classLevelId: string }[],
): (string | number)[][] {
  const sectionsOf = new Map<string, number>();
  for (const s of sections)
    sectionsOf.set(s.classLevelId, (sectionsOf.get(s.classLevelId) ?? 0) + 1);
  const byClass = new Map<string, { name: string; n: number[] }>();
  const zero = () => Array.from({ length: 11 }, () => 0);
  const bump = (n: number[], r: RosterRow) => {
    n[0]! += 1;
    const g = ['Male', 'Female', 'Other'].indexOf(String(r.gender));
    n[g >= 0 ? 1 + g : 4]! += 1;
    const rel = ['Islam', 'Hinduism', 'Buddhism', 'Christianity', 'Other'].indexOf(
      String(r.religion),
    );
    n[rel >= 0 ? 5 + rel : 10]! += 1;
  };
  const total = zero();
  for (const r of rows) {
    const entry = byClass.get(r.classLevelId) ?? { name: String(r.className), n: zero() };
    bump(entry.n, r);
    bump(total, r);
    byClass.set(r.classLevelId, entry);
  }
  const counted = [...byClass].map(([id, e]) => [e.name, sectionsOf.get(id) ?? 0, ...e.n]);
  const allSections = [...byClass.keys()].reduce((sum, id) => sum + (sectionsOf.get(id) ?? 0), 0);
  return [...counted, ['Total / মোট', allSections, ...total]];
}

@Controller('roster-exports')
@RequireModule('CORE')
@Roles('OWNER', 'ADMIN')
export class RosterExportsController {
  constructor(private readonly exports: RosterExportsService) {}

  @Get(':kind')
  async download(
    @Param('kind') kind: string,
    @Query() query: RosterExportQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    if (!(ROSTER_EXPORT_KINDS as readonly string[]).includes(kind)) {
      throw apiError(404, 'NOT_FOUND', 'No such list');
    }
    const buffer = await this.exports.file(kind as RosterExportKind, query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${kind}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(buffer);
  }
}

/**
 * Its own module: it asks the attendance module (which imports StudentsModule) for the year's
 * attendance, so it cannot live inside StudentsModule without a cycle.
 */
@Module({
  imports: [AttendanceModule],
  controllers: [RosterExportsController],
  providers: [RosterExportsService],
})
export class RosterExportsModule {}
