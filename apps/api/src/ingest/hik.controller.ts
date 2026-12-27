import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseHikEvent } from '@jantrik/shared';
import type { Request, Response } from 'express';
import type { IngestEnv } from '../config/ingest-env.js';
import { drainBody, readHikBody } from './hik-body.js';
import { readDigest } from './hik-digest.js';
import { HikService } from './hik.service.js';
import { reply } from './ingest.controller.js';
import { clientAddress } from './ingest.service.js';

/** The event part kept from a post (P2-10.5); pictures and the rest are drained unseen. */
const HIK_EVENT_MAX_BYTES = 64 * 1024;

/**
 * Hikvision terminals posting their events (ISAPI HTTP Listening) to `/hik/<key>`, with digest
 * authentication (phase 2 item 10a, docs/devices.md → Hikvision terminals). Every request passes
 * `HikService.admit` first (limits, the key, the digest, the database). A GET (the terminal's
 * test, perhaps) has no body and only marks the terminal seen. Answers are plain text like
 * ZKTeco's: 200 `OK`, 401 with a digest challenge after the body is drained (2 MB at most), 403,
 * 404, 413 past 2 MB (the rest left unread and the connection closed), 429 with `Retry-After`.
 * Answers before the body was read (403, 404, 429) close the connection too (`reply`).
 */
@Controller('hik')
export class HikController {
  private readonly drainBytes: number;

  constructor(
    private readonly hik: HikService,
    config: ConfigService<IngestEnv, true>,
  ) {
    this.drainBytes = config.get('INGEST_MAX_DRAIN_BYTES', { infer: true });
  }

  @Post(':key')
  async post(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.handle(req, res);
  }

  @Get(':key')
  async get(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.handle(req, res);
  }

  private async handle(req: Request, res: Response): Promise<void> {
    const key = (req.params as Record<string, unknown>)['key'];
    const result = await this.hik.admit({
      ip: clientAddress(req.ip),
      key: typeof key === 'string' ? key : undefined,
      digest: readDigest(req.headers.authorization, { method: req.method, uri: req.originalUrl }),
    });
    switch (result.kind) {
      case 'limited':
        return reply(res, 429, 'ERROR', { 'Retry-After': String(result.retryAfter) });
      case 'not-found':
        return reply(res, 404, 'Not Found');
      case 'refused':
        return reply(res, 403, 'ERROR');
      case 'challenge': {
        // Drained first, so the terminal can answer on the same connection.
        const { ended, overflow } = await drainBody(req, this.drainBytes);
        if (overflow) return reply(res, 413, 'ERROR');
        if (!ended) return;
        const challenge = await this.hik.challenge(result.key, result.stale);
        return reply(res, 401, 'ERROR', { 'WWW-Authenticate': challenge });
      }
      case 'accepted': {
        const body = await readHikBody(req, HIK_EVENT_MAX_BYTES, this.drainBytes);
        if (body.overflow) return reply(res, 413, 'ERROR');
        if (!body.ended) return;
        const event = body.event === null ? null : parseHikEvent(body.event);
        if (!(await this.hik.store(result.device, event, body.problem))) {
          return reply(res, 403, 'ERROR');
        }
        return reply(res, 200, 'OK');
      }
    }
  }
}
