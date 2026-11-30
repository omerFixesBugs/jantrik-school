import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type DocumentRevokeReason as DbRevokeReason } from '@jantrik/db';
import {
  REGISTER_PAGE_SIZE,
  dateFromDb,
  dateToDb,
  documentState,
  formatDocumentSerial,
  publicDocumentText,
  todayAt,
  type DocumentData,
  type DocumentRevokeReason,
  type IsoDate,
  type IssuedDocumentDetail,
  type IssuedDocumentItem,
  type IssuedDocumentPage,
  type IssuedDocumentPrint,
  type Layout,
  type PrintTemplate,
  type IssuedRegisterQuery,
  type RegisteredDocumentKind,
  type RevokeDocumentInput,
  type Sheet,
  type SnapshotImageRefs,
  type SnapshotImages,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Clock } from '../common/clock.js';
import { RequestContext } from '../common/request-context.js';
import { ExamDocumentsReader } from '../exams/exam-documents-reader.js';
import { FILE_STORE, type FileStore } from '../files/file-store.js';
import { staffNames, staffRef } from '../staff/staff.module.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentCodes, type DocumentCode } from './document-codes.js';
import { newDocumentId, reserveSerials } from './serials.js';

/** One document to issue: its student, the snapshot and the public fields (S32). */
export interface IssueItem {
  studentId: string;
  data: DocumentData;
  examId?: string;
  /** The live document of this student this one replaces (a reissue), already revoked. */
  reissueOfId?: string;
  /** More facts for the issue's audit row (a TC's dues override and balance, P9b); never the code. */
  audit?: Record<string, string | number | boolean | null>;
  /** The class at issue the public page shows, when it is not the enrolment's (a TC's printed class). */
  classAtIssue?: { bn: string; en: string };
}

export interface IssuedRow {
  id: string;
  studentId: string;
  serial: string;
  code: DocumentCode;
  /** The snapshot as stored (P9b prints a new paper from it at once). */
  data: DocumentData;
}

const SERIAL_SEARCH = /^(ID|TC|TM|MS)-(\d{4})-(\d{1,8})$/i;
const SERIAL_KIND: Record<string, RegisteredDocumentKind> = {
  ID: 'ID_CARD',
  TC: 'TC',
  TM: 'TESTIMONIAL',
  MS: 'MARKSHEET',
};
/** The duplicate mark in a template's language (P9-J). */
const DUPLICATE_MARK = { bn: 'অনুলিপি', en: 'Duplicate' } as const;

const listSelect = {
  id: true,
  kind: true,
  serialYear: true,
  serialNo: true,
  studentNameBn: true,
  studentNameEn: true,
  classLabelBn: true,
  classLabelEn: true,
  issuedOn: true,
  issuedById: true,
  printCount: true,
  lastPrintedAt: true,
  revokedAt: true,
  revokeReason: true,
  student: {
    select: {
      id: true,
      studentCode: true,
      nameBn: true,
      nameEn: true,
      status: true,
      deletedAt: true,
    },
  },
} as const satisfies Prisma.IssuedDocumentSelect;

type ListRow = Prisma.IssuedDocumentGetPayload<{ select: typeof listSelect }>;

/**
 * The public fields copied into the row at issue (S32): names and class at issue, without bidi or
 * other hidden characters, so nothing an institute typed can reorder or hide what the public page
 * shows (review of #56, 7).
 */
export function publicFields(data: DocumentData) {
  const e = data.enrolment;
  const label = (cls: string | null | undefined) =>
    cls ? publicDocumentText(e?.section ? `${cls}, ${e.section}` : cls, 120) : null;
  return {
    studentNameBn: publicDocumentText(data.student.nameBn, 200),
    studentNameEn: publicDocumentText(data.student.nameEn, 200),
    classLabelBn: label(e?.classBn),
    classLabelEn: label(e?.classEn),
  };
}

/**
 * The issued documents register (sprint 1 P9a, docs/documents.md → The register): issue with
 * gap-free serials and a snapshot of what was printed, the register's list and detail, print
 * again (the same serial and QR), revoke and reissue. Every issue, revocation and print is
 * audited; the verification code never is (nor logged, nor stored: only its SHA-256).
 */
@Injectable()
export class IssuedDocumentsService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly clock: Clock,
    private readonly codes: DocumentCodes,
    private readonly audit: AuditService,
    @Inject(FILE_STORE) private readonly files: FileStore,
    private readonly exams: ExamDocumentsReader,
  ) {}

  private get tenantId() {
    return this.context.requireTenantId();
  }

  private get userId(): string | null {
    return this.context.principal?.userId ?? null;
  }

  /** Today in the institute's time zone (the issue date and the serial's year). */
  async today(): Promise<IsoDate> {
    const tenant = await this.db.tx.tenant.findFirstOrThrow({
      where: { id: this.tenantId },
      select: { timezone: true },
    });
    return todayAt(tenant.timezone, this.clock.now());
  }

  // ── Issue ────────────────────────────────────────────────────────────────────────────────

  /**
   * Issue `items` of one kind with one template version, in the request transaction: a block of
   * serials in one statement, ids made here, codes derived from them, one insert, one audit row
   * each. Returns each row with its code (for the QR; never stored).
   */
  async issue(input: {
    kind: RegisteredDocumentKind;
    template: { id: string; version: number };
    items: IssueItem[];
    issuedOn: IsoDate;
  }): Promise<IssuedRow[]> {
    const { kind, items, issuedOn } = input;
    if (items.length === 0) return [];
    const year = Number(issuedOn.slice(0, 4));
    const first = await reserveSerials(this.db.tx, this.tenantId, kind, year, items.length);
    const rows = items.map((item, i) => {
      const id = newDocumentId();
      const serialNo = first + i;
      const serial = formatDocumentSerial(kind, year, serialNo);
      const data = snapshotOf(item.data, serial, issuedOn);
      return { id, item, serialNo, serial, data, code: this.codes.forDocument(id) };
    });
    try {
      await this.db.tx.issuedDocument.createMany({
        data: rows.map(({ id, item, serialNo, data, code }) => ({
          id,
          tenantId: this.tenantId,
          kind,
          studentId: item.studentId,
          templateId: input.template.id,
          templateVersion: input.template.version,
          serialYear: year,
          serialNo,
          verifyCodeHash: new Uint8Array(code.hash),
          codeKeyFp: this.codes.fingerprint,
          examId: item.examId ?? null,
          // The snapshot: everything printed, with the serial; never the code (P9-C).
          data: data as unknown as Prisma.InputJsonValue,
          ...publicFields(item.data),
          ...(item.classAtIssue
            ? {
                classLabelBn: publicDocumentText(item.classAtIssue.bn, 120),
                classLabelEn: publicDocumentText(item.classAtIssue.en, 120),
              }
            : {}),
          issuedOn: dateToDb(issuedOn),
          issuedById: this.userId,
          reissueOfId: item.reissueOfId ?? null,
        })),
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Another issue for one of these students committed first (one live card or TC).
        throw apiError(409, 'ALREADY_ISSUED', 'A live document was issued meanwhile; reload');
      }
      throw error;
    }
    for (const r of rows) {
      await this.audit.record({
        entity: 'issued_document',
        entityId: r.id,
        action: 'CREATE',
        newValues: {
          kind,
          serial: r.serial,
          studentId: r.item.studentId,
          templateId: input.template.id,
          templateVersion: input.template.version,
          reissueOfId: r.item.reissueOfId ?? null,
          ...(r.item.examId ? { examId: r.item.examId } : {}),
          ...r.item.audit,
        },
      });
    }
    return rows.map((r) => ({
      id: r.id,
      studentId: r.item.studentId,
      serial: r.serial,
      code: r.code,
      data: r.data,
    }));
  }

  /**
   * The paper of a document just issued (sprint 1 P9b: a TC or testimonial prints at once): its
   * snapshot with the code's text, the template version it was issued with, its QR address. The
   * issue itself is its first print (print_count 1), so nothing more is counted.
   */
  async firstPrint(
    kind: RegisteredDocumentKind,
    row: IssuedRow,
    template: PrintTemplate,
  ): Promise<IssuedDocumentPrint> {
    const prepared = await this.printable(row.id, row.data, null);
    return {
      id: row.id,
      kind,
      serial: row.serial,
      template,
      data: prepared.data,
      verifyUrl: prepared.verifyUrl,
      duplicate: false,
      unchanged: prepared.unchanged,
      printCount: 1,
    };
  }

  /**
   * Revoke live documents (by id) in the request transaction, conditionally: only those still
   * live change (two revocations of one: the second sees it revoked). Returns the ids revoked.
   */
  async revokeMany(
    ids: string[],
    reason: DocumentRevokeReason,
    note: string | null,
  ): Promise<string[]> {
    if (ids.length === 0) return [];
    const now = this.clock.now();
    const done = await this.db.tx.$queryRaw<
      { id: string; serial_year: number; serial_no: number; kind: string }[]
    >`
      UPDATE public.issued_documents
         SET revoked_at = ${now}, revoke_reason = ${reason}::public.document_revoke_reason,
             revoke_note = ${note}, revoked_by_id = ${this.userId}::uuid, updated_at = ${now}
       WHERE id = ANY(${ids}::uuid[]) AND revoked_at IS NULL
      RETURNING id, serial_year, serial_no, kind::text AS kind`;
    for (const r of done) {
      await this.audit.record({
        entity: 'issued_document',
        entityId: r.id,
        action: 'UPDATE',
        newValues: {
          revoked: true,
          revokeReason: reason,
          serial: formatDocumentSerial(
            r.kind as RegisteredDocumentKind,
            r.serial_year,
            r.serial_no,
          ),
        },
      });
    }
    return done.map((r) => r.id);
  }

  // ── The register ─────────────────────────────────────────────────────────────────────────

  async list(query: IssuedRegisterQuery): Promise<IssuedDocumentPage> {
    const and: Prisma.IssuedDocumentWhereInput[] = [];
    if (query.kind) and.push({ kind: query.kind });
    if (query.year) and.push({ serialYear: query.year });
    if (query.studentId) and.push({ studentId: query.studentId });
    if (query.state) and.push(stateWhere(query.state));
    if (query.q) {
      const serial = SERIAL_SEARCH.exec(query.q);
      if (serial) {
        and.push({
          kind: SERIAL_KIND[serial[1]!.toUpperCase()]!,
          serialYear: Number(serial[2]),
          serialNo: Number(serial[3]),
        });
      } else {
        and.push({
          OR: [
            { studentNameBn: { contains: query.q, mode: 'insensitive' } },
            { studentNameEn: { contains: query.q, mode: 'insensitive' } },
            { student: { studentCode: { equals: query.q, mode: 'insensitive' } } },
          ],
        });
      }
    }
    const where: Prisma.IssuedDocumentWhereInput = { AND: and };
    const total = await this.db.tx.issuedDocument.count({ where });
    const rows = await this.db.tx.issuedDocument.findMany({
      where,
      select: listSelect,
      orderBy: [{ issuedOn: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * REGISTER_PAGE_SIZE,
      take: REGISTER_PAGE_SIZE,
    });
    const names = await staffNames(this.db.tx, [
      ...new Set(rows.flatMap((r) => (r.issuedById ? [r.issuedById] : []))),
    ]);
    const changed = await this.changedSinceIssue(
      rows.filter((r) => r.kind === 'MARKSHEET').map((r) => r.id),
    );
    return {
      items: rows.map((r) => item(r, names, changed)),
      page: query.page,
      pageSize: REGISTER_PAGE_SIZE,
      total,
    };
  }

  async detail(id: string): Promise<IssuedDocumentDetail> {
    const row = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: {
        ...listSelect,
        templateId: true,
        templateVersion: true,
        data: true,
        revokeNote: true,
        revokedById: true,
        reissueOf: { select: { id: true, kind: true, serialYear: true, serialNo: true } },
        reissuedAs: { select: { id: true, kind: true, serialYear: true, serialNo: true } },
      },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such document');
    const names = await staffNames(
      this.db.tx,
      [row.issuedById, row.revokedById].filter((x): x is string => !!x),
    );
    const changed = await this.changedSinceIssue(row.kind === 'MARKSHEET' ? [row.id] : []);
    const link = (l: { id: string; kind: string; serialYear: number; serialNo: number } | null) =>
      l
        ? {
            id: l.id,
            serial: formatDocumentSerial(
              l.kind as RegisteredDocumentKind,
              l.serialYear,
              l.serialNo,
            ),
          }
        : null;
    return {
      ...item(row, names, changed),
      templateId: row.templateId,
      templateVersion: row.templateVersion,
      data: row.data as unknown as DocumentData,
      revokeNote: row.revokeNote,
      revokedBy: row.revokedById ? staffRef(names, row.revokedById) : null,
      reissueOf: link(row.reissueOf),
      reissuedAs: link(row.reissuedAs),
    };
  }

  /**
   * The marksheets (by id) whose class was republished or unpublished since issue (P9-O,
   * computed): the snapshot's class and published version against the class's now, through the
   * exams module's reader. Only the two numbers are read out of each snapshot.
   */
  private async changedSinceIssue(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const snapshots = await this.db.tx.$queryRaw<
      { id: string; exam_class_id: string | null; version: number | null }[]
    >`
      SELECT id, data->'marksheet'->>'examClassId' AS exam_class_id,
             (data->'marksheet'->>'publishedVersion')::int AS version
        FROM public.issued_documents
       WHERE id = ANY(${ids}::uuid[]) AND kind = 'MARKSHEET'`;
    const now = await this.exams.publications(
      snapshots.flatMap((r) => (r.exam_class_id ? [r.exam_class_id] : [])),
    );
    return new Set(
      snapshots
        .filter((r) => {
          const p = r.exam_class_id ? now.get(r.exam_class_id) : undefined;
          return !p || !p.isPublished || r.version === null || p.publishedVersion > r.version;
        })
        .map((r) => r.id),
    );
  }

  // ── Print again ──────────────────────────────────────────────────────────────────────────

  /**
   * One more print of exactly what was issued (P9-J): the snapshot, the version's layout, the same
   * serial and QR. Refused for a revoked or no longer valid document, and when the code key
   * changed since issue (the QR would not verify: reissue instead).
   */
  async print(id: string): Promise<IssuedDocumentPrint> {
    const row = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: {
        id: true,
        kind: true,
        serialYear: true,
        serialNo: true,
        templateId: true,
        templateVersion: true,
        data: true,
        codeKeyFp: true,
        issuedOn: true,
        revokedAt: true,
        student: { select: { status: true, deletedAt: true } },
        version: true,
        printCount: true,
      },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such document');
    const kind = row.kind as RegisteredDocumentKind;
    const state = documentState(kind, {
      revoked: row.revokedAt !== null,
      status: row.student.status,
      deactivated: row.student.deletedAt !== null,
    });
    if (state.state === 'REVOKED') {
      throw apiError(409, 'DOCUMENT_REVOKED', 'This document was revoked; reissue it instead');
    }
    if (state.state === 'NOT_VALID') {
      throw apiError(409, 'DOCUMENT_NOT_VALID', 'This document is no longer valid', {
        why: state.why,
      });
    }
    if (row.codeKeyFp !== this.codes.fingerprint) {
      throw apiError(409, 'CODE_KEY_CHANGED', 'Its QR cannot be printed again; reissue it instead');
    }
    const counted = await this.countPrints([row.id]);
    if (counted.length === 0) {
      throw apiError(409, 'DOCUMENT_REVOKED', 'This document was revoked; reissue it instead');
    }
    const template = await this.db.tx.documentTemplate.findFirstOrThrow({
      where: { id: row.templateId },
      select: { name: true },
    });
    const v = row.version;
    const today = await this.today();
    const issuedOn = dateFromDb(row.issuedOn);
    const duplicate = issuedOn < today;
    const printTemplate: PrintTemplate = {
      id: row.templateId,
      version: row.templateVersion,
      kind,
      name: template.name,
      locale: v.locale,
      page: v.page,
      orientation: v.orientation,
      sheet: v.sheet as unknown as Sheet | null,
      front: v.front as unknown as Layout,
      back: v.back as unknown as Layout | null,
    };
    const prepared = await this.printable(row.id, row.data, duplicate ? v.locale : null);
    return {
      id: row.id,
      kind,
      serial: formatDocumentSerial(kind, row.serialYear, row.serialNo),
      template: printTemplate,
      data: prepared.data,
      verifyUrl: prepared.verifyUrl,
      duplicate,
      unchanged: prepared.unchanged,
      printCount: row.printCount + 1,
    };
  }

  /**
   * The snapshot as printed: the code's text (for a template that prints it, P9-R), the duplicate
   * mark when given, and which of its images are still the same files.
   */
  async printable(
    id: string,
    snapshot: unknown,
    duplicateIn: 'bn' | 'en' | null,
  ): Promise<{ data: DocumentData; verifyUrl: string; unchanged: SnapshotImages }> {
    const data = snapshot as DocumentData;
    const code = this.codes.forDocument(id);
    return {
      data: {
        ...data,
        document: {
          ...data.document,
          verifyCode: code.text,
          duplicateMark: duplicateIn ? DUPLICATE_MARK[duplicateIn] : null,
        },
      },
      verifyUrl: code.url,
      unchanged: await this.unchanged(data.images),
    };
  }

  /** Whether each image the snapshot names is still that very file (its id and hash). */
  async unchanged(images: SnapshotImageRefs): Promise<SnapshotImages> {
    const refs = Object.values(images).filter((r): r is NonNullable<typeof r> => !!r);
    const metas = new Map(
      (await this.files.metaMany(refs.map((r) => r.fileId))).map((m) => [m.id, m.sha256]),
    );
    const same = (ref: SnapshotImageRefs[keyof SnapshotImages]) =>
      !!ref && metas.get(ref.fileId) === ref.sha256;
    return {
      photo: same(images.photo),
      logo: same(images.logo),
      signature: same(images.signature),
      seal: same(images.seal),
    };
  }

  /** Count one print of each live document (print_count + 1, who and when), audited. */
  async countPrints(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const now = this.clock.now();
    const done = await this.db.tx.$queryRaw<{ id: string; print_count: number }[]>`
      UPDATE public.issued_documents
         SET print_count = print_count + 1, last_printed_at = ${now},
             last_printed_by_id = ${this.userId}::uuid, updated_at = ${now}
       WHERE id = ANY(${ids}::uuid[]) AND revoked_at IS NULL
      RETURNING id, print_count`;
    for (const r of done) {
      await this.audit.record({
        entity: 'issued_document',
        entityId: r.id,
        action: 'UPDATE',
        newValues: { printCount: r.print_count },
      });
    }
    return done.map((r) => r.id);
  }

  // ── Revoke ───────────────────────────────────────────────────────────────────────────────

  async revoke(id: string, input: RevokeDocumentInput): Promise<IssuedDocumentDetail> {
    await this.revokeOne(id, input.reason, input.note ?? null);
    return this.detail(id);
  }

  /** Revoke one live document; 404 when unknown, 409 ALREADY_REVOKED when it was already. */
  async revokeOne(
    id: string,
    reason: DocumentRevokeReason,
    note: string | null,
  ): Promise<{ kind: RegisteredDocumentKind; studentId: string; templateId: string }> {
    const row = await this.db.tx.issuedDocument.findFirst({
      where: { id },
      select: { kind: true, studentId: true, templateId: true },
    });
    if (!row) throw apiError(404, 'NOT_FOUND', 'No such document');
    const done = await this.revokeMany([id], reason, note);
    if (done.length === 0) {
      throw apiError(409, 'ALREADY_REVOKED', 'This document was already revoked');
    }
    return { ...row, kind: row.kind as RegisteredDocumentKind };
  }
}

/** The register's states as a filter (the same rule as documentState, P9-I). */
function stateWhere(state: 'VALID' | 'REVOKED' | 'NOT_VALID'): Prisma.IssuedDocumentWhereInput {
  if (state === 'REVOKED') return { revokedAt: { not: null } };
  const validWhile: Prisma.IssuedDocumentWhereInput[] = [
    { kind: 'ID_CARD', student: { status: 'ACTIVE' } },
    { kind: 'TC', student: { status: { not: 'ACTIVE' } } },
    { kind: { in: ['TESTIMONIAL', 'MARKSHEET'] } },
  ];
  if (state === 'VALID') {
    return { revokedAt: null, student: { deletedAt: null }, OR: validWhile };
  }
  return {
    revokedAt: null,
    OR: [
      { student: { deletedAt: { not: null } } },
      { kind: 'ID_CARD', student: { status: { not: 'ACTIVE' } } },
      { kind: 'TC', student: { status: 'ACTIVE' } },
    ],
  };
}

function item(
  r: ListRow,
  names: Map<string, { name: string; nameBn: string | null }>,
  changed: ReadonlySet<string>,
): IssuedDocumentItem {
  const kind = r.kind as RegisteredDocumentKind;
  return {
    id: r.id,
    kind,
    serial: formatDocumentSerial(kind, r.serialYear, r.serialNo),
    student: {
      id: r.student.id,
      code: r.student.studentCode,
      nameBn: r.student.nameBn,
      nameEn: r.student.nameEn,
    },
    nameBn: r.studentNameBn,
    nameEn: r.studentNameEn,
    classAtIssue: { bn: r.classLabelBn, en: r.classLabelEn },
    issuedOn: dateFromDb(r.issuedOn),
    issuedBy: r.issuedById ? staffRef(names, r.issuedById) : null,
    state: documentState(kind, {
      revoked: r.revokedAt !== null,
      status: r.student.status,
      deactivated: r.student.deletedAt !== null,
    }),
    printCount: r.printCount,
    lastPrintedAt: r.lastPrintedAt?.toISOString() ?? null,
    revokedAt: r.revokedAt?.toISOString() ?? null,
    revokeReason: (r.revokeReason as DbRevokeReason | null) ?? null,
    changedSinceIssue: changed.has(r.id),
  };
}

/** What the row keeps: the data as printed, with its serial and issue date; never the code. */
function snapshotOf(data: DocumentData, serial: string, issuedOn: IsoDate): DocumentData {
  return {
    ...data,
    document: {
      ...data.document,
      issueDate: issuedOn,
      serial,
      verifyCode: null,
      duplicateMark: null,
    },
  };
}
