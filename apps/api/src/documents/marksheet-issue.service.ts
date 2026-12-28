import { Injectable } from '@nestjs/common';
import {
  ISSUE_MAX,
  formatDocumentSerial,
  marksheetData,
  type DocumentData,
  type DocumentTemplateItem,
  type MarksheetIssueInput,
  type MarksheetIssueResult,
  type PrintTemplate,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { ExamDocumentsReader } from '../exams/exam-documents-reader.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { isMarksheetPage } from './document-layouts.service.js';
import { IssuedDocumentsService, type IssueItem } from './issued-documents.service.js';
import { TemplatesService } from './templates.service.js';

/**
 * Issued marksheets (sprint 1 P9b, Task 14; S29, P9-O): a published class's report cards (or one
 * section's, at most 100) issued through the register with a serial (`MS-2026-0001`) and the
 * verification QR, each a snapshot of the card at the class's published version.
 *
 * One transaction, in this order: the exam and its class FOR SHARE (the exams module's lock order;
 * publish takes the class FOR UPDATE, so an issue and a publish take turns and an issue never mixes
 * two versions; 422 NOT_PUBLISHED); the cards through ExamDocumentsReader (the documents module
 * never reads exam tables); at most 100 (422 TOO_MANY); the template (a live MARKSHEET one on A4
 * portrait; without `templateId`, the institute's own, else the standard one saved first: MK-3);
 * the students' rows FOR NO KEY UPDATE in id order (two issues for one student take
 * turns; NO KEY, as the TC's, so a fee payment's key-share checks never wait on it); the live
 * marksheets of this exam (skipped, or revoked as REPLACED with `replace`); the issue.
 */
@Injectable()
export class MarksheetIssueService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly issued: IssuedDocumentsService,
    private readonly exams: ExamDocumentsReader,
  ) {}

  async issue(
    examId: string,
    examClassId: string,
    input: MarksheetIssueInput,
  ): Promise<MarksheetIssueResult> {
    await this.exams.lockPublishedClass(examId, examClassId);
    const report = await this.exams.publishedCards(examClassId, input.sectionId);
    if (report.cards.length > ISSUE_MAX) {
      throw apiError(422, 'TOO_MANY', `At most ${ISSUE_MAX} students per issue`, {
        count: report.cards.length,
        max: ISSUE_MAX,
      });
    }
    // After the count (review of MK-3): an issue refused for its size never saves the standard
    // design, nor spends a slot of the templates' create throttle.
    const template = await this.templates.forPrint(
      input.templateId ?? (await this.designFor()),
      'MARKSHEET',
    );
    if (!isMarksheetPage(template)) {
      throw apiError(422, 'TEMPLATE_PAGE', 'A marksheet prints on A4 portrait', {
        page: template.page,
        orientation: template.orientation,
      });
    }
    const ids = report.cards.map((c) => c.student.id);
    await this.lockStudents(ids);

    // Deactivated students are absent from people(): no marksheet for them.
    const people = new Map(
      (await this.data.people('MARKSHEET', ids)).map((p) => [p.student.id, p]),
    );
    const skipped: MarksheetIssueResult['skipped'] = ids
      .filter((id) => !people.has(id))
      .map((studentId) => ({ studentId, why: 'DEACTIVATED' }));
    const eligible = report.cards.filter((c) => people.has(c.student.id));
    const live = await this.db.tx.issuedDocument.findMany({
      where: {
        kind: 'MARKSHEET',
        examId,
        revokedAt: null,
        studentId: { in: eligible.map((c) => c.student.id) },
      },
      select: { id: true, studentId: true, serialYear: true, serialNo: true },
    });
    const liveOf = new Map(live.map((l) => [l.studentId, l]));
    const serial = (l: { serialYear: number; serialNo: number }) =>
      formatDocumentSerial('MARKSHEET', l.serialYear, l.serialNo);

    const alreadyIssued: MarksheetIssueResult['alreadyIssued'] = [];
    const replaced: MarksheetIssueResult['replaced'] = [];
    let toIssue = eligible;
    if (input.replace) {
      await this.issued.revokeMany(
        live.map((l) => l.id),
        'REPLACED',
        null,
      );
      for (const l of live) replaced.push({ studentId: l.studentId, serial: serial(l) });
    } else {
      toIssue = eligible.filter((c) => {
        const l = liveOf.get(c.student.id);
        if (l) alreadyIssued.push({ studentId: l.studentId, documentId: l.id, serial: serial(l) });
        return !l;
      });
    }

    const common = await this.data.common();
    const source = {
      common,
      exam: report.exam,
      classLevel: report.classLevel,
      academicYear: report.academicYear,
    };
    const items: IssueItem[] = toIssue.map((card) => {
      const old = liveOf.get(card.student.id);
      const data: DocumentData = {
        ...marksheetData(source, card, people.get(card.student.id)!.photo),
        marksheet: {
          examClassId,
          publishedVersion: report.publishedVersion,
          report: {
            institute: report.institute,
            exam: report.exam,
            classLevel: report.classLevel,
            publishedVersion: report.publishedVersion,
            publishedAt: report.publishedAt,
            grading: report.grading,
          },
          card,
        },
      };
      return {
        studentId: card.student.id,
        examId,
        data,
        ...(input.replace && old ? { reissueOfId: old.id } : {}),
        audit: { examClassId, publishedVersion: report.publishedVersion },
      };
    });
    const rows = await this.issued.issue({
      kind: 'MARKSHEET',
      template: { id: template.id, version: template.version },
      items,
      issuedOn: common.document.issueDate,
    });
    const printTemplate: PrintTemplate = { ...template, kind: 'MARKSHEET' };
    const papers: MarksheetIssueResult['papers'] = [];
    for (const r of rows) {
      const paper = await this.issued.printable(r.id, r.data, null);
      papers.push({
        id: r.id,
        studentId: r.studentId,
        serial: r.serial,
        data: paper.data,
        verifyUrl: paper.verifyUrl,
        unchanged: paper.unchanged,
      });
    }
    return {
      issued: rows.map((r) => ({ studentId: r.studentId, documentId: r.id, serial: r.serial })),
      alreadyIssued,
      replaced,
      skipped,
      template: printTemplate,
      papers,
    };
  }

  /**
   * The designs a marksheet may print with (MK-2): the live MARKSHEET templates on A4 portrait, in
   * the templates' own order (the default first, then by name).
   */
  async designs(): Promise<DocumentTemplateItem[]> {
    return (await this.templates.list({ kind: 'MARKSHEET', archived: false })).filter(
      isMarksheetPage,
    );
  }

  /**
   * The design an issue without `templateId` prints with (MK-3): the default if it fits, else the
   * first that fits (as the page picks); with none, the standard preset in the institute's
   * language is saved as its design through the templates' own create (version 1, the audit and
   * the throttle as for any) and made the default. The institute's lock, taken before looking,
   * makes a second issue at once wait and then find the design the first saved.
   */
  private async designFor(): Promise<string> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext('marksheet-design:' || (SELECT app_current_tenant_id())::text))`;
    const [fits] = await this.designs();
    if (fits) return fits.id;
    const { defaultLocale } = await this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.context.requireTenantId() },
      select: { defaultLocale: true },
    });
    const saved = await this.templates.create({ presetKey: `marksheet-header-${defaultLocale}` });
    await this.templates.makeDefault(saved.id);
    return saved.id;
  }

  /** The students' rows in id order, FOR NO KEY UPDATE (the TC's lock, P9b-x1). */
  private async lockStudents(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.tx.$queryRaw`
      SELECT id FROM public.students WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
  }
}
