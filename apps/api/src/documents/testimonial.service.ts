import { Injectable } from '@nestjs/common';
import {
  documentDataFor,
  formatDocumentSerial,
  sameBoardExam,
  type DocumentData,
  type IssuedDocumentPrint,
  type TestimonialBatchInput,
  type TestimonialBatchResult,
  type TestimonialIssueInput,
  type TestimonialReissueInput,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { DocumentRequestsService } from './document-requests.service.js';
import { IssuedDocumentsService, type IssueItem } from './issued-documents.service.js';
import { lastEnrolment, liveDocuments, lockStudent } from './leaving-common.js';
import { TemplatesService } from './templates.service.js';

type TestimonialFields = Omit<
  TestimonialIssueInput,
  'studentId' | 'requestId' | 'requestFeeReason'
> & {
  requestId?: string | null;
  requestFeeReason?: string | null;
};

/**
 * Testimonials (sprint 1 P9b, docs/documents.md → Testimonials; decision P9-P): the board exam
 * details typed at issue (identifiers stored ASCII, the GPA in hundredths) and kept in the
 * snapshot. A student may hold several, one live per exam and year (checked under the student's
 * row lock, since the exam is in the snapshot); corrections by reissue. Any student who is not
 * deactivated may get one, still studying or left.
 */
@Injectable()
export class TestimonialService {
  constructor(
    private readonly db: Db,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly issued: IssuedDocumentsService,
    private readonly requests: DocumentRequestsService,
  ) {}

  async issue(input: TestimonialIssueInput): Promise<IssuedDocumentPrint> {
    return this.issueFor(input.studentId, input, null);
  }

  /**
   * A batch (workload item 3): one testimonial each for up to 100 students, in one transaction.
   * The students' rows are locked in id order (FOR NO KEY UPDATE, as one testimonial locks, so a
   * fee payment never deadlocks with it). A student who already holds a live testimonial for
   * that exam and year is left out and named, as is a deactivated or unknown one; the rest are
   * issued together and returned as their first prints, in the order asked.
   */
  async issueBatch(input: TestimonialBatchInput): Promise<TestimonialBatchResult> {
    const tx = this.db.tx;
    const template = await this.templates.forPrint(input.templateId, 'TESTIMONIAL');
    const ids = input.rows.map((r) => r.studentId);
    const locked = await tx.$queryRaw<{ id: string; deleted: boolean }[]>`
      SELECT id, deleted_at IS NOT NULL AS deleted
        FROM public.students WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    const lockedOf = new Map(locked.map((r) => [r.id, r]));
    const live = await tx.issuedDocument.findMany({
      where: { studentId: { in: ids }, kind: 'TESTIMONIAL', revokedAt: null },
      select: { id: true, studentId: true, serialYear: true, serialNo: true, data: true },
    });

    const skipped: TestimonialBatchResult['skipped'] = [];
    const alreadyIssued: TestimonialBatchResult['alreadyIssued'] = [];
    const toIssue: TestimonialBatchInput['rows'] = [];
    for (const row of input.rows) {
      const student = lockedOf.get(row.studentId);
      if (!student) {
        skipped.push({ studentId: row.studentId, why: 'NOT_FOUND' });
        continue;
      }
      if (student.deleted) {
        skipped.push({ studentId: row.studentId, why: 'DEACTIVATED' });
        continue;
      }
      const clash = live.find((l) => {
        if (l.studentId !== row.studentId) return false;
        const board = (l.data as unknown as DocumentData).testimonial?.board;
        return !!board && sameBoardExam(board, row.board);
      });
      if (clash) {
        alreadyIssued.push({
          studentId: row.studentId,
          documentId: clash.id,
          serial: formatDocumentSerial('TESTIMONIAL', clash.serialYear, clash.serialNo),
        });
        continue;
      }
      toIssue.push(row);
    }
    // A family's request for this exam whose fee is unpaid: issued singly, with a reason (DR-5).
    const unpaid = await this.requests.unpaidFees(
      toIssue.map((r) => ({ studentId: r.studentId, board: r.board })),
    );
    for (const id of unpaid) skipped.push({ studentId: id, why: 'REQUEST_FEE_UNPAID' });
    toIssue.splice(0, toIssue.length, ...toIssue.filter((r) => !unpaid.has(r.studentId)));
    if (toIssue.length === 0) return { issued: [], alreadyIssued, skipped };

    const people = new Map(
      (
        await this.data.people(
          'TESTIMONIAL',
          toIssue.map((r) => r.studentId),
        )
      ).map((p) => [p.student.id, p]),
    );
    const common = await this.data.common();
    const today = await this.issued.today();
    const items: IssueItem[] = [];
    for (const row of toIssue) {
      const person = people.get(row.studentId);
      if (!person) {
        skipped.push({ studentId: row.studentId, why: 'DEACTIVATED' });
        continue;
      }
      const enrolment = await lastEnrolment(tx, row.studentId, today);
      items.push({
        studentId: row.studentId,
        data: {
          ...documentDataFor(common, person),
          enrolment: enrolment?.data ?? person.enrolment,
          testimonial: { board: row.board, conduct: input.conduct, remarks: input.remarks },
        },
        audit: { exam: row.board.exam, examYear: row.board.year, batch: true },
      });
    }
    const rows = await this.issued.issue({
      kind: 'TESTIMONIAL',
      template: { id: template.id, version: template.version },
      items,
      issuedOn: common.document.issueDate,
    });
    const issued: IssuedDocumentPrint[] = [];
    const boardOf = new Map(toIssue.map((r) => [r.studentId, r.board]));
    for (const row of rows) {
      // Only a request for this exam and year (review of #123).
      await this.requests.closeOnIssue(row.studentId, 'TESTIMONIAL', row.id, {
        board: boardOf.get(row.studentId)!,
      });
      issued.push(await this.issued.firstPrint('TESTIMONIAL', row, template));
    }
    return { issued, alreadyIssued, skipped };
  }

  /** Revoke the live testimonial with the reason given and issue the corrected one. */
  async reissue(id: string, input: TestimonialReissueInput): Promise<IssuedDocumentPrint> {
    const old = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: { kind: true, studentId: true },
    });
    if (!old) throw apiError(404, 'NOT_FOUND', 'No such document');
    if (old.kind !== 'TESTIMONIAL') {
      throw apiError(422, 'KIND_MISMATCH', 'This document is not a testimonial', {
        kind: old.kind,
      });
    }
    await lockStudent(this.db.tx, old.studentId);
    await this.issued.revokeOne(id, input.reason, input.note);
    return this.issueFor(old.studentId, input, id);
  }

  private async issueFor(
    studentId: string,
    input: TestimonialFields,
    reissueOfId: string | null,
  ): Promise<IssuedDocumentPrint> {
    const tx = this.db.tx;
    await lockStudent(tx, studentId);
    const live = await liveDocuments(tx, studentId, 'TESTIMONIAL');
    const clash = live.find((l) => {
      const board = (l.data as unknown as DocumentData).testimonial?.board;
      return !!board && sameBoardExam(board, input.board);
    });
    if (clash) {
      throw apiError(
        409,
        'TESTIMONIAL_EXISTS',
        'This student already has a live testimonial for that exam and year',
        { serial: clash.serial, documentId: clash.id },
      );
    }
    const template = await this.templates.forPrint(input.templateId, 'TESTIMONIAL');
    const [person] = await this.data.people('TESTIMONIAL', [studentId]);
    if (!person) throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
    const common = await this.data.common();
    const enrolment = await lastEnrolment(tx, studentId, await this.issued.today());
    const [row] = await this.issued.issue({
      kind: 'TESTIMONIAL',
      template: { id: template.id, version: template.version },
      items: [
        {
          studentId,
          data: {
            ...documentDataFor(common, person),
            enrolment: enrolment?.data ?? person.enrolment,
            testimonial: { board: input.board, conduct: input.conduct, remarks: input.remarks },
          },
          ...(reissueOfId ? { reissueOfId } : {}),
          audit: { exam: input.board.exam, examYear: input.board.year },
        },
      ],
      issuedOn: common.document.issueDate,
    });
    // The family's open testimonial request, if any, is answered by this paper (DR-A).
    await this.requests.closeOnIssue(studentId, 'TESTIMONIAL', row!.id, {
      requestId: input.requestId ?? null,
      board: input.board,
      feeReason: input.requestFeeReason ?? null,
    });
    return this.issued.firstPrint('TESTIMONIAL', row!, template);
  }
}
