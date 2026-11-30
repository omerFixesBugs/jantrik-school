import { Injectable } from '@nestjs/common';
import {
  ISSUE_MAX,
  documentDataFor,
  formatDocumentSerial,
  type IdCardIssueInput,
  type IdCardIssueResult,
  type IssuedDocumentDetail,
  type ReissueDocumentInput,
} from '@jantrik/shared';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentDataService } from './document-data.service.js';
import { IssuedDocumentsService, type IssueItem } from './issued-documents.service.js';
import { TemplatesService } from './templates.service.js';

/**
 * Issuing ID cards (sprint 1 P9a, decision S31): one live card per student, reprinted with the same
 * code, replaced by a new one (the old revoked as REPLACED, linked by reissue_of). Only active
 * students get a card. The students' rows are locked first, so two issues for one student take
 * turns: the second sees the first's card.
 */
@Injectable()
export class IdCardIssueService {
  constructor(
    private readonly db: Db,
    private readonly templates: TemplatesService,
    private readonly data: DocumentDataService,
    private readonly issued: IssuedDocumentsService,
  ) {}

  async issue(input: IdCardIssueInput): Promise<IdCardIssueResult> {
    const ids = [...new Set(input.studentIds)];
    if (ids.length > ISSUE_MAX) {
      throw apiError(422, 'TOO_MANY', `At most ${ISSUE_MAX} students per issue`, {
        count: ids.length,
        max: ISSUE_MAX,
      });
    }
    const template = await this.templates.forPrint(input.templateId, 'ID_CARD');
    const locked = await this.lockStudents(ids);
    const skipped: IdCardIssueResult['skipped'] = [];
    const eligible: string[] = [];
    for (const id of ids) {
      const s = locked.get(id);
      if (!s) skipped.push({ studentId: id, why: 'NOT_FOUND' });
      else if (s.deleted) skipped.push({ studentId: id, why: 'DEACTIVATED' });
      else if (s.status !== 'ACTIVE') skipped.push({ studentId: id, why: 'NOT_ACTIVE' });
      else eligible.push(id);
    }
    const live = await this.db.tx.issuedDocument.findMany({
      where: { studentId: { in: eligible }, kind: 'ID_CARD', revokedAt: null },
      select: { id: true, studentId: true, serialYear: true, serialNo: true },
    });
    const liveOf = new Map(live.map((l) => [l.studentId, l]));
    const serial = (l: { serialYear: number; serialNo: number }) =>
      formatDocumentSerial('ID_CARD', l.serialYear, l.serialNo);

    const alreadyIssued: IdCardIssueResult['alreadyIssued'] = [];
    const replaced: IdCardIssueResult['replaced'] = [];
    let toIssue = eligible;
    if (input.replace) {
      await this.issued.revokeMany(
        live.map((l) => l.id),
        'REPLACED',
        null,
      );
      for (const l of live) replaced.push({ studentId: l.studentId, serial: serial(l) });
    } else {
      toIssue = eligible.filter((id) => {
        const l = liveOf.get(id);
        if (l) alreadyIssued.push({ studentId: id, serial: serial(l) });
        return !l;
      });
    }
    const people = await this.data.people('ID_CARD', toIssue);
    const common = await this.data.common();
    const items: IssueItem[] = people.map((person) => ({
      studentId: person.student.id,
      data: documentDataFor(common, person),
      ...(input.replace && liveOf.get(person.student.id)
        ? { reissueOfId: liveOf.get(person.student.id)!.id }
        : {}),
    }));
    const rows = await this.issued.issue({
      kind: 'ID_CARD',
      template: { id: template.id, version: template.version },
      items,
      issuedOn: common.document.issueDate,
    });
    return {
      issued: rows.map((r) => ({ studentId: r.studentId, documentId: r.id, serial: r.serial })),
      alreadyIssued,
      skipped,
      replaced,
    };
  }

  /**
   * Reissue one ID card (P9-K): revoke it with the reason given and issue a new one from current
   * data with the same template's current version (a new serial and code, reissue_of set).
   */
  async reissue(id: string, input: ReissueDocumentInput): Promise<IssuedDocumentDetail> {
    const old = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: { kind: true, studentId: true, templateId: true },
    });
    if (!old) throw apiError(404, 'NOT_FOUND', 'No such document');
    if (old.kind !== 'ID_CARD') {
      throw apiError(
        422,
        'REISSUE_ELSEWHERE',
        'This kind of document is reissued from its own page',
        {
          kind: old.kind,
        },
      );
    }
    const template = await this.templates.forPrint(old.templateId, 'ID_CARD');
    const locked = await this.lockStudents([old.studentId]);
    const s = locked.get(old.studentId);
    if (!s || s.deleted) throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
    if (s.status !== 'ACTIVE') {
      throw apiError(422, 'NOT_ACTIVE', 'ID cards are for active students only', {
        studentIds: [old.studentId],
      });
    }
    await this.issued.revokeOne(id, input.reason, input.note ?? null);
    const [person] = await this.data.people('ID_CARD', [old.studentId]);
    if (!person) throw apiError(409, 'DEACTIVATED', 'The student was deactivated');
    const common = await this.data.common();
    const [row] = await this.issued.issue({
      kind: 'ID_CARD',
      template: { id: template.id, version: template.version },
      items: [{ studentId: old.studentId, data: documentDataFor(common, person), reissueOfId: id }],
      issuedOn: common.document.issueDate,
    });
    return this.issued.detail(row!.id);
  }

  /** The students' rows, locked in id order (status and deactivation). */
  private async lockStudents(ids: string[]) {
    if (ids.length === 0) return new Map<string, { status: string; deleted: boolean }>();
    const rows = await this.db.tx.$queryRaw<{ id: string; status: string; deleted: boolean }[]>`
      SELECT id, status::text AS status, deleted_at IS NOT NULL AS deleted
        FROM public.students WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    return new Map(rows.map((r) => [r.id, { status: r.status, deleted: r.deleted }]));
  }
}
