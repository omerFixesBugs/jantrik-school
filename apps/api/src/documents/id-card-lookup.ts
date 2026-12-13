import { Injectable, Module } from '@nestjs/common';
import { decodeVerifyCode, verifyCodeFromScan } from '@jantrik/shared';
import { RequestContext } from '../common/request-context.js';
import { Db } from '../tenancy/db.service.js';
import { DocumentCodes } from './document-codes.js';

/** What a scanned ID card QR names: its student, a cancelled card, or nothing in this institute. */
export type IdCardScan =
  { status: 'FOUND'; studentId: string } | { status: 'REVOKED' } | { status: 'NOT_FOUND' };

/**
 * The documents module's ID cards, for the fee counter (workload item 1, 13 Dec 2026): the QR on
 * a student's card (its verification URL, docs/documents.md) opens that student's ledger. Modules
 * talk through this service, never each other's tables.
 *
 * Only an ID card counts (a TC or a marksheet names a student too, but the counter scans cards),
 * and only this institute's: the query runs under the request's tenant (RLS) and names it too. A
 * revoked card (lost and reissued) is told apart, so the office knows to use the new one.
 *
 * Its own small Nest module, so the fees module can import it while the documents module imports
 * the fees module (for the dues on a TC) with no cycle between them.
 */
@Injectable()
export class IdCardLookup {
  constructor(
    private readonly db: Db,
    private readonly context: RequestContext,
  ) {}

  async byScan(scanned: string): Promise<IdCardScan> {
    const text = verifyCodeFromScan(scanned);
    const code = text === null ? null : decodeVerifyCode(text);
    if (code === null) return { status: 'NOT_FOUND' };
    const card = await this.db.tx.issuedDocument.findFirst({
      where: {
        tenantId: this.context.requireTenantId(),
        verifyCodeHash: new Uint8Array(DocumentCodes.hashOf(code)),
        kind: 'ID_CARD',
      },
      select: { studentId: true, revokedAt: true },
    });
    if (card === null) return { status: 'NOT_FOUND' };
    if (card.revokedAt !== null) return { status: 'REVOKED' };
    return { status: 'FOUND', studentId: card.studentId };
  }
}

@Module({ providers: [IdCardLookup], exports: [IdCardLookup] })
export class IdCardLookupModule {}
