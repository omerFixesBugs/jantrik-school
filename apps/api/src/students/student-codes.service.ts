import { Injectable } from '@nestjs/common';
import {
  DEFAULT_CODE_PATTERN,
  classCodeToken,
  codePatternHasClass,
  defaultCodePrefix,
  parseStudentCode,
  renderStudentCode,
  type StudentSettings,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';

/**
 * How many already-taken codes we skip before giving up (imported/seeded codes can collide).
 * Kept small: each try holds the counter row lock, blocking other admissions.
 */
const MAX_SKIPS = 200;

/**
 * student_code generation: the tenant's pattern (default {PREFIX}-{YEAR}-{NNNN}) with a per-year
 * counter in student_code_counters, per year and class when the pattern has {CLASS} (SID-1). The
 * counter row is upserted with ON CONFLICT … RETURNING, so concurrent admissions queue on its row
 * lock and never get the same number. An imported or typed code that fits the pattern moves its
 * counter past it; a code given up by a change (retired_student_codes) is never given again.
 */
@Injectable()
export class StudentCodesService {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
    private readonly audit: AuditService,
  ) {}

  async settings(): Promise<{ codePrefix: string; codePattern: string }> {
    const tx = this.db.tx;
    const row = await tx.studentSettings.findFirst();
    if (row) return { codePrefix: row.codePrefix, codePattern: row.codePattern };
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: this.context.requirePrincipal().tenantId! },
      select: { slug: true },
    });
    return { codePrefix: defaultCodePrefix(tenant.slug), codePattern: DEFAULT_CODE_PATTERN };
  }

  async get(): Promise<StudentSettings> {
    const s = await this.settings();
    const year = await this.currentYearNumber();
    // With {CLASS}: the first class's next code.
    const classCode = codePatternHasClass(s.codePattern)
      ? ((
          await this.db.tx.classLevel.findFirst({
            where: { isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
            select: { code: true },
          })
        )?.code ?? 'CLASS_1')
      : undefined;
    const counter = await this.db.tx.studentCodeCounter.findFirst({
      where: { year, scope: this.scope(s.codePattern, classCode) },
    });
    return {
      ...s,
      example: renderStudentCode(s.codePattern, {
        prefix: s.codePrefix,
        year,
        seq: counter?.nextValue ?? 1,
        classCode,
      }),
    };
  }

  async update(input: { codePrefix: string; codePattern: string }): Promise<StudentSettings> {
    const tx = this.db.tx;
    const tenantId = this.context.requirePrincipal().tenantId!;
    const before = await this.settings();
    await tx.studentSettings.upsert({
      where: { tenantId },
      create: { tenantId, ...input },
      update: input,
    });
    await this.audit.record({
      entity: 'student_settings',
      entityId: tenantId,
      action: 'UPDATE',
      oldValues: before,
      newValues: input,
    });
    return this.get();
  }

  /**
   * The next free code for an enrolment in `year` (calendar year the academic year starts) and the
   * class level `classCode` (for {CLASS}).
   */
  async next(year: number, classCode: string): Promise<string> {
    const tx = this.db.tx;
    const s = await this.settings();
    const scope = this.scope(s.codePattern, classCode);
    await this.lockCounters();
    for (let i = 0; i < MAX_SKIPS; i++) {
      const [row] = await tx.$queryRaw<{ seq: number }[]>`
        INSERT INTO student_code_counters (id, tenant_id, year, scope, next_value, updated_at)
        VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${year}, ${scope}, 2, now())
        ON CONFLICT (tenant_id, year, scope)
          DO UPDATE SET next_value = student_code_counters.next_value + 1, updated_at = now()
        RETURNING next_value - 1 AS seq`;
      const code = renderStudentCode(s.codePattern, {
        prefix: s.codePrefix,
        year,
        seq: row!.seq,
        classCode,
      });
      if (!(await this.isTaken(code))) return code;
    }
    throw apiError(409, 'CODE_EXHAUSTED', 'No free student code: change the pattern');
  }

  /**
   * An imported or typed code: if it fits the pattern, its counter moves past its number, so no
   * later code collides with it (SID). `year`: for a pattern without {YEAR}/{YY}.
   */
  async noteTaken(code: string, year: number): Promise<void> {
    const s = await this.settings();
    const parsed = parseStudentCode(s.codePattern, s.codePrefix, code);
    if (!parsed || !Number.isSafeInteger(parsed.seq) || parsed.seq >= 2_000_000_000) return;
    // A code that only looks like the pattern (SS-1234-0001): the counters keep 1900–2200 (CHECK).
    const counterYear = parsed.year ?? year;
    if (counterYear < 1900 || counterYear > 2200) return;
    const scope = codePatternHasClass(s.codePattern) ? (parsed.classToken ?? '') : '';
    await this.lockCounters();
    await this.db.tx.$executeRaw`
      INSERT INTO student_code_counters (id, tenant_id, year, scope, next_value, updated_at)
      VALUES (gen_random_uuid(), (SELECT app_current_tenant_id()), ${counterYear}, ${scope},
        ${parsed.seq + 1}, now())
      ON CONFLICT (tenant_id, year, scope)
        DO UPDATE SET next_value = GREATEST(student_code_counters.next_value, EXCLUDED.next_value),
          updated_at = now()`;
  }

  /** A live student's code, or one given up (never given again, SID-2). */
  async isTaken(code: string, exceptStudentId?: string): Promise<boolean> {
    const tx = this.db.tx;
    // Live first, then retired (never together): a code retired in between is seen in the second.
    const live = await tx.student.findFirst({
      where: { studentCode: code, ...(exceptStudentId ? { id: { not: exceptStudentId } } : {}) },
      select: { id: true },
    });
    if (live) return true;
    return (
      (await tx.retiredStudentCode.findFirst({ where: { code }, select: { id: true } })) !== null
    );
  }

  /**
   * One writer of the institute's counters at a time (review of #122): an import chunk touches
   * several counter rows (a class or a year each), so two at once could lock them crosswise.
   */
  private async lockCounters(): Promise<void> {
    await this.db.tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(
        'student-codes:' || (SELECT app_current_tenant_id())::text, 0))`;
  }

  /** The counter's scope: the class token when the pattern has {CLASS}, else ''. */
  private scope(pattern: string, classCode: string | undefined): string {
    return codePatternHasClass(pattern) ? classCodeToken(classCode ?? '') : '';
  }

  async currentYear(): Promise<number> {
    return this.currentYearNumber();
  }

  private async currentYearNumber(): Promise<number> {
    const year = await this.db.tx.academicYear.findFirst({
      where: { isCurrent: true },
      select: { startDate: true },
    });
    return (year?.startDate ?? new Date()).getUTCFullYear();
  }
}
