import { Injectable } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  formatDocumentSerial,
  sameBoardExam,
  OPEN_DOCUMENT_REQUEST_STATUSES,
  type CreateDocumentRequestInput,
  type DocumentRequestDetails,
  type DocumentRequestKind,
  type DocumentRequestsResponse,
  type DocumentRequestStatus,
  type DocumentRequestView,
  type TestimonialRequestDetails,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { staffNames } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { liveDocuments, lockStudent } from './leaving-common.js';

const select = {
  id: true,
  studentId: true,
  kind: true,
  status: true,
  details: true,
  rejectReason: true,
  requestedById: true,
  decidedById: true,
  decidedAt: true,
  issuedDocumentId: true,
  createdAt: true,
} satisfies Prisma.DocumentRequestSelect;
type Row = Prisma.DocumentRequestGetPayload<{ select: typeof select }>;

const OPEN = [...OPEN_DOCUMENT_REQUEST_STATUSES];
const isOpen = (s: DocumentRequestStatus) => (OPEN as DocumentRequestStatus[]).includes(s);
/** The office's list: the open ones all, the closed ones the latest this many. */
const CLOSED_SHOWN = 200;
/** A guardian sees their child's latest this many. */
const CHILD_SHOWN = 50;

/** Who reads the view: the office sees the asker's phone and the decider; a guardian neither. */
type Audience = 'office' | 'guardian';

const notFound = () => apiError(404, 'NOT_FOUND', 'No such request');

/**
 * TC and testimonial requests (workload item 2, DR-A; docs/documents.md → Requests). A linked
 * guardian asks (DR-1), the office (OWNER, ADMIN) approves or rejects with a reason, and issuing
 * the paper for the student through the existing TC wizard or testimonial form closes the open
 * request of its kind, in the issue's transaction. No fee yet (DR-B) and no SMS (DR-6). Locks: the
 * student's row first (as the TC issue takes it), then the request's.
 */
@Injectable()
export class DocumentRequestsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  // ── The guardian ──

  async childList(studentId: string): Promise<DocumentRequestsResponse> {
    await this.assertChild(studentId);
    const rows = await this.db.tx.documentRequest.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
      take: CHILD_SHOWN,
      select,
    });
    return { requests: await this.views(rows, 'guardian') };
  }

  async create(studentId: string, input: CreateDocumentRequestInput): Promise<DocumentRequestView> {
    await this.assertChild(studentId);
    const tx = this.db.tx;
    // One writer per student: a second request, or a TC being issued, waits for this one.
    await lockStudent(tx, studentId);
    if (input.kind === 'TC' && (await liveDocuments(tx, studentId, 'TC')).length > 0) {
      throw apiError(409, 'TC_EXISTS', 'The student has a TC already');
    }
    // A testimonial of that exam and year is live already: nothing left to issue (review of #123).
    if (input.kind === 'TESTIMONIAL') {
      const asked = input.details as TestimonialRequestDetails;
      const live = await liveDocuments(tx, studentId, 'TESTIMONIAL');
      if (
        live.some((l) =>
          sameExam((l.data as { testimonial?: { board?: unknown } }).testimonial?.board, asked),
        )
      ) {
        throw apiError(409, 'TESTIMONIAL_EXISTS', 'A testimonial of this exam and year is live');
      }
    }
    const open = await tx.documentRequest.findFirst({
      where: { studentId, kind: input.kind, status: { in: OPEN } },
      select: { id: true },
    });
    if (open) throw apiError(409, 'OPEN_EXISTS', 'A request of this kind is open already');
    const row = await tx.documentRequest.create({
      data: {
        tenantId: this.context.requireTenantId(),
        studentId,
        kind: input.kind,
        details: input.details as unknown as Prisma.InputJsonObject,
        requestedById: this.context.requirePrincipal().userId,
      },
      select,
    });
    await this.audit.record({
      entity: 'document_request',
      entityId: row.id,
      action: 'CREATE',
      newValues: auditValues(row),
    });
    return (await this.views([row], 'guardian'))[0]!;
  }

  /** The guardian withdraws it while the office has not decided (CANCELLED). */
  async cancel(studentId: string, id: string): Promise<DocumentRequestView> {
    await this.assertChild(studentId);
    const row = await this.locked(id);
    if (row.studentId !== studentId) throw notFound();
    if (row.status !== 'REQUESTED') throw notOpen(row.status, ['REQUESTED']);
    return this.change(row, { status: 'CANCELLED', ...this.decided() }, 'guardian');
  }

  // ── The office ──

  async list(status: 'open' | 'closed'): Promise<DocumentRequestsResponse> {
    const rows = await this.db.tx.documentRequest.findMany({
      where: status === 'open' ? { status: { in: OPEN } } : { status: { notIn: OPEN } },
      orderBy: status === 'open' ? { createdAt: 'asc' } : { updatedAt: 'desc' },
      ...(status === 'closed' ? { take: CLOSED_SHOWN } : {}),
      select,
    });
    return { requests: await this.views(rows, 'office') };
  }

  async one(id: string): Promise<DocumentRequestView> {
    const row = await this.db.tx.documentRequest.findFirst({ where: { id }, select });
    if (!row) throw notFound();
    return (await this.views([row], 'office'))[0]!;
  }

  async approve(id: string): Promise<DocumentRequestView> {
    const row = await this.locked(id);
    if (row.status !== 'REQUESTED') throw notOpen(row.status, ['REQUESTED']);
    return this.change(row, { status: 'APPROVED', ...this.decided() }, 'office');
  }

  /** Refused with a reason, before or after approval (never once issued). */
  async reject(id: string, reason: string): Promise<DocumentRequestView> {
    const row = await this.locked(id);
    if (!isOpen(row.status)) throw notOpen(row.status, OPEN);
    return this.change(
      row,
      { status: 'REJECTED', rejectReason: reason, ...this.decided() },
      'office',
    );
  }

  /**
   * Called by the TC and testimonial issue, in its transaction, after the student's lock: the
   * student's open request of this kind (approved or not: the office issuing is its decision) is
   * ISSUED with the paper. A testimonial closes the request it was issued from (`requestId`: it
   * must be that student's open one, else 409 REQUEST_NOT_OPEN), or else only one asking for the
   * same exam and year (review of #123: an SSC request is not answered by a JSC paper). Nothing
   * open: nothing to do.
   */
  async closeOnIssue(
    studentId: string,
    kind: DocumentRequestKind,
    issuedDocumentId: string,
    match: { requestId?: string | null; board?: { exam: string; year: number } } = {},
  ): Promise<void> {
    const open = await this.db.tx.documentRequest.findFirst({
      where: { studentId, kind, status: { in: OPEN } },
      select: { id: true, details: true },
    });
    if (match.requestId && open?.id !== match.requestId) {
      throw apiError(409, 'REQUEST_NOT_OPEN', 'The request is no longer open for this student');
    }
    if (!open) return;
    if (!match.requestId && match.board) {
      if (!sameExam(match.board, open.details as TestimonialRequestDetails)) return;
    }
    const row = await this.locked(open.id);
    if (!isOpen(row.status)) return;
    await this.change(
      row,
      { status: 'ISSUED', issuedDocumentId, ...(row.decidedAt ? {} : this.decided()) },
      'office',
    );
  }

  // ── Helpers ──

  private decided(): { decidedById: string; decidedAt: Date } {
    return { decidedById: this.context.requirePrincipal().userId, decidedAt: new Date() };
  }

  /** 404 unless the caller is a linked guardian of a student not deactivated. */
  private async assertChild(studentId: string): Promise<void> {
    const userId = this.context.requirePrincipal().userId;
    const link = await this.db.tx.studentGuardian.findFirst({
      where: { studentId, guardian: { userId }, student: { deletedAt: null } },
      select: { id: true },
    });
    if (!link) throw apiError(404, 'NOT_FOUND', 'Child not found');
  }

  private async locked(id: string): Promise<Row> {
    const [hit] = await this.db.tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM document_requests WHERE id = ${id}::uuid FOR UPDATE`;
    if (!hit) throw notFound();
    return this.db.tx.documentRequest.findUniqueOrThrow({ where: { id }, select });
  }

  private async change(
    row: Row,
    data: Prisma.DocumentRequestUncheckedUpdateInput,
    audience: Audience,
  ): Promise<DocumentRequestView> {
    const saved = await this.db.tx.documentRequest.update({ where: { id: row.id }, data, select });
    await this.audit.record({
      entity: 'document_request',
      entityId: row.id,
      action: 'UPDATE',
      oldValues: auditValues(row),
      newValues: auditValues(saved),
    });
    return (await this.views([saved], audience))[0]!;
  }

  /**
   * A guardian sees who asked by name only and never who decided: a child's other guardian's phone
   * and the office's staff stay with the office (security review of #123).
   */
  private async views(rows: Row[], audience: Audience): Promise<DocumentRequestView[]> {
    const office = audience === 'office';
    if (rows.length === 0) return [];
    const tx = this.db.tx;
    const studentIds = [...new Set(rows.map((r) => r.studentId))];
    // Names this institute keeps, never the global users row (decision #5): a request's asker is
    // a guardian (only guardians create requests), its decider is staff.
    const askerIds = [...new Set(rows.map((r) => r.requestedById).filter((u) => u !== null))];
    const deciderIds = [...new Set(rows.map((r) => r.decidedById).filter((u) => u !== null))];
    const paperIds = rows.map((r) => r.issuedDocumentId).filter((p) => p !== null);
    const [students, askers, deciders, papers] = await Promise.all([
      tx.student.findMany({
        where: { id: { in: studentIds } },
        select: {
          id: true,
          studentCode: true,
          nameBn: true,
          nameEn: true,
          enrolments: {
            where: { academicYear: { isCurrent: true } },
            take: 1,
            select: {
              roll: true,
              classLevel: { select: { nameBn: true, nameEn: true } },
              section: { select: { name: true } },
            },
          },
        },
      }),
      askerIds.length
        ? tx.guardian.findMany({
            where: { userId: { in: askerIds } },
            select: { userId: true, nameBn: true, nameEn: true, phone: true },
          })
        : [],
      staffNames(tx, deciderIds),
      paperIds.length
        ? tx.issuedDocument.findMany({
            where: { id: { in: paperIds } },
            select: { id: true, kind: true, serialYear: true, serialNo: true },
          })
        : [],
    ]);
    const studentOf = new Map(students.map((s) => [s.id, s]));
    const askerOf = new Map(
      askers.map((g) => [
        g.userId!,
        { name: g.nameEn ?? g.nameBn ?? '', nameBn: g.nameBn, phone: g.phone },
      ]),
    );
    const paperOf = new Map(papers.map((p) => [p.id, p]));
    return rows.map((r) => {
      const s = studentOf.get(r.studentId)!;
      const e = s.enrolments[0];
      const by = r.requestedById ? askerOf.get(r.requestedById) : undefined;
      const decider = r.decidedById ? deciders.get(r.decidedById) : undefined;
      const paper = r.issuedDocumentId ? paperOf.get(r.issuedDocumentId) : undefined;
      return {
        id: r.id,
        ...({ kind: r.kind, details: r.details } as DocumentRequestDetails),
        status: r.status,
        student: {
          id: s.id,
          code: s.studentCode,
          nameBn: s.nameBn,
          nameEn: s.nameEn,
          classBn: e?.classLevel.nameBn ?? null,
          classEn: e?.classLevel.nameEn ?? null,
          sectionName: e?.section?.name ?? null,
          roll: e?.roll ?? null,
        },
        rejectReason: r.rejectReason,
        requestedBy: by
          ? { name: by.name, nameBn: by.nameBn, phone: office ? by.phone : null }
          : null,
        requestedAt: r.createdAt.toISOString(),
        decidedBy: office && decider ? { name: decider.name, nameBn: decider.nameBn } : null,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        issued: paper
          ? {
              id: paper.id,
              serial: formatDocumentSerial(
                paper.kind as 'TC' | 'TESTIMONIAL',
                paper.serialYear,
                paper.serialNo,
              ),
            }
          : null,
      };
    });
  }
}

/** A paper's board exam and a request's: the same exam (aliases folded) and year. */
function sameExam(board: unknown, asked: TestimonialRequestDetails): boolean {
  const b = board as { exam?: unknown; year?: unknown; registrationNo?: unknown } | undefined;
  if (!b || typeof b.exam !== 'string' || typeof b.year !== 'number') return false;
  return sameBoardExam(
    {
      exam: b.exam,
      year: b.year,
      registrationNo: typeof b.registrationNo === 'string' ? b.registrationNo : null,
    },
    asked,
  );
}

function notOpen(status: DocumentRequestStatus, expected: readonly DocumentRequestStatus[]) {
  return apiError(409, 'NOT_OPEN', `The request is ${status}, not ${expected.join(' or ')}`, {
    status,
  });
}

function auditValues(row: Row): Prisma.InputJsonObject {
  return {
    studentId: row.studentId,
    kind: row.kind,
    status: row.status,
    details: row.details as Prisma.InputJsonObject,
    rejectReason: row.rejectReason,
    decidedById: row.decidedById,
    issuedDocumentId: row.issuedDocumentId,
  };
}
