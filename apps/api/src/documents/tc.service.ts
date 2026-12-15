import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  TC_DUES_REASON_MIN,
  dateFromDb,
  documentDataFor,
  type IssuedDocumentPrint,
  type Layout,
  type LeaveInput,
  type LeaveStatus,
  type TcCheck,
  type TcDetails,
  type TcIssueInput,
  type TcReissueInput,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { ExamDocumentsReader } from '../exams/exam-documents-reader.js';
import { FeeBalanceReader } from '../fees/fee-balance-reader.js';
import { StudentAdminService } from '../students/student-admin.service.js';
import { StudentReturnHooks } from '../students/student-return-hooks.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { DocumentRequestsService } from './document-requests.service.js';
import { IssuedDocumentsService } from './issued-documents.service.js';
import { lastEnrolment, liveDocuments, lockStudent } from './leaving-common.js';
import { TemplatesService } from './templates.service.js';

type TcFields = Omit<TcIssueInput, 'studentId'>;

/** The note of a TC revoked because its student came back. */
const RETURNED_NOTE = 'শিক্ষার্থী ফিরে এসেছে / The student came back';

/**
 * Transfer certificates (sprint 1 P9b, docs/documents.md → Transfer certificates; S25, P9-M,
 * P9-N). One transaction, in this order: the student's row locked (deactivated: 409; a live TC:
 * 409 TC_EXISTS), the leaving rule (an ACTIVE student leaves with the TC, a leaver must not send a
 * leaving), the dues (the fees module's own balance after generating the student's dues: it must
 * be the balance the person saw, and above zero needs a reason), the leaving itself (P5's
 * StudentAdminService.leave), then the issue through the register. Any refusal rolls back all of
 * it, the leaving included. One live TC per student; corrections by reissue.
 */
@Injectable()
export class TcService implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly issued: IssuedDocumentsService,
    private readonly students: StudentAdminService,
    private readonly fees: FeeBalanceReader,
    private readonly exams: ExamDocumentsReader,
    private readonly returns: StudentReturnHooks,
    private readonly requests: DocumentRequestsService,
  ) {}

  /**
   * A leaver who comes back (P5-J) is no longer the leaver a TC speaks of: their live TC is revoked
   * in the return's transaction (CANCELLED, with a note; audited by the register), so leaving
   * again never makes the old paper valid again (review round 1 of #57, item 4).
   */
  onModuleInit(): void {
    this.returns.register(async (studentId) => {
      const live = await liveDocuments(this.db.tx, studentId, 'TC');
      await this.issued.revokeMany(
        live.map((d) => d.id),
        'CANCELLED',
        RETURNED_NOTE,
      );
    });
  }

  /** What the wizard needs: the student, the last class, its published exams, the dues, a live TC. */
  async check(studentId: string): Promise<TcCheck> {
    const s = await this.db.tx.student.findFirst({
      where: { id: studentId },
      select: {
        id: true,
        studentCode: true,
        nameBn: true,
        nameEn: true,
        status: true,
        leftOn: true,
        leaveReason: true,
        deletedAt: true,
      },
    });
    if (!s) throw apiError(404, 'NOT_FOUND', 'No such student');
    if (s.deletedAt) throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
    const last = await lastEnrolment(
      this.db.tx,
      studentId,
      s.leftOn ? dateFromDb(s.leftOn) : await this.issued.today(),
    );
    const exams = last
      ? await this.exams.publishedExamsOf(studentId, last.last.academicYearId)
      : [];
    const [live] = await liveDocuments(this.db.tx, studentId, 'TC');
    return {
      student: {
        id: s.id,
        code: s.studentCode,
        nameBn: s.nameBn,
        nameEn: s.nameEn,
        status: s.status,
        leftOn: s.leftOn ? dateFromDb(s.leftOn) : null,
        leaveReason: s.leaveReason,
      },
      lastEnrolment: last?.last ?? null,
      publishedExams: exams.map((e) => ({
        id: e.examId,
        nameBn: e.nameBn,
        nameEn: e.nameEn,
        endsOn: e.endsOn,
      })),
      balance: await this.fees.owedToday(studentId),
      liveTc: live ? { id: live.id, serial: live.serial } : null,
      pending: await this.fees.pending(studentId),
    };
  }

  async issue(input: TcIssueInput): Promise<IssuedDocumentPrint> {
    return this.issueFor(input.studentId, input, null);
  }

  /** Revoke the live TC with the reason given and issue the corrected one (dues checked again). */
  async reissue(id: string, input: TcReissueInput): Promise<IssuedDocumentPrint> {
    const old = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: { kind: true, studentId: true },
    });
    if (!old) throw apiError(404, 'NOT_FOUND', 'No such document');
    if (old.kind !== 'TC') {
      throw apiError(422, 'KIND_MISMATCH', 'This document is not a transfer certificate', {
        kind: old.kind,
      });
    }
    // The student's lock first, as every issue takes it: two reissues of one TC take turns, and
    // the second finds it revoked.
    await lockStudent(this.db.tx, old.studentId);
    await this.issued.revokeOne(id, input.reason, input.note);
    return this.issueFor(old.studentId, input, id);
  }

  private async issueFor(
    studentId: string,
    input: TcFields,
    reissueOfId: string | null,
  ): Promise<IssuedDocumentPrint> {
    const tx = this.db.tx;
    // 1. The student, locked; one live TC.
    const student = await lockStudent(tx, studentId);
    const [live] = await liveDocuments(tx, studentId, 'TC');
    if (live) {
      throw apiError(409, 'TC_EXISTS', 'This student already has a live transfer certificate', {
        serial: live.serial,
        documentId: live.id,
      });
    }
    const template = await this.templates.forPrint(input.templateId, 'TC');

    // 2. Leaving: an ACTIVE student leaves with the TC (P9-N); a leaver has left already, and
    // only a reissue may correct how and when (review round 1 of #57, item 5, P9b-x17).
    let leaving: LeaveInput | null = null;
    let correction: LeaveInput | null = null;
    if (student.status === 'ACTIVE') {
      if (!input.leaving) {
        throw apiError(422, 'LEAVING_REQUIRED', 'Say how and when the student leaves');
      }
      leaving = input.leaving;
    } else if (input.leaving) {
      if (!reissueOfId) {
        throw apiError(422, 'ALREADY_LEFT', 'This student has already left', {
          status: student.status,
        });
      }
      correction = input.leaving;
    }

    // 3. Dues (S25, P9-M): the fees module's balance, generated as the ledger does.
    const balance = await this.fees.owedToday(studentId);
    let duesReason: string | null = null;
    if (balance) {
      if (input.expectedBalancePaisa !== balance.paisa) {
        throw apiError(409, 'DUES_CHANGED', 'The dues changed: check them again', {
          balancePaisa: balance.paisa,
        });
      }
      if (balance.paisa > 0) {
        if (!input.duesReason || input.duesReason.length < TC_DUES_REASON_MIN) {
          throw apiError(409, 'TC_DUES_UNPAID', 'Dues are unpaid: give the reason to issue', {
            balancePaisa: balance.paisa,
          });
        }
        duesReason = input.duesReason;
      }
    }

    // 3b. A design copied before P9b prints "has paid all dues" as static text: only while true
    // (review round 1 of #57, item 1). Adding the TC design again gives the dues note.
    if (balance?.paisa !== 0 && !printsDuesNote(template)) {
      throw apiError(
        422,
        'TEMPLATE_OUTDATED',
        'This TC design says the dues are paid: add the TC design again from its preset',
        { balancePaisa: balance?.paisa ?? null },
      );
    }

    // 4. The leaving itself, or its correction, in this transaction (P5 audits both). The student
    // stays a leaver either way, so no dues are generated for them.
    if (leaving) await this.students.leave(studentId, leaving);
    if (correction) await this.students.correctLeaving(studentId, correction);
    const given = leaving ?? correction;
    const left = given
      ? { status: given.status, leftOn: given.leftOn, reason: given.reason }
      : {
          status: student.status as LeaveStatus,
          leftOn: student.leftOn,
          reason: student.leaveReason,
        };

    // 5. The issue: the student's data with their last enrolment, and the TC's own details.
    const [person] = await this.data.people('TC', [studentId]);
    if (!person) throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
    const common = await this.data.common();
    const enrolment = await lastEnrolment(
      tx,
      studentId,
      left.leftOn ?? (await this.issued.today()),
    );
    const tc: TcDetails = {
      leftOn: left.leftOn,
      leaveStatus: left.status,
      leaveReason: left.reason,
      conduct: input.conduct,
      lastClass: input.lastClass,
      lastExam: input.lastExam,
      remarks: input.remarks,
      balancePaisa: balance?.paisa ?? null,
      duesReason,
    };
    const [row] = await this.issued.issue({
      kind: 'TC',
      template: { id: template.id, version: template.version },
      items: [
        {
          studentId,
          data: {
            ...documentDataFor(common, person),
            enrolment: enrolment?.data ?? person.enrolment,
            tc,
          },
          ...(reissueOfId ? { reissueOfId } : {}),
          // The public class at issue is the class the paper prints (review round 1, item 3).
          classAtIssue: { bn: input.lastClass, en: input.lastClass },
          // 6. The audit: whether the dues were overridden and the balance (never the code).
          audit: {
            duesOverridden: duesReason !== null,
            balancePaisa: balance?.paisa ?? null,
          },
        },
      ],
      issuedOn: common.document.issueDate,
    });
    // The family's open TC request, if any, is answered by this paper (DR-A).
    // Its fee is part of the balance the TC checks: the dues reason covers it (DR-5).
    await this.requests.closeOnIssue(studentId, 'TC', row!.id, { feeReason: duesReason });
    return this.issued.firstPrint('TC', row!, template);
  }
}

/** Whether a TC layout prints the dues note (P9b presets) rather than a fixed sentence. */
function printsDuesNote(template: { front: Layout; back: Layout | null }): boolean {
  return [template.front, template.back].some((side) =>
    side?.elements.some(
      (e) => e.type === 'text' && e.content.some((c) => 'f' in c && c.f === 'tc.dues_note'),
    ),
  );
}
