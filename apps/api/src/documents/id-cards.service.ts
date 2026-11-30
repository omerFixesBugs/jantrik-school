import { Injectable } from '@nestjs/common';
import {
  PRINT_MAX_STUDENTS,
  formatDocumentSerial,
  type IdCardElsewhere,
  type IdCardPrintData,
  type IdCardPrintInput,
  type IdCardPrintStudent,
  type IdCardVersionLayouts,
  type IssuedCardPrint,
  type Layout,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentCodes } from './document-codes.js';
import { DocumentDataService } from './document-data.service.js';
import { IssuedDocumentsService } from './issued-documents.service.js';
import { TemplatesService } from './templates.service.js';

/**
 * What the ID card print page needs (sprint 1 P8, decision P8-J): the template at its current
 * version, what every card shares, and at most 100 students, either a section's part (active
 * students of the current year, by roll) or chosen students in the order given. Photos come
 * separately, 20 a request (photos.ts).
 *
 * P9a: a student with a live card carries it (its snapshot, serial and QR address; counted as a
 * print) and prints with the layout of the version it was issued with. A live card issued with
 * another template, with a version of another page or sheet, or before the code key changed is
 * left out of the print (`elsewhere`: the register reprints or reissues it); the others print
 * with the live data and an empty QR box.
 */
@Injectable()
export class IdCardsService {
  constructor(
    private readonly db: Db,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly issued: IssuedDocumentsService,
    private readonly codes: DocumentCodes,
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
    const people = await this.data.people('ID_CARD', ids);

    // The live cards of these students (P9a).
    const live = await this.db.tx.issuedDocument.findMany({
      where: {
        studentId: { in: people.map((p) => p.student.id) },
        kind: 'ID_CARD',
        revokedAt: null,
      },
      select: {
        id: true,
        studentId: true,
        templateId: true,
        templateVersion: true,
        serialYear: true,
        serialNo: true,
        codeKeyFp: true,
        data: true,
      },
    });
    const older = [
      ...new Set(
        live
          .filter((l) => l.templateId === template.id && l.templateVersion !== template.version)
          .map((l) => l.templateVersion),
      ),
    ];
    const versionRows = older.length
      ? await this.db.tx.documentTemplateVersion.findMany({
          where: { templateId: template.id, version: { in: older } },
        })
      : [];
    const versions: IdCardVersionLayouts = {};
    const sameSheet = (sheet: unknown) =>
      JSON.stringify(sheet ?? null) === JSON.stringify(template.sheet ?? null);
    for (const v of versionRows) {
      if (
        v.page === template.page &&
        v.orientation === template.orientation &&
        sameSheet(v.sheet)
      ) {
        versions[String(v.version)] = {
          front: v.front as unknown as Layout,
          back: v.back as unknown as Layout | null,
        };
      }
    }
    const elsewhere: IdCardElsewhere[] = [];
    const printable = live.filter((l) => {
      const ok =
        l.templateId === template.id &&
        l.codeKeyFp === this.codes.fingerprint &&
        (l.templateVersion === template.version || !!versions[String(l.templateVersion)]);
      if (!ok) {
        elsewhere.push({
          studentId: l.studentId,
          documentId: l.id,
          serial: formatDocumentSerial('ID_CARD', l.serialYear, l.serialNo),
        });
      }
      return ok;
    });
    await this.issued.countPrints(printable.map((l) => l.id));
    const cards = new Map<string, IssuedCardPrint>();
    for (const l of printable) {
      const prepared = await this.issued.printable(l.id, l.data, null);
      cards.set(l.studentId, {
        documentId: l.id,
        serial: formatDocumentSerial('ID_CARD', l.serialYear, l.serialNo),
        verifyUrl: prepared.verifyUrl,
        version: l.templateVersion,
        data: prepared.data,
        unchanged: prepared.unchanged,
      });
    }
    const away = new Set(elsewhere.map((e) => e.studentId));
    const students: IdCardPrintStudent[] = people
      .filter((p) => !away.has(p.student.id))
      .map((p) => ({ ...p, card: cards.get(p.student.id) ?? null }));
    return {
      template,
      common: await this.data.common(),
      students,
      versions,
      elsewhere,
      total: input.sectionId ? total : people.length,
      part,
      parts: Math.max(1, Math.ceil(total / PRINT_MAX_STUDENTS)),
    };
  }
}
