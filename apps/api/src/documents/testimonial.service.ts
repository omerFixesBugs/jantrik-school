import { Injectable } from '@nestjs/common';
import {
  documentDataFor,
  sameBoardExam,
  type DocumentData,
  type IssuedDocumentPrint,
  type TestimonialIssueInput,
  type TestimonialReissueInput,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { IssuedDocumentsService } from './issued-documents.service.js';
import { lastEnrolment, liveDocuments, lockStudent } from './leaving-common.js';
import { TemplatesService } from './templates.service.js';

type TestimonialFields = Omit<TestimonialIssueInput, 'studentId'>;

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
  ) {}

  async issue(input: TestimonialIssueInput): Promise<IssuedDocumentPrint> {
    return this.issueFor(input.studentId, input, null);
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
    return this.issued.firstPrint('TESTIMONIAL', row!, template);
  }
}
