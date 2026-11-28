import { Injectable } from '@nestjs/common';
import { PRINT_MAX_STUDENTS, type IdCardPrintData, type IdCardPrintInput } from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { TemplatesService } from './templates.service.js';

/**
 * What the ID card print page needs (sprint 1 P8, decision P8-J): the template at its current
 * version, what every card shares, and at most 100 students, either a section's part (active
 * students of the current year, by roll) or chosen students in the order given. Photos come
 * separately, 20 a request (photos.ts). P9 adds each live card's QR.
 */
@Injectable()
export class IdCardsService {
  constructor(
    private readonly db: Db,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
  ) {}

  async printData(input: IdCardPrintInput): Promise<IdCardPrintData> {
    const template = await this.templates.forPrint(input.templateId, 'ID_CARD');
    let ids: string[];
    let total: number;
    let part = 1;
    if (input.sectionId) {
      const section = await this.db.tx.section.findFirst({
        where: { id: input.sectionId, academicYear: { isCurrent: true } },
        select: { id: true },
      });
      if (!section) throw apiError(404, 'NOT_FOUND', 'No such section this year');
      const rows = await this.db.tx.enrolment.findMany({
        where: { sectionId: section.id, student: { deletedAt: null, status: 'ACTIVE' } },
        select: { studentId: true, roll: true, student: { select: { studentCode: true } } },
      });
      // Roll order; students without a roll after, by code.
      rows.sort(
        (a, b) =>
          (a.roll ?? Number.MAX_SAFE_INTEGER) - (b.roll ?? Number.MAX_SAFE_INTEGER) ||
          a.student.studentCode.localeCompare(b.student.studentCode),
      );
      total = rows.length;
      part = input.part ?? 1;
      ids = rows
        .slice((part - 1) * PRINT_MAX_STUDENTS, part * PRINT_MAX_STUDENTS)
        .map((r) => r.studentId);
    } else {
      ids = [...new Set(input.studentIds ?? [])];
      if (ids.length > PRINT_MAX_STUDENTS) {
        throw apiError(422, 'TOO_MANY', `At most ${PRINT_MAX_STUDENTS} students per print`, {
          count: ids.length,
          max: PRINT_MAX_STUDENTS,
        });
      }
      total = ids.length;
      // An ID card is for a student who is here: as a section's print, chosen students who left
      // (transferred, graduated, dropped out) or are inactive are refused, by id (review round 1
      // of #41). Other kinds keep them: P9's transfer certificate is for a leaver.
      const away = await this.db.tx.student.findMany({
        where: { id: { in: ids }, deletedAt: null, status: { not: 'ACTIVE' } },
        select: { id: true },
      });
      if (away.length > 0) {
        throw apiError(422, 'NOT_ACTIVE', 'ID cards are for active students only', {
          studentIds: away.map((x) => x.id),
        });
      }
    }
    const students = await this.data.people('ID_CARD', ids);
    return {
      template,
      common: await this.data.common(),
      students,
      total: input.sectionId ? total : students.length,
      part,
      parts: Math.max(1, Math.ceil(total / PRINT_MAX_STUDENTS)),
    };
  }
}
