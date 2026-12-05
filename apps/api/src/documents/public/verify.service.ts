import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { withContext, type TenantTx } from '@jantrik/db';
import {
  decodeVerifyCode,
  formatDocumentSerial,
  type IsoDate,
  type PublicDocumentStatus,
  type PublicVerification,
  type RegisteredDocumentKind,
} from '@jantrik/shared';
import type { Response } from 'express';
import { apiError } from '../../common/api-error.js';
import type { Env } from '../../config/env.js';
import { addressBucket } from '../../ingest/ingest.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RateLimiter } from '../../redis/rate-limiter.service.js';
import { DocumentCodes } from '../document-codes.js';

/** What document_verify answers for a paper (the S32 fields, the serial in parts). */
interface DocumentRow {
  instituteName: string;
  kind: RegisteredDocumentKind;
  serialYear: number;
  serialNo: number;
  studentNameBn: string | null;
  studentNameEn: string | null;
  classLabelBn: string | null;
  classLabelEn: string | null;
  issuedOn: IsoDate;
  status: PublicDocumentStatus;
}

/** What it answers for a paper of a deleted institute (6 Dec 2026): that it left, and its name. */
interface InstituteLeftRow {
  instituteName: string;
  status: 'INSTITUTE_LEFT';
}

type VerifyRow = DocumentRow | InstituteLeftRow;

/**
 * Lookups at once in one API process (review of #56, 9): each holds a transaction on the API's
 * shared pool (10 connections), so a flood of well-formed codes from many addresses never takes
 * them all from the institutes' own requests. Past it: 503 with Retry-After, no lookup.
 */
export const VERIFY_LOOKUPS_AT_ONCE = 8;

/** One answer for a malformed and an unknown code alike (review focus 1). */
const notFound = () => apiError(404, 'DOCUMENT_NOT_FOUND', 'No document has this code');

/**
 * Public document verification (sprint 1 P9a, docs/documents.md → Public verification): no login,
 * no institute's transaction. In order: the address's limits (before any database call), the
 * address's not-found budget (read only), the code's text (malformed: a miss, no database), then
 * document_verify (owner jantrik_verify) in a transaction with no institute and no person. A
 * found document never spends the not-found budget and is answered even once it is spent; no
 * budget is shared between addresses (decision P9-Q, changed after the review of #56). The code is never logged; an error logs its hash's first 8 hex characters.
 * A read-only institute's papers answer as any other's, and a deleted institute's never as
 * "revoked" (the owner's request of 6 Dec 2026, P9-H changed): only that it left Jantrik and its
 * registered name (proposed, decisions-pending VX-b).
 * Nothing in this folder imports Db, TenantJobRunner or AuditService (no-tenant-access.spec.ts).
 */
@Injectable()
export class DocumentVerifyService {
  private readonly logger = new Logger('DocumentVerify');
  private readonly limits: { perMin: number; perHour: number; missesPerHour: number };
  private lookups = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    config: ConfigService<Env, true>,
  ) {
    this.limits = {
      perMin: config.get('DOCUMENT_VERIFY_PER_ADDRESS_PER_MIN', { infer: true }),
      perHour: config.get('DOCUMENT_VERIFY_PER_ADDRESS_PER_HOUR', { infer: true }),
      missesPerHour: config.get('DOCUMENT_VERIFY_MISSES_PER_HOUR', { infer: true }),
    };
  }

  async verify(code: string, ip: string | null, res: Response): Promise<PublicVerification> {
    const bucket = addressBucket(ip);
    // 1. The address's own limits; refused requests spend nothing (consumeIfAllowed).
    await this.limiter.consumeIfAllowed(
      { key: `verify-min:${bucket}`, limit: this.limits.perMin, windowSec: 60 },
      { key: `verify-hour:${bucket}`, limit: this.limits.perHour, windowSec: 3600 },
    );
    // 2. The not-found budget, read only. Once it is spent, the address's guesses (malformed or
    // unknown codes) wait out the hour, but a real paper still verifies: anyone sharing the
    // address (a school's Wi-Fi, a carrier's NAT) cannot lock verification out (review of #56, 3).
    const misses = await this.limiter.peek(`verify-miss:${bucket}`);
    const spent = misses.count >= this.limits.missesPerHour;
    const miss = (): Promise<never> => {
      if (spent) {
        res.setHeader('Retry-After', String(misses.retryAfter));
        throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
      }
      return this.miss(bucket);
    };
    // 3. The code: malformed is a miss, answered as an unknown code, without the database.
    const bytes = decodeVerifyCode(code);
    if (bytes === null) return miss();
    const hash = DocumentCodes.hashOf(bytes);
    if (this.lookups >= VERIFY_LOOKUPS_AT_ONCE) {
      res.setHeader('Retry-After', '1');
      throw apiError(503, 'BUSY', 'Busy right now; try again in a moment');
    }
    let row: VerifyRow | null;
    this.lookups++;
    try {
      row = await this.lookup(hash);
    } catch (error) {
      this.logger.error(
        `document_verify failed for hash ${hash.subarray(0, 4).toString('hex')}: ${(error as Error).name}`,
      );
      throw error;
    } finally {
      this.lookups--;
    }
    if (row === null) return miss();
    // An institute that left Jantrik (deleted): only that and its registered name, never a
    // paper's fields or "revoked". A found code, so the not-found budget is not spent.
    if (row.status === 'INSTITUTE_LEFT') {
      return { status: 'INSTITUTE_LEFT', institute: { name: row.instituteName } };
    }
    return {
      institute: { name: row.instituteName },
      kind: row.kind,
      serial: formatDocumentSerial(row.kind, row.serialYear, row.serialNo),
      student: { nameBn: row.studentNameBn, nameEn: row.studentNameEn },
      classAtIssue: { bn: row.classLabelBn, en: row.classLabelEn },
      issuedOn: row.issuedOn,
      status: row.status === 'VALID' ? 'VALID' : 'REVOKED',
    };
  }

  /** Count a not-found answer on this address only, then answer it (the same 404 for all). */
  async miss(bucket: string): Promise<never> {
    await this.limiter.hit({
      key: `verify-miss:${bucket}`,
      limit: this.limits.missesPerHour,
      windowSec: 3600,
    });
    throw notFound();
  }

  /** The function call, with no institute and no person (the public route's only way in). */
  private lookup(hash: Buffer): Promise<VerifyRow | null> {
    return withContext(
      this.prisma.client,
      {},
      async (tx: TenantTx) => {
        const [row] = await tx.$queryRaw<{ v: VerifyRow | null }[]>`
          SELECT public.document_verify(${hash}::bytea) AS v`;
        return row?.v ?? null;
      },
      { timeout: 5_000, maxWait: 5_000 },
    );
  }
}
