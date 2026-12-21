import { createHash } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  canonicalJson,
  dateFromDb,
  dateToDb,
  draftExamRoutine,
  EXAM_ROUTINE_MAX_WINDOW_DAYS,
  examRoutineConflicts,
  examRoutineDays,
  examRoutineFromPattern,
  examRoutinePatternKey,
  examRoutinePatternStartTimes,
  examRoutineRulesProblem,
  examRoutineWindowTooLong,
  type ExamDetail,
  type ExamRoutineConflicts,
  type ExamRoutineDraft,
  type ExamRoutineInput,
  type ExamRoutinePaper,
  type ExamRoutinePattern,
  type ExamRoutinePatternPaper,
  type ExamRoutinePatternSource,
  type ExamRoutinePatternSources,
  type ExamRoutinePreview,
  type ExamRoutineRules,
  type ExamRoutineSlot,
  type IsoDate,
  type SavedExamRoutineSlot,
} from '@jantrik/shared';
import {
  AttendanceSettingsService,
  type StoredSettings,
} from '../../attendance/attendance-settings.service.js';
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
  /** Everything the generator read, for the version (with the rules). */
  basis: unknown;
}

interface Change {
  paperId: string;
  before: Routine;
  after: { examDate: IsoDate; startTime: string };
}

/** What a preview or apply drafts from: the rules, or another exam's date sheet (ET-6). */
interface Plan {
  /** Hashed with what was read into the version. */
  ask: Record<string, unknown>;
  draft: () => ExamRoutineDraft;
  /** Papers left out that apply leaves as they are (the pattern's `NOT_IN_PATTERN`). */
  keeps: (u: ExamRoutineDraft['unplaced'][number]) => boolean;
  /** What each audit row adds to the new values. */
  audit: Record<string, unknown>;
}

/** The most exams the pattern picker lists (ET-6). */
const PATTERN_SOURCES_MAX = 20;
/** Any uuid's shape, as Postgres reads one (other text: not found, never a 500). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The exam routine generator (exam tools part 4, docs/exams.md → Routine generator): a date sheet
 * drafted from rules the office sends (never kept, ET-6) or from another exam's date sheet (ET-6's
 * "the last exam's pattern"), previewed, then applied to the papers' `exam_date` and `start_time`;
 * and the conflicts of the routine as saved, hand changes included.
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
    const exam = await this.exam(examId);
    checkWindow(exam);
    const loaded = await this.load(exam);
    return this.previewOf(loaded, this.rulesPlan(loaded, rules));
  }

  /**
   * ET-6: the exams whose date sheet this one can start from: those dating at least one of its
   * papers (class level, subject and group) over at most 120 days, newest first by their last
   * dated paper; the default (the latest whose last paper is before this exam's first day) first.
   */
  async patternSources(examId: string): Promise<ExamRoutinePatternSources> {
    const tx = this.db.tx;
    const exam = await this.exam(examId);
    const own = await tx.examSubject.findMany({
      where: { examId },
      select: { classLevelId: true, subjectId: true, studyGroupId: true },
    });
    if (own.length === 0) return { defaultId: null, sources: [] };
    // The other exams dating one of this exam's papers, and how many: read within its class
    // levels and subjects (review of #181), one row per exam.
    const matched = new Map(
      (
        await tx.examSubject.groupBy({
          by: ['examId'],
          where: {
            examId: { not: examId },
            examDate: { not: null },
            classLevelId: { in: [...new Set(own.map((o) => o.classLevelId))] },
            subjectId: { in: [...new Set(own.map((o) => o.subjectId))] },
            OR: own.map((o) => ({
              classLevelId: o.classLevelId,
              subjectId: o.subjectId,
              studyGroupId: o.studyGroupId,
            })),
          },
          _count: { _all: true },
        })
      ).map((m) => [m.examId, m._count._all]),
    );
    if (matched.size === 0) return { defaultId: null, sources: [] };
    // Their names: an exam deleted since is left out (never a 500).
    const names = new Map(
      (
        await tx.exam.findMany({
          where: { id: { in: [...matched.keys()] } },
          select: {
            id: true,
            nameBn: true,
            nameEn: true,
            academicYear: { select: { id: true, name: true } },
          },
        })
      ).map((x) => [x.id, x]),
    );
    // Each one's first and last dated day and dated papers, over all its classes.
    const spans = await tx.examSubject.groupBy({
      by: ['examId'],
      where: { examId: { in: [...names.keys()] }, examDate: { not: null } },
      _count: { _all: true },
      _min: { examDate: true },
      _max: { examDate: true },
    });
    const newest = spans
      .map((x) => ({
        id: x.examId,
        firstDay: dateFromDb(x._min.examDate!),
        lastDay: dateFromDb(x._max.examDate!),
        papers: x._count._all,
        matched: matched.get(x.examId) ?? 0,
      }))
      .filter((e) => e.matched > 0 && !examRoutineWindowTooLong(e.firstDay, e.lastDay))
      .sort(
        (x, y) =>
          y.lastDay.localeCompare(x.lastDay) ||
          y.firstDay.localeCompare(x.firstDay) ||
          (x.id < y.id ? 1 : x.id > y.id ? -1 : 0),
      );
    const startsOn = dateFromDb(exam.startsOn);
    const fallback = newest.find((e) => e.lastDay < startsOn);
    const listed = (fallback ? [fallback, ...newest.filter((x) => x !== fallback)] : newest).slice(
      0,
      PATTERN_SOURCES_MAX,
    );
    // The start times of the listed exams only.
    const times = new Map<string, { startTime: string | null }[]>();
    for (const r of await tx.examSubject.findMany({
      where: { examId: { in: listed.map((e) => e.id) }, examDate: { not: null } },
      select: { examId: true, startTime: true },
    })) {
      times.set(r.examId, [...(times.get(r.examId) ?? []), { startTime: r.startTime }]);
    }
    const sources: ExamRoutinePatternSource[] = listed.map((e) => {
      const x = names.get(e.id)!;
      return {
        id: e.id,
        nameBn: x.nameBn,
        nameEn: x.nameEn,
        academicYear: x.academicYear,
        firstDay: e.firstDay,
        lastDay: e.lastDay,
        papers: e.papers,
        matched: e.matched,
        startTimes: examRoutinePatternStartTimes(times.get(e.id) ?? []),
      };
    });
    return { defaultId: fallback?.id ?? null, sources };
  }

  /** ET-6: the draft from another exam's date sheet, previewed like the generator's. */
  async patternPreview(
    examId: string,
    input: { sourceExamId: string },
  ): Promise<ExamRoutinePreview> {
    const exam = await this.exam(examId);
    checkWindow(exam);
    // The calendar settings once, for both exams' days off.
    const { settings } = await this.attendance.load();
    const pattern = await this.pattern(exam, input.sourceExamId, settings);
    const loaded = await this.load(exam, settings);
    return this.previewOf(loaded, patternPlan(loaded, pattern));
  }

  /**
   * ET-6: write the previewed draft from another exam's date sheet, with the generator's guards in
   * its order. Papers the source does not date keep their date and time; a paper past the window
   * still refuses (422 ROUTINE_INCOMPLETE).
   */
  async patternApply(
    examId: string,
    input: { sourceExamId: string; version: string },
  ): Promise<ExamDetail> {
    return this.write(examId, input.version, async (exam) => {
      const { settings } = await this.attendance.load();
      const pattern = await this.pattern(exam, input.sourceExamId, settings);
      const loaded = await this.load(exam, settings);
      return { loaded, plan: patternPlan(loaded, pattern) };
    });
  }

  /**
   * Write the previewed draft from the same rules (see `write`): every paper must be placed (422
   * ROUTINE_INCOMPLETE); a paper that would move must have no marks (409 MARKS_EXIST, as a hand
   * edit, naming them). One audit row per paper changed.
   */
  async apply(
    examId: string,
    input: { rules: ExamRoutineRules; version: string },
  ): Promise<ExamDetail> {
    return this.write(examId, input.version, async (exam) => {
      const loaded = await this.load(exam);
      return { loaded, plan: this.rulesPlan(loaded, input.rules) };
    });
  }

  /** The saved routine's conflicts (hand changes included) and the papers with no date yet. */
  async conflicts(examId: string): Promise<ExamRoutineConflicts> {
    const loaded = await this.load(await this.exam(examId));
    return examRoutineConflicts(loaded.input, loaded.saved);
  }

  // ─────────────────────────── Helpers ───────────────────────────

  /** The draft's preview: its conflicts with the papers it leaves as they are, what it moves. */
  private async previewOf(loaded: Loaded, plan: Plan): Promise<ExamRoutinePreview> {
    const draft = plan.draft();
    const kept = new Set(draft.unplaced.filter(plan.keeps).map((u) => u.paperId));
    const { conflicts, unscheduled } = examRoutineConflicts(loaded.input, [
      ...draft.slots,
      ...loaded.saved.filter((s) => kept.has(s.paperId)),
    ]);
    const changed = changes(draft.slots, loaded.current);
    return {
      version: routineVersion(loaded, plan.ask),
      examDays: examRoutineDays(loaded.input),
      slots: draft.slots,
      unplaced: draft.unplaced,
      conflicts,
      unscheduled,
      replaces: changed.filter((c) => c.before.examDate !== null || c.before.startTime !== null)
        .length,
      withMarks: await this.withMarks(changed, loaded.input.papers),
    };
  }

  /**
   * Write a previewed draft: computed again under the exam's lock from what was asked, so it is
   * exactly what was shown, or refused: archived (409), a window too long (422), the plan's own
   * checks, anything read or asked differing from the preview (409 PREVIEW_CHANGED), a paper left
   * out that apply does not keep (422 ROUTINE_INCOMPLETE), a paper that would move with marks
   * (409 MARKS_EXIST). One audit row per paper changed.
   */
  private async write(
    examId: string,
    version: string,
    prepare: (exam: ExamRow) => Promise<{ loaded: Loaded; plan: Plan }>,
  ): Promise<ExamDetail> {
    const tx = this.db.tx;
    // Sheet writes hold the exam row FOR SHARE: no mark lands between the check and the writes.
    const exam = await this.exams.lockExam(examId);
    if (exam.status === 'ARCHIVED') throw apiError(409, 'ARCHIVED', 'The exam is archived');
    checkWindow(exam);
    const { loaded, plan } = await prepare(exam);
    if (routineVersion(loaded, plan.ask) !== version) {
      throw apiError(409, 'PREVIEW_CHANGED', 'The exam changed since the preview; preview again');
    }
    const draft = plan.draft();
    const left = draft.unplaced.filter((u) => !plan.keeps(u));
    if (left.length > 0) {
      throw apiError(422, 'ROUTINE_INCOMPLETE', 'Some papers have no place in the routine', {
        unplaced: left,
      });
    }
    const changed = changes(draft.slots, loaded.current);
    if (changed.length === 0) return this.exams.detail(examId);
    const marked = await this.withMarks(changed, loaded.input.papers);
    if (marked.length > 0) {
      throw apiError(
        409,
        'MARKS_EXIST',
        `Marks are already entered for ${marked.length} paper(s) that would move`,
        { examSubjectIds: marked },
      );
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
        newValues: { ...c.after, ...plan.audit },
      })),
    );
    return this.exams.detail(examId);
  }

  /** The generator's plan: the rules checked against the exam's papers, the draft from them. */
  private rulesPlan(loaded: Loaded, rules: ExamRoutineRules): Plan {
    this.checkRules(loaded.input, rules);
    const { startTimes, papersPerDay, gaps, together } = rules;
    return {
      ask: { rules: { startTimes, papersPerDay, gaps, together } },
      draft: () => draftExamRoutine(loaded.input, rules),
      keeps: () => false,
      audit: { source: 'routine-generator' },
    };
  }

  /**
   * ET-6: the source exam's dated papers and its days off by today's calendar. Not found (404
   * SOURCE_NOT_FOUND): an id that is not a uuid, or no such exam of this institute; this exam
   * itself: 422 SAME_EXAM; no dated paper: 422 NO_PATTERN; dated papers over more than 120 days
   * (a mistyped year): 422 PATTERN_TOO_LONG.
   */
  private async pattern(
    exam: ExamRow,
    sourceExamId: string,
    settings: StoredSettings,
  ): Promise<{ id: string; pattern: ExamRoutinePattern }> {
    const tx = this.db.tx;
    const id = sourceExamId.toLowerCase();
    if (id === exam.id) {
      throw apiError(422, 'SAME_EXAM', 'Start from another exam than this one');
    }
    const source = UUID.test(id)
      ? await tx.exam.findUnique({ where: { id }, select: { id: true } })
      : null;
    if (!source) throw apiError(404, 'SOURCE_NOT_FOUND', 'The exam to start from was not found');
    const papers: ExamRoutinePatternPaper[] = (
      await tx.examSubject.findMany({
        where: { examId: id, examDate: { not: null } },
        select: {
          classLevelId: true,
          subjectId: true,
          studyGroupId: true,
          examDate: true,
          startTime: true,
        },
      })
    )
      .map((r) => ({
        classLevelId: r.classLevelId,
        subjectId: r.subjectId,
        studyGroupId: r.studyGroupId,
        date: dateFromDb(r.examDate!),
        startTime: r.startTime,
      }))
      // A fixed order for the version.
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (a.startTime ?? '').localeCompare(b.startTime ?? '') ||
          examRoutinePatternKey(a).localeCompare(examRoutinePatternKey(b)),
      );
    if (papers.length === 0) {
      throw apiError(422, 'NO_PATTERN', 'That exam has no paper with a date');
    }
    const firstDay = papers[0]!.date;
    const lastDay = papers[papers.length - 1]!.date;
    if (examRoutineWindowTooLong(firstDay, lastDay)) {
      throw apiError(
        422,
        'PATTERN_TOO_LONG',
        `That exam's papers run over more than ${EXAM_ROUTINE_MAX_WINDOW_DAYS} days`,
        { maxDays: EXAM_ROUTINE_MAX_WINDOW_DAYS },
      );
    }
    const nonWorkingDays = await this.attendance.nonWorkingDays(firstDay, lastDay, settings);
    return { id, pattern: { papers, nonWorkingDays } };
  }

  private async exam(id: string): Promise<ExamRow> {
    const exam = await this.db.tx.exam.findUnique({ where: { id } });
    if (!exam) throw new NotFoundException('Exam not found');
    return exam;
  }

  /** Of the papers the draft would move, those with marks already, in paper order. */
  private async withMarks(changed: Change[], papers: ExamRoutinePaper[]): Promise<string[]> {
    if (changed.length === 0) return [];
    const marked = await this.db.tx.examMark.findMany({
      where: { examSubjectId: { in: changed.map((c) => c.paperId) } },
      select: { examSubjectId: true },
      distinct: ['examSubjectId'],
    });
    const ids = new Set(marked.map((m) => m.examSubjectId));
    return papers.map((p) => p.id).filter((id) => ids.has(id));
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

  /**
   * Everything the generator reads, in a fixed order (the basis of the preview's version);
   * `settings`: the calendar settings when the caller has them already.
   */
  private async load(exam: ExamRow, settings?: StoredSettings): Promise<Loaded> {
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
    settings ??= (await this.attendance.load()).settings;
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
    const basis = {
      input,
      current: rows.map((r) => [r.id, current.get(r.id)!.examDate, r.startTime]),
    };
    return { input, current, saved, basis };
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

/**
 * The preview's version: everything the generator read and what was asked (the rules as parsed,
 * defaults included; or the source exam's dated papers and days off), hashed. Apply recomputes it,
 * so it writes exactly what was shown or nothing.
 */
function routineVersion(loaded: Loaded, ask: Record<string, unknown>): string {
  return createHash('sha256')
    .update(canonicalJson({ basis: loaded.basis, ...ask }))
    .digest('hex')
    .slice(0, 32);
}

/** ET-6's plan: the draft from the source's date sheet; papers it does not date stay as they are. */
function patternPlan(loaded: Loaded, source: { id: string; pattern: ExamRoutinePattern }): Plan {
  return {
    ask: { pattern: { sourceExamId: source.id, ...source.pattern } },
    draft: () => examRoutineFromPattern(loaded.input, source.pattern),
    keeps: (u) => u.reason === 'NOT_IN_PATTERN',
    audit: { source: 'routine-pattern', sourceExamId: source.id },
  };
}

/** A window longer than the generator drafts for (a mistyped year): 422 WINDOW_TOO_LONG. */
function checkWindow(exam: ExamRow): void {
  if (examRoutineWindowTooLong(dateFromDb(exam.startsOn), dateFromDb(exam.endsOn))) {
    throw apiError(
      422,
      'WINDOW_TOO_LONG',
      `The exam runs longer than ${EXAM_ROUTINE_MAX_WINDOW_DAYS} days; correct its dates first`,
      { maxDays: EXAM_ROUTINE_MAX_WINDOW_DAYS },
    );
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
