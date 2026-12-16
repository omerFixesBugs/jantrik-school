import { Injectable, Module } from '@nestjs/common';
import { Db } from '../tenancy/db.service.js';

/** Documents issued to students, for other modules (CLAUDE.md rule 4). */
@Injectable()
export class DocumentUsage {
  constructor(private readonly db: Db) {}

  /**
   * Students given a leaving document (a TC or a testimonial, not revoked) after their moment:
   * undoing a promotion run must not make such a leaver ACTIVE again. By when the document was
   * made (`created_at`), not its calendar date: one issued earlier on the apply's day is not one
   * issued since.
   */
  async leavingDocumentsSince(since: Map<string, Date>): Promise<Set<string>> {
    if (since.size === 0) return new Set();
    const rows = await this.db.tx.issuedDocument.findMany({
      where: {
        studentId: { in: [...since.keys()] },
        kind: { in: ['TC', 'TESTIMONIAL'] },
        revokedAt: null,
      },
      select: { studentId: true, createdAt: true },
    });
    return new Set(
      rows
        .filter((r) => r.createdAt.getTime() >= since.get(r.studentId)!.getTime())
        .map((r) => r.studentId),
    );
  }
}

/** No imports, so any module may use it without a cycle. */
@Module({ providers: [DocumentUsage], exports: [DocumentUsage] })
export class DocumentUsageModule {}
