import { Injectable } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  OMR_LIMITS,
  OMR_SET_CODES,
  PAPER_SET_CODES,
  checkOmrRows,
  dateFromDb,
  omrScanState,
  omrSetOfPaper,
  readOmrCsv,
  scoreOmr,
  type ExamStatus,
  type MarkCell,
  type MarkSheetStatus,
  type OmrConfirm,
  type OmrConfirmResult,
  type OmrCsvPreview,
  type OmrKeyInUse,
  type OmrKeySource,
  type OmrKeyInfo,
  type OmrKeyUse,
  type OmrKeyView,
  type OmrKeysFromPaper,
  type OmrPaperRef,
  type OmrPrintView,
  type OmrRescore,
  type OmrRescoreResult,
  type OmrResultsView,
  type OmrScanView,
  type OmrSectionRef,
  type OmrSetCode,
  type OmrSource,
  type OmrStudentRef,
  type OmrSubjectView,
  type PaperSetCode,
  type SaveOmrKey,
} from '@jantrik/shared';
import { AuditService, type AuditEntry } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { RequestContext } from '../../common/request-context.js';
import { DocumentDataService } from '../../documents/document-data.service.js';
import { staffNames, staffRef } from '../../staff/staff.module.js';
import { Db } from '../../tenancy/db.service.js';
import { ExamAccessService, type ExamCaller } from '../exam-access.service.js';
import { ExamRosterService, sits } from '../marks/exam-roster.service.js';
import { MarkSheetService } from '../marks/mark-sheet.service.js';

/** The exam subject the OMR screens hang on, with what the checks and the views need. */
const EXAM_SUBJECT = {
  id: true,
  examId: true,
  subjectId: true,
  classLevelId: true,
  studyGroupId: true,
  isElective: true,
  examClass: {
    select: {
      exam: {
        select: {
          id: true,
          nameBn: true,
          nameEn: true,
          status: true,
          startsOn: true,
          endsOn: true,
          academicYearId: true,
          academicYear: { select: { name: true } },
        },
      },
      classLevel: { select: { id: true, nameBn: true, nameEn: true } },
    },
  },
  subject: { select: { id: true, code: true, nameBn: true, nameEn: true } },
  components: {
    orderBy: { sortOrder: 'asc' },
    select: { key: true, kind: true, nameBn: true, nameEn: true, fullMarks: true },
  },
} as const satisfies Prisma.ExamSubjectSelect;

type ExamSubjectRow = Prisma.ExamSubjectGetPayload<{ select: typeof EXAM_SUBJECT }>;
type Part = ExamSubjectRow['components'][number];

const KEY = {
  id: true,
  partKey: true,
  setCode: true,
  questionCount: true,
  answers: true,
  source: true,
  updatedAt: true,
  updatedById: true,
} as const satisfies Prisma.OmrKeySelect;

type KeyRow = Prisma.OmrKeyGetPayload<{ select: typeof KEY }>;

/** The exam subject, the caller, and the sections whose results they may enter. */
interface Loaded {
  caller: ExamCaller;
  es: ExamSubjectRow;
  /** Null: every section of the class (OWNER/ADMIN); else the teacher's own (ET-3a.5). */
  sectionIds: Set<string> | null;
  /**
   * The keys and the papers' answers (ET-3a.5): OWNER/ADMIN, or a teacher of the subject in an
   * ACTIVE section of the exam's class and year, as the question papers require.
   */
  seesKeys: boolean;
}

const sameAnswers = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** A key's version as the screens send it back (ISO, as `toISOString` writes it). */
const stampOf = (row: { updatedAt: Date } | null | undefined) =>
  row ? row.updatedAt.toISOString() : null;
const sameStamp = (sent: string | null | undefined, row: KeyRow | null | undefined) =>
  (sent ? new Date(sent).toISOString() : null) === stampOf(row);

/**
 * OMR sheets (exam tools part 3a, docs/exams.md → OMR sheets): an exam subject's answer keys per
 * MCQ part and set (typed, or copied from its locked question paper, ET-3a.9), the results typed
 * or imported from a CSV, scored against the keys (ET-3a.3) and written into the MCQ part through
 * the marks sheet's save (`MarkSheetService.savePart`: its access, locks, `submissionId` and
 * audit; refused when the sheet is submitted or locked, ET-3a.6), and the sheets' print. Who:
 * OWNER/ADMIN, and the subject's teachers (keys: a section of the exam's class and year; results
 * and print: their own section, the marks sheet's rule; ET-3a.5). Every write is audited
 * (`omr_key`, `omr_scan`, and the sheet's `exam_mark_sheet`).
 */
@Injectable()
export class OmrService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly access: ExamAccessService,
    private readonly audit: AuditService,
    private readonly roster: ExamRosterService,
    private readonly marks: MarkSheetService,
    private readonly documentData: DocumentDataService,
  ) {}

  private get tenantId(): string {
    return this.context.requireTenantId();
  }

  // ─────────────────────────── The subject and its keys ───────────────────────────

  /** GET /exams/:id/subjects/:examSubjectId/omr. */
  async overview(examId: string, examSubjectId: string): Promise<OmrSubjectView> {
    return this.view(await this.load(examId, examSubjectId));
  }

  /** PUT …/omr/keys: one set's key of an MCQ part, from the `updatedAt` it was read with. */
  async saveKey(examId: string, examSubjectId: string, input: SaveOmrKey): Promise<OmrSubjectView> {
    const loaded = this.keysAllowed(await this.load(examId, examSubjectId));
    const tx = this.db.tx;
    await this.lockExam(examId, 'keys');
    const part = this.mcqPart(loaded.es, input.partKey);
    await this.lockKeys(loaded.es.id, part.key);
    await this.lockKeyRows(loaded.es.id, part.key, 'UPDATE');
    const current = await tx.omrKey.findUnique({
      where: {
        tenantId_examSubjectId_partKey_setCode: {
          tenantId: this.tenantId,
          examSubjectId,
          partKey: part.key,
          setCode: input.setCode,
        },
      },
      select: KEY,
    });
    if (!sameStamp(input.updatedAt, current)) {
      throw apiError(409, 'STALE', 'Someone changed this key meanwhile', {
        key: current ? (await this.keyViews([current]))[0] : null,
      });
    }
    if (current && sameAnswers(current.answers, input.answers)) {
      return this.view(loaded);
    }
    if (current) {
      await this.keyFree(loaded.es, part.key, [{ before: current, count: input.answers.length }]);
    }
    const data = {
      questionCount: input.answers.length,
      answers: input.answers,
      source: 'TYPED' as const,
      updatedById: loaded.caller.userId,
    };
    const saved = current
      ? await tx.omrKey.update({ where: { id: current.id }, data, select: KEY })
      : await tx.omrKey.create({
          data: {
            tenantId: this.tenantId,
            examSubjectId,
            partKey: part.key,
            setCode: input.setCode,
            ...data,
          },
          select: KEY,
        });
    await this.audit.record({
      entity: 'omr_key',
      entityId: saved.id,
      action: current ? 'UPDATE' : 'CREATE',
      ...(current
        ? { oldValues: { questionCount: current.questionCount, source: current.source } }
        : {}),
      newValues: {
        examSubjectId,
        partKey: part.key,
        setCode: input.setCode,
        questionCount: saved.questionCount,
        source: 'TYPED',
        changed: keyChanges(current?.answers ?? [], saved.answers),
      },
    });
    return this.view(loaded);
  }

  /**
   * POST …/omr/keys/from-paper (ET-3a.9): every set's key of the exam subject's locked paper into
   * the part, each in its set's order. Reading a paper's keys is audited like its print (who, which
   * paper, its version). The paper is read FOR SHARE, so an unlock waits.
   */
  async keysFromPaper(
    examId: string,
    examSubjectId: string,
    input: OmrKeysFromPaper,
  ): Promise<OmrSubjectView> {
    const loaded = this.keysAllowed(await this.load(examId, examSubjectId));
    const tx = this.db.tx;
    await this.lockExam(examId, 'keys');
    const part = this.mcqPart(loaded.es, input.partKey);
    await tx.$queryRaw`SELECT id FROM question_papers WHERE id = ${input.paperId}::uuid FOR SHARE`;
    const paper = await tx.questionPaper.findFirst({
      where: { id: input.paperId, examSubjectId },
      select: { id: true, status: true, coveredParts: true, version: true },
    });
    if (!paper) throw apiError(404, 'NOT_FOUND', 'Paper not found');
    if (paper.status !== 'LOCKED') {
      throw apiError(409, 'NOT_LOCKED', 'Only a locked paper has its sets and keys');
    }
    if (!paper.coveredParts.includes(part.key)) {
      throw apiError(422, 'PAPER_NOT_FOR_PART', 'The paper is not for this part');
    }
    const mcqKeys = new Set(this.mcqParts(loaded.es).map((p) => p.key));
    if (paper.coveredParts.filter((k) => mcqKeys.has(k)).length > 1) {
      throw apiError(
        422,
        'PAPER_MANY_MCQ_PARTS',
        "The paper covers more than one MCQ part: type each part's key",
      );
    }
    const sets = await tx.questionPaperSet.findMany({
      where: { paperId: paper.id },
      select: { setCode: true, answers: true },
    });
    const count = (sets[0]?.answers as number[] | undefined)?.length ?? 0;
    if (count === 0) throw apiError(422, 'PAPER_NO_MCQ', 'The paper has no MCQs');
    if (count > OMR_LIMITS.questions) {
      throw apiError(422, 'TOO_MANY_QUESTIONS', 'An OMR sheet takes at most 100 questions', {
        max: OMR_LIMITS.questions,
      });
    }
    await this.lockKeys(loaded.es.id, part.key);
    await this.lockKeyRows(loaded.es.id, part.key, 'UPDATE');
    const current = await tx.omrKey.findMany({
      where: { examSubjectId, partKey: part.key },
      select: KEY,
    });
    const sent = new Map(input.keys.map((k) => [k.setCode, k.updatedAt]));
    const bySet = new Map(current.map((k) => [k.setCode, k]));
    const wanted = sets
      .map((s) => ({ setCode: omrSetOfPaper(s.setCode as PaperSetCode), answers: s.answers }))
      .sort((a, b) => a.setCode.localeCompare(b.setCode));
    if (wanted.some((s) => !sameStamp(sent.get(s.setCode) ?? null, bySet.get(s.setCode)))) {
      throw apiError(409, 'STALE', 'Someone changed these keys meanwhile', {
        keys: await this.keyViews(current),
      });
    }
    await this.keyFree(
      loaded.es,
      part.key,
      wanted.flatMap((s) => {
        const before = bySet.get(s.setCode);
        const answers = s.answers as number[];
        return before && !sameAnswers(before.answers, answers)
          ? [{ before, count: answers.length }]
          : [];
      }),
    );
    for (const s of wanted) {
      const answers = s.answers as number[];
      const before = bySet.get(s.setCode);
      const data = {
        questionCount: answers.length,
        answers,
        source: 'PAPER' as const,
        updatedById: loaded.caller.userId,
      };
      const saved = before
        ? await tx.omrKey.update({ where: { id: before.id }, data, select: KEY })
        : await tx.omrKey.create({
            data: {
              tenantId: this.tenantId,
              examSubjectId,
              partKey: part.key,
              setCode: s.setCode,
              ...data,
            },
            select: KEY,
          });
      await this.audit.record({
        entity: 'omr_key',
        entityId: saved.id,
        action: before ? 'UPDATE' : 'CREATE',
        ...(before
          ? { oldValues: { questionCount: before.questionCount, source: before.source } }
          : {}),
        newValues: {
          examSubjectId,
          partKey: part.key,
          setCode: s.setCode,
          questionCount: answers.length,
          source: 'PAPER',
          paperId: paper.id,
          paperVersion: paper.version,
          changed: keyChanges(before?.answers ?? [], answers).length,
        },
      });
    }
    return this.view(loaded);
  }

  /**
   * POST …/omr/keys/rescore (ET-3a.11): after a key change, a set's confirmed answers scored again
   * with its key as the screen showed it (409 KEY_CHANGED otherwise) and written into the MCQ part
   * through each section's marks sheet save (`submissionId`: a retry writes nothing again; the
   * audit with source OMR). Only marks that are still what the confirm wrote are rewritten; a mark
   * changed on the sheet since (or absent) is left and counted (`kept`). A submitted or locked
   * sheet is said (`refused`), nothing written there; a teacher's re-score covers their own
   * sections (`notYours`: the others'). The marks' lock order, as a confirm.
   */
  async rescore(
    examId: string,
    examSubjectId: string,
    input: OmrRescore,
  ): Promise<OmrRescoreResult> {
    const loaded = this.keysAllowed(await this.load(examId, examSubjectId));
    const { es, sectionIds } = loaded;
    const tx = this.db.tx;
    this.mcqPart(es, input.partKey);
    await this.lockExam(es.examId, 'marks');
    // The part's keys FOR UPDATE (exam → keys → sheets): a confirm waits for the re-score, and
    // the answers and marks read below are not changed by one meanwhile; two re-scores queue.
    await this.lockKeyRows(es.id, input.partKey, 'UPDATE');
    const part = await this.freshPart(es.id, input.partKey);
    const keys = await tx.omrKey.findMany({
      where: { examSubjectId: es.id, partKey: part.key },
      select: KEY,
    });
    const key = keys.find((k) => k.setCode === input.setCode);
    if (!key) {
      throw apiError(422, 'NO_KEY_FOR_SET', 'The set has no key', { setCode: input.setCode });
    }
    if (!sameStamp(input.updatedAt, key)) {
      throw apiError(409, 'KEY_CHANGED', 'The key changed since it was shown', {
        keys: stamps(keys),
      });
    }
    const scans = await tx.omrScan.findMany({
      where: {
        examSubjectId: es.id,
        partKey: part.key,
        setCode: key.setCode,
        confirmedAt: { not: null },
      },
      select: { id: true, studentId: true, answers: true, scoreH: true },
    });
    // The sheets' students (the marks sheet's roster): who sits the subject in which section.
    const sectionOf = new Map(
      (await this.roster.candidates(es.examId, es.classLevelId))
        .filter((c) => sits(es, c))
        .map((c) => [c.studentId, c.sectionId]),
    );
    const marks = await this.currentMarks(
      es.id,
      part.key,
      scans.map((x) => x.studentId),
    );
    const bySection = new Map<string, { scan: (typeof scans)[number]; todayH: number }[]>();
    /** The caller's sections with answers of this set (a retry finds its submission there). */
    const touched = new Set<string>();
    let kept = 0;
    let notYours = 0;
    for (const scan of scans) {
      const sectionId = sectionOf.get(scan.studentId);
      if (!sectionId) continue;
      const writtenH = scan.scoreH ?? 0;
      const todayH = scoreOmr(scan.answers, key.answers, part.fullMarks).scoreH;
      const state = omrScanState(marks.get(scan.studentId) ?? null, writtenH, todayH);
      const mine = !sectionIds || sectionIds.has(sectionId);
      if (mine) touched.add(sectionId);
      if (state === 'MARK_CHANGED' && mine) kept++;
      if (state !== 'RESCORE') continue;
      if (!mine) {
        notYours++;
        continue;
      }
      bySection.set(sectionId, [...(bySection.get(sectionId) ?? []), { scan, todayH }]);
    }
    const [sections, sheets] = await Promise.all([
      tx.section.findMany({
        where: { id: { in: [...bySection.keys()] } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true },
      }),
      tx.examMarkSheet.findMany({
        where: { examSubjectId: es.id, sectionId: { in: [...touched] } },
        select: { id: true, sectionId: true, lastSubmissionId: true },
      }),
    ]);
    // A section this re-score already wrote (a retry): nothing again.
    const done = new Set(
      sheets.filter((x) => x.lastSubmissionId === input.submissionId).map((x) => x.sectionId),
    );
    // Several sheets are locked in their ids' order (docs/exams.md → Lock order), as a key
    // change and the office's lock of all sheets take them; a section whose sheet the save makes
    // comes last.
    const sheetOf = new Map(sheets.map((x) => [x.sectionId, x.id]));
    const order = [...sections].sort((a, b) => {
      const x = sheetOf.get(a.id);
      const y = sheetOf.get(b.id);
      if (x !== undefined && y !== undefined) return x < y ? -1 : x > y ? 1 : 0;
      if (x !== undefined || y !== undefined) return x !== undefined ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const refused: OmrRescoreResult['refused'] = [];
    const audits: AuditEntry[] = [];
    let replayed = done.size > 0;
    let marksChanged = 0;
    for (const section of order) {
      if (done.has(section.id)) continue;
      const rows = bySection.get(section.id)!;
      const written = await this.marks.savePart({
        examSubjectId: es.id,
        sectionId: section.id,
        submissionId: input.submissionId,
        key: part.key,
        cells: rows.map((r) => ({
          studentId: r.scan.studentId,
          scoreH: r.todayH,
          was: marks.get(r.scan.studentId) ?? null,
          overwriteAbsent: false,
        })),
        source: 'OMR',
        reportClosed: true,
      });
      if (written.replayed) continue;
      replayed = false;
      if (written.closed) {
        refused.push({
          sectionId: section.id,
          name: section.name,
          status: written.sheet.status,
          count: rows.length,
        });
        continue;
      }
      marksChanged += written.changed.size;
      for (const { scan, todayH } of rows) {
        await tx.omrScan.update({ where: { id: scan.id }, data: { scoreH: todayH } });
        audits.push({
          entity: 'omr_scan',
          entityId: scan.id,
          action: 'UPDATE',
          oldValues: { scoreH: scan.scoreH },
          newValues: {
            examSubjectId: es.id,
            sectionId: section.id,
            studentId: scan.studentId,
            partKey: part.key,
            setCode: key.setCode,
            scoreH: todayH,
            rescore: true,
            keyUpdatedAt: key.updatedAt.toISOString(),
            submissionId: input.submissionId,
          },
        });
      }
    }
    if (audits.length > 0) await this.audit.recordMany(audits);
    // Said in the sections' own order.
    const shown = new Map(sections.map((x, i) => [x.id, i]));
    refused.sort((a, b) => shown.get(a.sectionId)! - shown.get(b.sectionId)!);
    return { replayed: replayed && marksChanged === 0, marksChanged, refused, kept, notYours };
  }

  // ─────────────────────────── Results ───────────────────────────

  /** GET …/omr/results?sectionId=&part=: the section's students, their MCQ marks and answers. */
  async results(
    examId: string,
    examSubjectId: string,
    sectionId: string,
    partKey: string,
  ): Promise<OmrResultsView> {
    const { es, section, part } = await this.sectionLoad(examId, examSubjectId, sectionId, partKey);
    const tx = this.db.tx;
    const students = await this.students(es, sectionId);
    const ids = students.map((s) => s.studentId);
    const [marks, scans, keys, sheet] = await Promise.all([
      this.currentMarks(es.id, part.key, ids),
      tx.omrScan.findMany({
        where: {
          examSubjectId,
          partKey: part.key,
          studentId: { in: ids },
          confirmedAt: { not: null },
        },
        select: {
          studentId: true,
          setCode: true,
          answers: true,
          source: true,
          confirmedAt: true,
          enteredById: true,
          scoreH: true,
        },
      }),
      tx.omrKey.findMany({ where: { examSubjectId, partKey: part.key }, select: KEY }),
      this.sheet(examSubjectId, sectionId),
    ]);
    const names = await staffNames(tx, [...new Set(scans.map((s) => s.enteredById))]);
    const keyOf = new Map(keys.map((k) => [k.setCode, k.answers]));
    const scanOf = new Map(
      scans.map((s): [string, OmrScanView] => {
        const key = keyOf.get(s.setCode);
        const score = key ? scoreOmr(s.answers, key, part.fullMarks) : null;
        const writtenH = s.scoreH ?? 0;
        return [
          s.studentId,
          {
            setCode: s.setCode as OmrSetCode,
            answers: s.answers,
            source: s.source as OmrSource,
            confirmedAt: s.confirmedAt?.toISOString() ?? null,
            enteredBy: staffRef(names, s.enteredById),
            score,
            writtenH,
            state: omrScanState(marks.get(s.studentId) ?? null, writtenH, score?.scoreH ?? null),
          },
        ];
      }),
    );
    return {
      section,
      part: { key: part.key, nameBn: part.nameBn, nameEn: part.nameEn, fullMarks: part.fullMarks },
      sheet,
      students: students.map((s) => ({
        ...s,
        mark: marks.get(s.studentId) ?? null,
        scan: scanOf.get(s.studentId) ?? null,
      })),
      keys: stamps(keys),
    };
  }

  /**
   * POST …/omr/results/preview (ET-3a.7): a section's results CSV read and matched with its
   * students and keys, each row scored or its problems listed. Nothing is saved.
   */
  async preview(
    examId: string,
    examSubjectId: string,
    input: { sectionId: string; partKey: string; csv: string },
  ): Promise<OmrCsvPreview> {
    const { es, part } = await this.sectionLoad(
      examId,
      examSubjectId,
      input.sectionId,
      input.partKey,
    );
    const tx = this.db.tx;
    const students = await this.students(es, input.sectionId);
    const ids = students.map((s) => s.studentId);
    const [keys, marks, confirmed] = await Promise.all([
      tx.omrKey.findMany({ where: { examSubjectId, partKey: part.key }, select: KEY }),
      this.currentMarks(es.id, part.key, ids),
      tx.omrScan.findMany({
        where: {
          examSubjectId,
          partKey: part.key,
          studentId: { in: ids },
          confirmedAt: { not: null },
        },
        select: { studentId: true, scoreH: true },
      }),
    ]);
    const read = readOmrCsv(input.csv);
    const rows =
      read.problems.length > 0
        ? []
        : checkOmrRows(read, {
            students,
            keys: new Map(keys.map((k) => [k.setCode as OmrSetCode, k.answers])),
            fullMarks: part.fullMarks,
            marks,
            scans: new Map(confirmed.map((c) => [c.studentId, c.scoreH ?? 0])),
          });
    return {
      questionCount: read.questionCount,
      problems: read.problems,
      rows,
      keys: stamps(keys),
      limits: { rows: OMR_LIMITS.csvRows, characters: OMR_LIMITS.csvChars },
    };
  }

  /**
   * POST …/omr/results/confirm: the answers (typed, or the previewed CSV's) scored against the
   * keys the screen showed (409 KEY_CHANGED when one moved on) and written into the MCQ part
   * through the marks sheet's save; the answers are kept, confirmed (ET-3a.4), with the mark they
   * wrote, each change audited. Under the sheet's lock each entry's `mark` must still be the MCQ
   * mark (409 MARKS_CHANGED, nothing written); a student absent there is kept absent, with no
   * answers kept, unless the entry says `overwriteAbsent` (ET-3a.10). A retry of the same
   * `submissionId` writes nothing again; answers the student already has confirmed change nothing.
   */
  async confirm(
    examId: string,
    examSubjectId: string,
    input: OmrConfirm,
  ): Promise<OmrConfirmResult> {
    const { caller, es } = await this.sectionLoad(
      examId,
      examSubjectId,
      input.sectionId,
      input.partKey,
    );
    const tx = this.db.tx;
    // The marks' lock order (docs/exams.md → Lock order): the exam row first, then the keys; the
    // part (its full marks) read again under the exam's lock.
    await this.lockExam(es.examId, 'marks');
    const part = await this.freshPart(es.id, input.partKey);
    await this.lockKeyRows(es.id, part.key, 'SHARE');
    const keys = await tx.omrKey.findMany({
      where: { examSubjectId, partKey: part.key },
      select: KEY,
    });
    const bySet = new Map(keys.map((k) => [k.setCode, k]));
    const sent = new Map(input.keys.map((k) => [k.setCode, k.updatedAt]));
    for (const setCode of new Set(input.entries.map((e) => e.setCode))) {
      const key = bySet.get(setCode);
      if (!key) throw apiError(422, 'NO_KEY_FOR_SET', 'The set has no key', { setCode });
      if (!sameStamp(sent.get(setCode), key)) {
        throw apiError(409, 'KEY_CHANGED', 'A key changed since the answers were checked', {
          keys: stamps(keys),
        });
      }
    }
    const scored = input.entries.map((e) => {
      const key = bySet.get(e.setCode)!;
      if (e.answers.length !== key.questionCount) {
        throw apiError(422, 'WRONG_ANSWER_COUNT', "The answers do not match the key's questions", {
          studentId: e.studentId,
          count: e.answers.length,
          needed: key.questionCount,
        });
      }
      return { ...e, score: scoreOmr(e.answers, key.answers, part.fullMarks) };
    });
    const written = await this.marks.savePart({
      examSubjectId,
      sectionId: input.sectionId,
      submissionId: input.submissionId,
      key: part.key,
      cells: scored.map((e) => ({
        studentId: e.studentId,
        scoreH: e.score.scoreH,
        was: e.mark,
        overwriteAbsent: e.overwriteAbsent === true,
      })),
      source: 'OMR',
    });
    if (written.replayed) {
      // A retry of a confirm whose answer was lost: saved before, its counts not known again.
      return { replayed: true, results: [], marksChanged: 0, keptAbsent: 0, sheet: written.sheet };
    }
    const results = scored.map((e) => ({
      studentId: e.studentId,
      scoreH: e.score.scoreH,
      changed: written.changed.has(e.studentId),
      keptAbsent: written.kept.has(e.studentId),
    }));
    const keptAbsent = written.kept.size;
    // A student kept absent has nothing written: no mark, no answers kept.
    const kept = scored.filter((e) => !written.kept.has(e.studentId));
    const existing = await tx.omrScan.findMany({
      where: {
        examSubjectId,
        partKey: part.key,
        studentId: { in: kept.map((e) => e.studentId) },
        confirmedAt: { not: null },
      },
      select: {
        id: true,
        studentId: true,
        setCode: true,
        answers: true,
        source: true,
        scoreH: true,
      },
    });
    const before = new Map(existing.map((s) => [s.studentId, s]));
    const now = new Date();
    const audits: AuditEntry[] = [];
    for (const e of kept) {
      const was = before.get(e.studentId);
      if (
        was &&
        was.setCode === e.setCode &&
        sameAnswers(was.answers, e.answers) &&
        was.scoreH === e.score.scoreH
      ) {
        continue;
      }
      const data = {
        setCode: e.setCode,
        answers: e.answers,
        source: input.source,
        enteredById: caller.userId,
        confirmedAt: now,
        confirmedById: caller.userId,
        scoreH: e.score.scoreH,
      };
      const row = was
        ? await tx.omrScan.update({ where: { id: was.id }, data, select: { id: true } })
        : await tx.omrScan.create({
            data: {
              tenantId: this.tenantId,
              examId,
              examSubjectId,
              studentId: e.studentId,
              partKey: part.key,
              ...data,
            },
            select: { id: true },
          });
      audits.push({
        entity: 'omr_scan',
        entityId: row.id,
        action: was ? 'UPDATE' : 'CREATE',
        ...(was
          ? {
              oldValues: {
                setCode: was.setCode,
                answers: was.answers,
                source: was.source,
                scoreH: was.scoreH,
              },
            }
          : {}),
        newValues: {
          examSubjectId,
          sectionId: input.sectionId,
          studentId: e.studentId,
          partKey: part.key,
          setCode: e.setCode,
          answers: e.answers,
          source: input.source,
          ...e.score,
          submissionId: input.submissionId,
        },
      });
    }
    if (audits.length > 0) await this.audit.recordMany(audits);
    return {
      replayed: false,
      results,
      marksChanged: written.changed.size,
      keptAbsent,
      sheet: written.sheet,
    };
  }

  // ─────────────────────────── Print ───────────────────────────

  /**
   * GET …/omr/print?sectionId=: the section's students and the letterhead (ET-3a.8), while the
   * exam is open (409 NOT_OPEN otherwise, as `can.print`): the sheets are for its exam days.
   */
  async print(examId: string, examSubjectId: string, sectionId: string): Promise<OmrPrintView> {
    const { es, section } = await this.sectionLoad(examId, examSubjectId, sectionId, null);
    if (es.examClass.exam.status !== 'OPEN') {
      throw apiError(409, 'NOT_OPEN', 'The sheets print while the exam is open');
    }
    const students = await this.students(es, sectionId);
    const candidates = await this.db.tx.examCandidate.findMany({
      where: { examId, studentId: { in: students.map((s) => s.studentId) } },
      select: { id: true, studentId: true },
    });
    const candidateOf = new Map(candidates.map((c) => [c.studentId, c.id]));
    const common = await this.documentData.commonFor(false);
    const exam = es.examClass.exam;
    return {
      institute: {
        nameBn: common.institute.nameBn,
        nameEn: common.institute.nameEn,
        addressBn: common.institute.addressBn,
        addressEn: common.institute.addressEn,
        eiin: common.institute.eiin,
        logoFileId: common.images.logo?.fileId ?? null,
      },
      exam: { nameBn: exam.nameBn, nameEn: exam.nameEn, academicYear: exam.academicYear.name },
      classLevel: {
        nameBn: es.examClass.classLevel.nameBn,
        nameEn: es.examClass.classLevel.nameEn,
      },
      section,
      subject: { code: es.subject.code, nameBn: es.subject.nameBn, nameEn: es.subject.nameEn },
      students: students.map((s) => ({ ...s, candidateId: candidateOf.get(s.studentId)! })),
    };
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /**
   * The exam subject (404 unless of this exam and institute) and the caller's sections: OWNER and
   * ADMIN every one; a teacher those where they teach its subject in the exam's class and year
   * (403 NOT_ASSIGNED when none), the marks sheet's rule (ET-3a.5).
   */
  private async load(examId: string, examSubjectId: string): Promise<Loaded> {
    const caller = await this.access.caller();
    const es = await this.db.tx.examSubject.findFirst({
      where: { id: examSubjectId, examId },
      select: EXAM_SUBJECT,
    });
    if (!es) throw apiError(404, 'NOT_FOUND', 'Exam subject not found');
    if (caller.isAdmin) return { caller, es, sectionIds: null, seesKeys: true };
    const own = await this.db.tx.sectionSubjectTeacher.findMany({
      where: {
        userId: caller.userId,
        subjectId: es.subjectId,
        section: {
          academicYearId: es.examClass.exam.academicYearId,
          classLevelId: es.classLevelId,
        },
      },
      select: { sectionId: true, section: { select: { isActive: true } } },
    });
    if (own.length === 0) {
      throw apiError(403, 'NOT_ASSIGNED', 'This subject is not yours to mark');
    }
    return {
      caller,
      es,
      sectionIds: new Set(own.map((o) => o.sectionId)),
      seesKeys: own.some((o) => o.section.isActive),
    };
  }

  /**
   * The keys and whatever scores against them (ET-3a.5): a teacher whose only sections of the
   * subject are inactive neither sees nor changes a key, as the question papers refuse them the
   * paper, nor has answers scored (they type the marks on the marks sheet); they print the sheets.
   */
  private keysAllowed(loaded: Loaded): Loaded {
    if (!loaded.seesKeys) {
      throw apiError(
        403,
        'OMR_KEY_NOT_YOURS',
        'The keys, and the scores against them, are for the subject’s teachers of an active section',
      );
    }
    return loaded;
  }

  /**
   * A section's results or print: the section of the exam's class and year (404), the caller's
   * (403 NOT_ASSIGNED, as the marks sheet) and the exam's roster taken (409 NOT_OPEN in setup).
   * With a `partKey` (the results, the preview, the confirm: each scores answers against the part's
   * keys) the caller needs key access as well (403 OMR_KEY_NOT_YOURS): scores of guessed answers
   * would give a key away, and a confirmed score is read back on the marks sheet. The MCQ part
   * asked for: 422.
   */
  private async sectionLoad(
    examId: string,
    examSubjectId: string,
    sectionId: string,
    partKey: string,
  ): Promise<Loaded & { section: { id: string; name: string }; part: Part }>;
  private async sectionLoad(
    examId: string,
    examSubjectId: string,
    sectionId: string,
    partKey: null,
  ): Promise<Loaded & { section: { id: string; name: string } }>;
  private async sectionLoad(
    examId: string,
    examSubjectId: string,
    sectionId: string,
    partKey: string | null,
  ) {
    const loaded = await this.load(examId, examSubjectId);
    const section = await this.db.tx.section.findFirst({
      where: {
        id: sectionId,
        academicYearId: loaded.es.examClass.exam.academicYearId,
        classLevelId: loaded.es.classLevelId,
      },
      select: { id: true, name: true },
    });
    if (!section) throw apiError(404, 'NOT_FOUND', 'Section not found');
    if (loaded.sectionIds && !loaded.sectionIds.has(section.id)) {
      throw apiError(403, 'NOT_ASSIGNED', 'This subject in this section is not yours to mark');
    }
    if (loaded.es.examClass.exam.status === 'SETUP') {
      throw apiError(409, 'NOT_OPEN', 'The exam is not open yet: its students are not listed');
    }
    if (partKey === null) return { ...loaded, section };
    // A part's results are scored against its keys: key access too, on top of the section.
    this.keysAllowed(loaded);
    return { ...loaded, section, part: this.mcqPart(loaded.es, partKey) };
  }

  private mcqParts(es: ExamSubjectRow): Part[] {
    return es.components.filter((c) => c.kind === 'MCQ');
  }

  /** The MCQ part asked for (ET-3a.2): 422 NO_MCQ_PART when the marks have none. */
  private mcqPart(es: ExamSubjectRow, partKey: string): Part {
    const parts = this.mcqParts(es);
    if (parts.length === 0) {
      throw apiError(422, 'NO_MCQ_PART', "This subject's marks have no MCQ part");
    }
    const part = parts.find((p) => p.key === partKey);
    if (!part) throw apiError(422, 'UNKNOWN_PART', 'Not an MCQ part of this subject', { partKey });
    return part;
  }

  /**
   * The exam row FOR SHARE (setup and archiving hold it FOR UPDATE): keys change while it is not
   * archived, marks only while it is open.
   */
  private async lockExam(examId: string, what: 'keys' | 'marks'): Promise<void> {
    const [row] = await this.db.tx.$queryRaw<{ status: ExamStatus }[]>`
      SELECT status::text AS status FROM exams WHERE id = ${examId}::uuid FOR SHARE`;
    if (what === 'keys' && row?.status === 'ARCHIVED') {
      throw apiError(409, 'ARCHIVED', 'The exam is archived');
    }
    if (what === 'marks' && row?.status !== 'OPEN') {
      throw apiError(409, 'NOT_OPEN', 'Marks change only while the exam is open');
    }
  }

  /**
   * The part's key rows, in set order (every key write, confirm and re-score takes them so, after
   * the exam's row and before any sheet): FOR UPDATE to change keys or re-score, FOR SHARE to
   * confirm. One order, so a fill from the paper (every set) and a confirm never deadlock.
   */
  private async lockKeyRows(
    examSubjectId: string,
    partKey: string,
    mode: 'SHARE' | 'UPDATE',
  ): Promise<void> {
    const tx = this.db.tx;
    if (mode === 'UPDATE') {
      await tx.$queryRaw`SELECT id FROM omr_keys WHERE exam_subject_id = ${examSubjectId}::uuid
        AND part_key = ${partKey} ORDER BY set_code FOR UPDATE`;
    } else {
      await tx.$queryRaw`SELECT id FROM omr_keys WHERE exam_subject_id = ${examSubjectId}::uuid
        AND part_key = ${partKey} ORDER BY set_code FOR SHARE`;
    }
  }

  /**
   * A change of these sets' keys (their answers change; the caller holds the part's key rows FOR
   * UPDATE). A set with confirmed answers keeps its question count (409 KEY_COUNT_IN_USE, its
   * `confirmed` counting every confirmed row of the set, a student who no longer sits the subject
   * included): the answers were entered for it, and a re-score cannot add or drop questions. A
   * change is refused while a sheet holding marks of the set is submitted or locked (409
   * KEY_IN_USE, the sections said; ET-3a.11): the office returns the sheet first, then a re-score
   * follows the change. The sheets are read FOR SHARE in their ids' order (as every lock of
   * several sheets takes them), whatever their state, so a submit in progress is waited for and
   * seen; a submit after the change can still close a sheet with the old key's marks, and the
   * re-score then says that sheet is refused.
   */
  private async keyFree(
    es: ExamSubjectRow,
    partKey: string,
    changes: { before: KeyRow; count: number }[],
  ): Promise<void> {
    if (changes.length === 0) return;
    const tx = this.db.tx;
    const setCodes = changes.map((c) => c.before.setCode);
    const scans = await tx.omrScan.findMany({
      where: {
        examSubjectId: es.id,
        partKey,
        setCode: { in: setCodes },
        confirmedAt: { not: null },
      },
      select: { studentId: true, setCode: true },
    });
    if (scans.length === 0) return;
    for (const c of changes) {
      const confirmed = scans.filter((x) => x.setCode === c.before.setCode).length;
      if (confirmed > 0 && c.count !== c.before.questionCount) {
        throw apiError(
          409,
          'KEY_COUNT_IN_USE',
          "Answers were confirmed for this key's questions: its number of questions stays",
          { setCode: c.before.setCode, questionCount: c.before.questionCount, confirmed },
        );
      }
    }
    const candidates = await tx.examCandidate.findMany({
      where: { examId: es.examId, studentId: { in: [...new Set(scans.map((x) => x.studentId))] } },
      select: { sectionId: true },
    });
    const sectionIds = [...new Set(candidates.map((c) => c.sectionId))];
    const sheets = await tx.$queryRaw<{ section_id: string; status: MarkSheetStatus }[]>`
      SELECT section_id, status::text AS status FROM exam_mark_sheets
      WHERE exam_subject_id = ${es.id}::uuid AND section_id = ANY(${sectionIds}::uuid[])
      ORDER BY id FOR SHARE`;
    const closed = sheets.filter((x) => x.status !== 'DRAFT');
    if (closed.length === 0) return;
    const names = await tx.section.findMany({
      where: { id: { in: closed.map((c) => c.section_id) } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    });
    const status = new Map(closed.map((c) => [c.section_id, c.status]));
    throw apiError(
      409,
      'KEY_IN_USE',
      'A submitted or locked sheet has marks of this key: the office returns the sheet first',
      { sections: names.map((n): OmrKeyInUse => ({ ...n, status: status.get(n.id)! })) },
    );
  }

  /** The MCQ part read again once the exam is locked (its full marks as setup left them). */
  private async freshPart(examSubjectId: string, partKey: string): Promise<Part> {
    const es = await this.db.tx.examSubject.findFirstOrThrow({
      where: { id: examSubjectId },
      select: EXAM_SUBJECT,
    });
    return this.mcqPart(es, partKey);
  }

  /**
   * One key write at a time per part: two people saving a new set's key wait for each other. The
   * lock's name has the database's id (lower case), never the path's spelling of it.
   */
  private async lockKeys(examSubjectId: string, partKey: string): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`omr-keys:${this.tenantId}:${examSubjectId}:${partKey}`}, 0))`;
  }

  /** The section's students who sit the subject, by roll (the marks sheet's roster). */
  private async students(es: ExamSubjectRow, sectionId: string): Promise<OmrStudentRef[]> {
    const rows = await this.roster.forSheet(es.examId, es, sectionId);
    return rows.map((r) => ({
      studentId: r.studentId,
      studentCode: r.studentCode,
      roll: r.roll,
      nameBn: r.nameBn,
      nameEn: r.nameEn,
    }));
  }

  /** The students' marks in one part (marks or absent; none: not entered). */
  private async currentMarks(
    examSubjectId: string,
    partKey: string,
    studentIds: string[],
  ): Promise<Map<string, MarkCell>> {
    const rows = await this.db.tx.examMark.findMany({
      where: { examSubjectId, studentId: { in: studentIds }, component: { key: partKey } },
      select: { studentId: true, scoreH: true, absent: true },
    });
    return new Map(
      rows
        .filter((r) => r.absent || r.scoreH !== null)
        .map((r) => [r.studentId, { scoreH: r.scoreH, absent: r.absent }]),
    );
  }

  private async sheet(
    examSubjectId: string,
    sectionId: string,
  ): Promise<{ id: string | null; status: MarkSheetStatus; version: number }> {
    const sheet = await this.db.tx.examMarkSheet.findUnique({
      where: {
        tenantId_examSubjectId_sectionId: { tenantId: this.tenantId, examSubjectId, sectionId },
      },
      select: { id: true, status: true, version: true },
    });
    return {
      id: sheet?.id ?? null,
      status: sheet?.status ?? 'DRAFT',
      version: sheet?.version ?? 0,
    };
  }

  /**
   * Per MCQ part, the sets with confirmed answers (every section) and how many of their marks are
   * still an older key's score (ET-3a.11; `omrScanState`). Only the students who sit the subject
   * now (`sitting`, the re-score's roster): a withdrawn student's answers are never re-scored, so
   * they are not counted either.
   */
  private async keyUse(
    es: ExamSubjectRow,
    parts: Part[],
    sitting: ReadonlySet<string>,
  ): Promise<Map<string, OmrKeyUse[]>> {
    const tx = this.db.tx;
    const partKeys = parts.map((p) => p.key);
    const [scans, keys, marks] = await Promise.all([
      tx.omrScan.findMany({
        where: {
          examSubjectId: es.id,
          partKey: { in: partKeys },
          confirmedAt: { not: null },
          studentId: { in: [...sitting] },
        },
        select: { studentId: true, partKey: true, setCode: true, answers: true, scoreH: true },
      }),
      tx.omrKey.findMany({
        where: { examSubjectId: es.id },
        select: { partKey: true, setCode: true, answers: true },
      }),
      tx.examMark.findMany({
        where: { examSubjectId: es.id, component: { key: { in: partKeys } } },
        select: {
          studentId: true,
          scoreH: true,
          absent: true,
          component: { select: { key: true } },
        },
      }),
    ]);
    const markOf = new Map(
      marks.map((m) => [
        `${m.studentId}:${m.component.key}`,
        { scoreH: m.scoreH, absent: m.absent },
      ]),
    );
    const keyOf = new Map(keys.map((k) => [`${k.partKey}:${k.setCode}`, k.answers]));
    const out = new Map<string, OmrKeyUse[]>();
    for (const p of parts) {
      const use = OMR_SET_CODES.flatMap((setCode): OmrKeyUse[] => {
        const of = scans.filter((x) => x.partKey === p.key && x.setCode === setCode);
        if (of.length === 0) return [];
        const key = keyOf.get(`${p.key}:${setCode}`);
        const rescore = of.filter((x) => {
          const todayH = key ? scoreOmr(x.answers, key, p.fullMarks).scoreH : null;
          const mark = markOf.get(`${x.studentId}:${p.key}`) ?? null;
          return omrScanState(mark, x.scoreH ?? 0, todayH) === 'RESCORE';
        }).length;
        return [{ setCode, confirmed: of.length, rescore }];
      });
      out.set(p.key, use);
    }
    return out;
  }

  private async keyViews(rows: KeyRow[]): Promise<OmrKeyView[]> {
    const names = await staffNames(this.db.tx, [...new Set(rows.map((r) => r.updatedById))]);
    return rows.map((r) => ({
      setCode: r.setCode as OmrSetCode,
      questionCount: r.questionCount,
      answers: r.answers,
      source: r.source as OmrKeySource,
      updatedAt: r.updatedAt.toISOString(),
      updatedBy: staffRef(names, r.updatedById),
    }));
  }

  private async view(loaded: Loaded): Promise<OmrSubjectView> {
    const { es, sectionIds, seesKeys } = loaded;
    const tx = this.db.tx;
    const exam = es.examClass.exam;
    const parts = this.mcqParts(es);
    const candidates =
      exam.status === 'SETUP' ? [] : await this.roster.candidates(exam.id, es.classLevelId);
    const sitting = candidates.filter((c) => sits(es, c));
    const [keys, papers, sections, sheets, used] = await Promise.all([
      seesKeys
        ? tx.omrKey.findMany({
            where: { examSubjectId: es.id },
            orderBy: [{ partKey: 'asc' }, { setCode: 'asc' }],
            select: KEY,
          })
        : [],
      // Without the keys, no paper either: filling a key from one is a key route.
      seesKeys
        ? tx.questionPaper.findMany({
            where: { examSubjectId: es.id, status: 'LOCKED' },
            orderBy: { lockedAt: 'asc' },
            // The sets' MCQ order only (its length): the keys are read through the audited copy.
            select: {
              id: true,
              title: true,
              coveredParts: true,
              version: true,
              sets: { select: { setCode: true, itemOrder: true } },
            },
          })
        : [],
      tx.section.findMany({
        where: {
          academicYearId: exam.academicYearId,
          classLevelId: es.classLevelId,
          ...(sectionIds ? { id: { in: [...sectionIds] } } : {}),
        },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, isActive: true },
      }),
      tx.examMarkSheet.findMany({
        where: { examSubjectId: es.id },
        select: { sectionId: true, status: true },
      }),
      seesKeys
        ? this.keyUse(es, parts, new Set(sitting.map((c) => c.studentId)))
        : new Map<string, OmrKeyUse[]>(),
    ]);
    const keyViews = await this.keyViews(keys);
    const mcqKeys = new Set(parts.map((p) => p.key));
    return {
      examSubject: {
        id: es.id,
        exam: {
          id: exam.id,
          nameBn: exam.nameBn,
          nameEn: exam.nameEn,
          status: exam.status as ExamStatus,
          startsOn: dateFromDb(exam.startsOn),
          endsOn: dateFromDb(exam.endsOn),
        },
        classLevel: es.examClass.classLevel,
        subject: es.subject,
      },
      parts: parts.map((p) => ({
        key: p.key,
        nameBn: p.nameBn,
        nameEn: p.nameEn,
        fullMarks: p.fullMarks,
        keys: keyViews.filter((_, i) => keys[i]!.partKey === p.key),
        used: used.get(p.key) ?? [],
      })),
      papers: papers.flatMap((p): OmrPaperRef[] => {
        const mcqParts = p.coveredParts.filter((k) => mcqKeys.has(k));
        const count = (p.sets[0]?.itemOrder as unknown[] | undefined)?.length ?? 0;
        if (mcqParts.length === 0 || count === 0) return [];
        return [
          {
            id: p.id,
            title: p.title,
            mcqParts,
            sets: PAPER_SET_CODES.filter((c) => p.sets.some((s) => s.setCode === c)).map(
              omrSetOfPaper,
            ),
            mcqCount: count,
            version: p.version,
          },
        ];
      }),
      sections: sections
        .map((s): OmrSectionRef => ({
          id: s.id,
          name: s.name,
          students: sitting.filter((c) => c.sectionId === s.id).length,
          sheetStatus: sheets.find((x) => x.sectionId === s.id)?.status ?? 'DRAFT',
        }))
        .filter((s, i) => sections[i]!.isActive || s.students > 0),
      can: {
        seeKeys: seesKeys,
        editKeys: seesKeys && exam.status !== 'ARCHIVED',
        results: seesKeys && exam.status === 'OPEN',
        print: exam.status === 'OPEN',
      },
    };
  }
}

/** The sets' keys without their answers: the set, its questions and its stamp. */
function stamps(keys: KeyRow[]): OmrKeyInfo[] {
  return keys
    .map((k) => ({
      setCode: k.setCode as OmrSetCode,
      questionCount: k.questionCount,
      updatedAt: k.updatedAt.toISOString(),
    }))
    .sort((a, b) => OMR_SET_CODES.indexOf(a.setCode) - OMR_SET_CODES.indexOf(b.setCode));
}

/** The questions whose answer a key edit changed (1-based), for the audit. */
function keyChanges(before: readonly number[], after: readonly number[]) {
  const out: { question: number; from: number | null; to: number | null }[] = [];
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    if (before[i] !== after[i]) {
      out.push({ question: i + 1, from: before[i] ?? null, to: after[i] ?? null });
    }
  }
  return out;
}
