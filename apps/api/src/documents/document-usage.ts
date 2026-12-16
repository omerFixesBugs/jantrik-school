import { Injectable, Module } from '@nestjs/common';
import { Db } from '../tenancy/db.service.js';

/** Documents issued to students, for other modules (CLAUDE.md rule 4). */
@Injectable()
export class DocumentUsage {
  constructor(private readonly db: Db) {}

  /**
   * Leavers who hold a leaving document (not revoked): undoing a promotion run must not make such
   * a student ACTIVE again. Any live TC counts: the student was ACTIVE when the run made them
   * leave, and an ACTIVE student holds no live TC (issuing one makes them leave, a return revokes
   * it), so every live TC was issued since, whatever the clocks say (round 2). A testimonial may be
   * given to an ACTIVE student, so only one made since their row was applied counts.
   */
  async leavingDocumentsSince(since: Map<string, Date>): Promise<Set<string>> {
    if (since.size === 0) return new Set();
    const rows = await this.db.tx.issuedDocument.findMany({
      where: {
        studentId: { in: [...since.keys()] },
        kind: { in: ['TC', 'TESTIMONIAL'] },
        revokedAt: null,
      },
      select: { studentId: true, kind: true, createdAt: true },
    });
    return new Set(
      rows
        .filter(
          (r) => r.kind === 'TC' || r.createdAt.getTime() >= since.get(r.studentId)!.getTime(),
        )
        .map((r) => r.studentId),
    );
  }
}

/** No imports, so any module may use it without a cycle. */
@Module({ providers: [DocumentUsage], exports: [DocumentUsage] })
export class DocumentUsageModule {}
