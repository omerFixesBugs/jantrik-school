import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  canonicalJson,
  dateFromDb,
  dateToDb,
  draftExamRoutine,
  examRoutineConflicts,
  examRoutineDays,
  examRoutineRulesProblem,
  type ExamDetail,
  type ExamRoutineConflicts,
  type ExamRoutineInput,
  type ExamRoutinePaper,
  type ExamRoutinePreview,
  type ExamRoutineRules,
  type ExamRoutineSlot,
  type IsoDate,
  type SavedExamRoutineSlot,
} from '@jantrik/shared';
import { AttendanceSettingsService } from '../../attendance/attendance-settings.service.js';
import { AuditService } from '../../audit/audit.module.js';
import { apiError } from '../../common/api-error.js';
import { Db } from '../../tenancy/db.service.js';
import { ExamRosterService, sits } from '../marks/exam-roster.service.js';
import { ExamService } from '../structure/exam.service.js';

interface ExamRow {
  id: string;
  academicYearId: string;
  startsOn: Date;
  endsOn: Date;
  status: 'SETUP' | 'OPEN' | 'ARCHIVED';
}

type Routine = { examDate: IsoDate | null; startTime: string | null };

interface Loaded {
  input: ExamRoutineInput;
  /** Each paper's saved date and time. */
  current: Map<string, Routine>;
  /** The saved routine: papers with a date. */
  saved: SavedExamRoutineSlot[];
  /** Everything the generator read, hashed: apply refuses a preview made on other data. */
  version: string;
}

interface Change {
  paperId: string;
  before: Routine;
  after: { examDate: IsoDate; startTime: string };
}

/**
 * The exam routine generator (exam tools part 4, docs/exams.md → Routine generator): a date sheet
 * drafted from rules the office sends (never kept, ET-6), previewed, then applied to the papers'
 * `exam_date` and `start_time`; and the conflicts of the routine as saved, hand changes included.
 * Who sits which paper: the roster (an open or archived exam) or the year's enrolments (an exam
 * in setup), with their group and elective choices. Off days and holidays come through the
 * attendance settings; the invigilator pool is the active TEACHER members, as invigilation draws.
 */
@Injectable()
export class ExamRoutineService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly exams: ExamService,
    private readonly roster: ExamRosterService,
    private readonly attendance: AttendanceSettingsService,
  ) {}

  async preview(examId: string, rules: ExamRoutineRules): Promise<ExamRoutinePreview> {
    const loaded = await this.load(await this.exam(examId));
    this.checkRules(loaded.input, rules);
    const draft = draftExamRoutine(loaded.input, rules);
    const { conflicts, unscheduled } = examRoutineConflicts(loaded.input, draft.slots);
    return {
      version: loaded.version,
      examDays: examRoutineDays(loaded.input),
      slots: draft.slots,
      unplaced: draft.unplaced,
      conflicts,
      unscheduled,
      replaces: changes(draft.slots, loaded.current).filter(
        (c) => c.before.examDate !== null || c.before.startTime !== null,
      ).length,
    };
  }

  /**
   * Write the previewed draft: computed again under the exam's lock from the same rules, so it is
   * exactly what was shown, or refused when anything it read has changed since (409
   * PREVIEW_CHANGED). Every paper must be placed (422 ROUTINE_INCOMPLETE); a paper that would
   * move must have no marks (409 MARKS_EXIST, as a hand edit). One audit row per paper changed.
   */
  async apply(
    examId: string,
    input: { rules: ExamRoutineRules; version: string },
  ): Promise<ExamDetail> {
    const tx = this.db.tx;
    // Sheet writes hold the exam row FOR SHARE: no mark lands between the check and the writes.
    const exam = await this.exams.lockExam(examId);
    if (exam.status === 'ARCHIVED') throw apiError(409, 'ARCHIVED', 'The exam is archived');
    const loaded = await this.load(exam);
    this.checkRules(loaded.input, input.rules);
    if (loaded.version !== input.version) {
      throw apiError(409, 'PREVIEW_CHANGED', 'The exam changed since the preview; preview again');
    }
    const draft = draftExamRoutine(loaded.input, input.rules);
    if (draft.unplaced.length > 0) {
      throw apiError(422, 'ROUTINE_INCOMPLETE', 'Some papers have no place in the routine', {
        unplaced: draft.unplaced,
      });
    }
    const changed = changes(draft.slots, loaded.current);
    if (changed.length === 0) return this.exams.detail(examId);
    const marked = await tx.examMark.findMany({
      where: { examSubjectId: { in: changed.map((c) => c.paperId) } },
      select: { examSubjectId: true },
      distinct: ['examSubjectId'],
    });
    if (marked.length > 0) {
      throw apiError(409, 'MARKS_EXIST', 'Marks are already entered for a paper that would move', {
        examSubjectIds: marked.map((m) => m.examSubjectId),
      });
    }
    for (const c of changed) {
      await tx.examSubject.update({
        where: { id: c.paperId },
        data: { examDate: dateToDb(c.after.examDate), startTime: c.after.startTime },
      });
    }
    await this.audit.recordMany(
      changed.map((c) => ({
        entity: 'exam_subjects' as const,
        entityId: c.paperId,
        action: 'UPDATE' as const,
        oldValues: { ...c.before },
        newValues: { ...c.after, source: 'routine-generator' },
      })),
    );
    return this.exams.detail(examId);
  }

  /** The saved routine's conflicts (hand changes included) and the papers with no date yet. */
  async conflicts(examId: string): Promise<ExamRoutineConflicts> {
    const loaded = await this.load(await this.exam(examId));
    return examRoutineConflicts(loaded.input, loaded.saved);
  }

  // ─────────────────────────── Helpers ───────────────────────────

  private async exam(id: string): Promise<ExamRow> {
    const exam = await this.db.tx.exam.findUnique({ where: { id } });
    if (!exam) throw new NotFoundException('Exam not found');
    return exam;
  }

  private checkRules(input: ExamRoutineInput, rules: ExamRoutineRules): void {
    const problem = examRoutineRulesProblem(input, rules);
    if (problem === 'UNKNOWN_PAPER') {
      throw apiError(422, problem, 'A rule names a paper this exam does not have');
    }
    if (problem === 'TOGETHER_SAME_CLASS') {
      throw apiError(422, problem, 'A combined paper joins papers of different classes only');
    }
  }

  /** Everything the generator reads, in a fixed order, and its version. */
  private async load(exam: ExamRow): Promise<Loaded> {
    const tx = this.db.tx;
    const classes = (
      await tx.examClass.findMany({
        where: { examId: exam.id },
        select: { id: true, classLevelId: true, classLevel: { select: { sortOrder: true } } },
      })
    ).sort(
      (a, b) =>
        a.classLevel.sortOrder - b.classLevel.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const classRank = new Map(classes.map((c, i) => [c.id, i]));
    const rows = (
      await tx.examSubject.findMany({
        where: { examId: exam.id },
        select: {
          id: true,
          examClassId: true,
          classLevelId: true,
          subjectId: true,
          studyGroupId: true,
          isElective: true,
          sortOrder: true,
          examDate: true,
          startTime: true,
        },
      })
    ).sort(
      (a, b) =>
        classRank.get(a.examClassId)! - classRank.get(b.examClassId)! ||
        a.sortOrder - b.sortOrder ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const papers: ExamRoutinePaper[] = rows.map((r) => ({
      id: r.id,
      examClassId: r.examClassId,
      classLevelId: r.classLevelId,
      subjectId: r.subjectId,
      studyGroupId: r.studyGroupId,
      isElective: r.isElective,
      sortOrder: r.sortOrder,
    }));
    const current = new Map<string, Routine>(
      rows.map((r) => [
        r.id,
        { examDate: r.examDate ? dateFromDb(r.examDate) : null, startTime: r.startTime },
      ]),
    );
    const saved: SavedExamRoutineSlot[] = rows
      .filter((r) => r.examDate)
      .map((r) => ({ paperId: r.id, date: dateFromDb(r.examDate!), startTime: r.startTime }));

    // Who sits which paper: one set per distinct list of papers, with how many sit exactly it.
    const students =
      exam.status === 'SETUP'
        ? await this.setupStudents(
            exam.academicYearId,
            classes.map((c) => c.classLevelId),
          )
        : await this.roster.candidates(exam.id);
    const byLevel = new Map<string, ExamRoutinePaper[]>();
    for (const p of papers)
      byLevel.set(p.classLevelId, [...(byLevel.get(p.classLevelId) ?? []), p]);
    const sets = new Map<string, { paperIds: string[]; students: number }>();
    for (const s of students) {
      const ids = (byLevel.get(s.classLevelId) ?? []).filter((p) => sits(p, s)).map((p) => p.id);
      if (ids.length === 0) continue;
      const key = [...ids].sort().join(',');
      const set = sets.get(key) ?? { paperIds: ids, students: 0 };
      set.students += 1;
      sets.set(key, set);
    }
    const paperSets = [...sets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, s]) => s);

    const rooms = (
      await tx.examRoom.findMany({ where: { isActive: true }, select: { rows: true, cols: true } })
    )
      .map((r) => r.rows * r.cols)
      .sort((a, b) => b - a);
    const invigilators = await tx.membership.count({
      where: { status: 'ACTIVE', role: 'TEACHER' },
    });

    const startsOn = dateFromDb(exam.startsOn);
    const endsOn = dateFromDb(exam.endsOn);
    const { settings } = await this.attendance.load();
    const nonWorkingDays = await this.attendance.nonWorkingDays(startsOn, endsOn, settings);
    // A paper saved outside the exam's days: its day is checked too.
    for (const date of [...new Set(saved.map((s) => s.date))].sort()) {
      if (date >= startsOn && date <= endsOn) continue;
      const off = await this.attendance.nonWorkingDay(date, settings);
      if (off) nonWorkingDays[date] = off;
    }

    const input: ExamRoutineInput = {
      startsOn,
      endsOn,
      nonWorkingDays,
      classes: classes.map((c) => c.id),
      papers,
      paperSets,
      rooms,
      invigilators,
    };
    const version = createHash('sha256')
      .update(
        canonicalJson({
          input,
          current: rows.map((r) => [r.id, current.get(r.id)!.examDate, r.startTime]),
        }),
      )
      .digest('hex')
      .slice(0, 32);
    return { input, current, saved, version };
  }

  /** An exam in setup has no roster yet: the classes' enrolments this year, with choices. */
  private async setupStudents(academicYearId: string, classLevelIds: string[]) {
    const enrolled = await this.exams.enrolled(academicYearId, classLevelIds);
    const choices = await this.roster.choices(
      academicYearId,
      enrolled.map((e) => e.studentId),
    );
    return enrolled.map((e) => ({
      classLevelId: e.classLevelId,
      studyGroupId: e.studyGroupId,
      choices: choices.get(e.studentId) ?? [],
    }));
  }
}

/** The draft's papers whose saved date or time differs. */
function changes(slots: readonly ExamRoutineSlot[], current: Map<string, Routine>): Change[] {
  const out: Change[] = [];
  for (const s of slots) {
    const before = current.get(s.paperId) ?? { examDate: null, startTime: null };
    if (before.examDate === s.date && before.startTime === s.startTime) continue;
    out.push({ paperId: s.paperId, before, after: { examDate: s.date, startTime: s.startTime } });
  }
  return out;
}
