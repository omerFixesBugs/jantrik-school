import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { PublicVerification } from '@jantrik/shared';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators.js';
import { clientAddress } from '../../ingest/ingest.service.js';
import { DocumentVerifyService } from './verify.service.js';

/**
 * GET /public/verify/:code (sprint 1 P9a, docs/documents.md → Public verification): anyone with a
 * document's QR or its typed code sees whether it is genuine and still valid: exactly the S32
 * fields. No login, no institute's transaction, never cached (every answer, errors too).
 */
@Controller('public/verify')
@Public()
export class DocumentVerifyController {
  constructor(private readonly verifier: DocumentVerifyService) {}

  @Get(':code')
  verify(
    @Param('code') code: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicVerification> {
    // Set first, so the 404 and 429 answers carry it too.
    res.setHeader('Cache-Control', 'no-store');
    // An IPv4-mapped IPv6 address (::ffff:a.b.c.d, a dual-stack socket) counts as its IPv4
    // address, never as the one /64 every mapped address shares (review of #56, 1).
    return this.verifier.verify(code, clientAddress(req.ip), res);
  }
}
