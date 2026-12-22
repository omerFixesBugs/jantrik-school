import type { AttendanceSettingsService } from '../../attendance/attendance-settings.service.js';
import type { AuditService } from '../../audit/audit.module.js';
import type { Db } from '../../tenancy/db.service.js';
import type { ExamRosterService } from '../marks/exam-roster.service.js';
import type { ExamService } from '../structure/exam.service.js';
import { ExamRoutineService } from './exam-routine.service.js';

// ET-6's pattern sources and preview against a fake request transaction (review of #181): what
// the service asks the database for, and what it does when an exam goes between two reads. The
// answers themselves are covered by test/exam-routine-pattern.e2e-spec.ts.

interface Row {
  examId: string;
  examClassId: string;
  classLevelId: string;
  subjectId: string;
  studyGroupId: string | null;
  isElective: boolean;
  sortOrder: number;
  examDate: Date | null;
  startTime: string | null;
}

type Where = Record<string, unknown>;

const same = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

/** Prisma's `where` as these reads use it: equality, `not`, `in`, `OR`, `AND`. */
function matches(row: object, where: Where = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Where[]).some((c) => matches(row, c));
    if (key === 'AND') return (cond as Where[]).every((c) => matches(row, c));
    const value = (row as Record<string, unknown>)[key];
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return same(value, cond);
    const c = cond as { not?: unknown; in?: unknown[] };
    if ('in' in c) return c.in!.some((x) => same(value, x));
    if ('not' in c) return !same(value, c.not);
    return true;
  });
}

const T = '00000000-0000-4000-8000-000000000001';
const JUNE = '00000000-0000-4000-8000-000000000002';
const SEPTEMBER = '00000000-0000-4000-8000-000000000003';
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const row = (examId: string, over: Partial<Row> = {}): Row => ({
  examId,
  examClassId: `class-${examId}`,
  classLevelId: 'six',
  subjectId: 'bangla',
  studyGroupId: null,
  isElective: false,
  sortOrder: 0,
  examDate: null,
  startTime: null,
  ...over,
});
const exam = (id: string, startsOn: string, endsOn: string) => ({
  id,
  academicYearId: 'year',
  startsOn: day(startsOn),
  endsOn: day(endsOn),
  status: 'SETUP' as const,
  nameBn: `পরীক্ষা ${id.slice(-1)}`,
  nameEn: `Exam ${id.slice(-1)}`,
  academicYear: { id: 'year', name: '2026' },
});

/**
 * November's exam (class 6 Bangla), June's and September's (class 6 Bangla dated, and a class 10
 * paper in June), recording every read. `gone`: exams that vanish after the paper reads.
 */
function setup(gone: string[] = []) {
  const rows: Row[] = [
    row(T),
    row(JUNE, { examDate: day('2026-06-01'), startTime: '10:00' }),
    row(JUNE, {
      classLevelId: 'ten',
      subjectId: 'physics',
      examDate: day('2026-06-02'),
      startTime: '10:00',
    }),
    row(SEPTEMBER, { examDate: day('2026-09-01'), startTime: '09:30' }),
  ];
  const exams = [
    exam(T, '2026-11-01', '2026-11-30'),
    exam(JUNE, '2026-06-01', '2026-06-30'),
    exam(SEPTEMBER, '2026-09-01', '2026-09-20'),
  ];
  const calls: { model: string; op: string; where: Where }[] = [];
  const groupBy = (args: {
    by: (keyof Row)[];
    where?: Where;
    _count?: object;
    _min?: object;
    _max?: object;
  }) => {
    const groups = new Map<string, Row[]>();
    for (const r of rows.filter((x) => matches(x, args.where))) {
      const key = args.by.map((k) => String(r[k])).join('|');
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups.values()].map((list) => {
      const dates = list.flatMap((r) => (r.examDate ? [r.examDate.getTime()] : []));
      return {
        ...Object.fromEntries(args.by.map((k) => [k, list[0]![k]])),
        ...(args._count ? { _count: { _all: list.length } } : {}),
        ...(args._min
          ? { _min: { examDate: dates.length ? new Date(Math.min(...dates)) : null } }
          : {}),
        ...(args._max
          ? { _max: { examDate: dates.length ? new Date(Math.max(...dates)) : null } }
          : {}),
      };
    });
  };
  const handlers: Record<string, Record<string, (args: { where?: Where }) => unknown>> = {
    examSubject: {
      findMany: (a) => rows.filter((r) => matches(r, a.where)),
      groupBy: (a) => groupBy(a as Parameters<typeof groupBy>[0]),
    },
    exam: {
      findUnique: (a) => exams.find((e) => e.id === (a.where as { id: string }).id) ?? null,
      findMany: (a) => exams.filter((e) => !gone.includes(e.id) && matches(e, a.where)),
    },
  };
  const tx = new Proxy(
    {},
    {
      get: (_, model: string) =>
        new Proxy(
          {},
          {
            get:
              (__, op: string) =>
              async (args: { where?: Where } = {}) => {
                calls.push({ model, op, where: args.where ?? {} });
                const handler = handlers[model]?.[op];
                if (handler) return handler(args);
                return op === 'count' ? 0 : op.startsWith('findUnique') ? null : [];
              },
          },
        ),
    },
  );
  const attendance = {
    load: vi.fn(async () => ({ settings: { weeklyOffDays: [5] } })),
    nonWorkingDays: vi.fn(async () => ({})),
    nonWorkingDay: vi.fn(async () => null),
  };
  const service = new ExamRoutineService(
    { tx } as unknown as Db,
    {} as AuditService,
    { enrolled: async () => [] } as unknown as ExamService,
    { choices: async () => new Map() } as unknown as ExamRosterService,
    attendance as unknown as AttendanceSettingsService,
  );
  return { service, calls, attendance };
}

describe('ExamRoutineService: the pattern sources and preview (ET-6)', () => {
  it('reads only papers bounded to this exam’s subjects or to chosen exams, never all of them', async () => {
    const { service, calls } = setup();
    const out = await service.patternSources(T);
    expect(out.defaultId).toBe(SEPTEMBER);
    expect(out.sources.map((s) => s.id)).toEqual([SEPTEMBER, JUNE]);
    const reads = calls.filter((c) => c.model === 'examSubject');
    expect(reads.length).toBeGreaterThan(0);
    for (const { where } of reads) {
      const examId = where['examId'];
      const bounded =
        typeof examId === 'string' ||
        (typeof examId === 'object' && examId !== null && 'in' in examId) ||
        'subjectId' in where ||
        'classLevelId' in where;
      expect(bounded, JSON.stringify(where)).toBe(true);
    }
  });

  it('leaves out an exam deleted between two reads, never a 500', async () => {
    const { service } = setup([SEPTEMBER]);
    const out = await service.patternSources(T);
    expect(out.sources.map((s) => s.id)).toEqual([JUNE]);
    expect(out.defaultId).toBe(JUNE);
  });

  it('loads the calendar settings once for a pattern preview', async () => {
    const { service, attendance } = setup();
    const preview = await service.patternPreview(T, { sourceExamId: JUNE });
    expect(preview.slots).toHaveLength(1);
    expect(attendance.load).toHaveBeenCalledTimes(1);
  });
});
