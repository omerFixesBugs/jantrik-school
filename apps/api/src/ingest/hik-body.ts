import type { Request } from 'express';

/**
 * How a Hikvision terminal's post is read (P2-10.5): as a stream, never whole. The first part that
 * is JSON or XML (the event) is kept, at most `keep` bytes; every other part (pictures) is read
 * off the socket and thrown away unseen; past `max` bytes in all the reading stops. Nothing of a
 * body is ever logged.
 */
export interface HikBody {
  /** False when the body was cut off or passed `max` (then nothing can be stored). */
  ended: boolean;
  /** True when it passed `max`: the rest is left unread; answer 413 and close the connection. */
  overflow: boolean;
  /** The event part's text; null when there was none (`problem` says whether that is wrong). */
  event: string | null;
  /** UNREADABLE: a body with bytes but no readable event (too long, a broken multipart). */
  problem: 'UNREADABLE' | null;
}

/** The longest header block of one multipart part. */
const MAX_PART_HEADERS = 8 * 1024;
const CRLF = Buffer.from('\r\n');
const HEADERS_END = Buffer.from('\r\n\r\n');

/** A multipart boundary from the Content-Type, when the body is multipart. */
export function multipartBoundary(contentType: string | undefined): string | null {
  if (!contentType || !/^\s*multipart\//i.test(contentType)) return null;
  const m = /;\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))\s*(?:;|$)/i.exec(contentType);
  return m ? (m[1] ?? m[2]!) : null;
}

/** Whether a part's headers say it is the event: JSON or XML, or no type and not a file. */
function isEventPart(headers: string): boolean {
  const type = /^content-type:\s*([^\r\n;]*)/im.exec(headers)?.[1]?.trim().toLowerCase();
  if (type) return /^(application|text)\/([a-z0-9.+-]*\+)?(json|xml)$/.test(type);
  const disposition = /^content-disposition:\s*([^\r\n]*)/im.exec(headers)?.[1] ?? '';
  return !/\bfilename\*?=/i.test(disposition);
}

/**
 * Finds the first event part of a multipart body fed to it chunk by chunk, holding at most the
 * kept part (`keep` bytes) and a delimiter's length of the rest at any time.
 */
export class FirstEventPart {
  /** The event part's bytes, once its end was seen. */
  event: Buffer | null = null;
  /** The event part was longer than `keep`, or the multipart broke: no event. */
  broken = false;
  private readonly delimiter: Buffer;
  /** A CRLF in front, so the first delimiter (at the very start) is found like the others. */
  private buf: Buffer = CRLF;
  private state: 'preamble' | 'after-delimiter' | 'headers' | 'body' | 'done' = 'preamble';
  private keeping = false;
  private kept: Buffer[] = [];
  private keptSize = 0;

  constructor(
    boundary: string,
    private readonly keep: number,
  ) {
    this.delimiter = Buffer.from(`\r\n--${boundary}`);
  }

  get done(): boolean {
    return this.state === 'done';
  }

  push(chunk: Buffer): void {
    if (this.state === 'done') return;
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    this.run();
  }

  private finish(broken: boolean): void {
    this.broken = this.broken || broken;
    this.state = 'done';
    this.buf = Buffer.alloc(0);
    this.kept = [];
  }

  /** Takes `n` bytes of the current part's body off the buffer. */
  private consume(n: number): void {
    if (this.keeping && n > 0) {
      this.keptSize += n;
      if (this.keptSize > this.keep) return this.finish(true);
      this.kept.push(Buffer.from(this.buf.subarray(0, n)));
    }
    this.buf = this.buf.subarray(n);
  }

  private run(): void {
    for (;;) {
      switch (this.state) {
        case 'done':
          return;
        case 'preamble':
        case 'body': {
          const at = this.buf.indexOf(this.delimiter);
          if (at < 0) {
            // Keep only what could be the start of a delimiter split across chunks.
            const safe = Math.max(0, this.buf.length - (this.delimiter.length - 1));
            if (this.state === 'body') this.consume(safe);
            else this.buf = this.buf.subarray(safe);
            return;
          }
          if (this.state === 'body') {
            this.consume(at);
            if ((this.state as string) === 'done') return;
            if (this.keeping) {
              this.event = Buffer.concat(this.kept);
              return this.finish(false);
            }
          } else this.buf = this.buf.subarray(at);
          this.buf = this.buf.subarray(this.delimiter.length);
          this.state = 'after-delimiter';
          break;
        }
        case 'after-delimiter': {
          // `--` ends the body; otherwise optional padding, then CRLF and the part's headers.
          if (this.buf.length < 2) return;
          if (this.buf[0] === 0x2d && this.buf[1] === 0x2d) return this.finish(this.event === null);
          const eol = this.buf.indexOf(CRLF);
          if (eol < 0) {
            if (this.buf.length > 256) return this.finish(true);
            return;
          }
          if (!/^[ \t]*$/.test(this.buf.subarray(0, eol).toString('latin1'))) {
            return this.finish(true);
          }
          this.buf = this.buf.subarray(eol + 2);
          this.state = 'headers';
          break;
        }
        case 'headers': {
          // A part with no headers at all starts with the blank line itself.
          const end = this.buf.subarray(0, 2).equals(CRLF) ? -2 : this.buf.indexOf(HEADERS_END);
          if (end === -1) {
            if (this.buf.length > MAX_PART_HEADERS) return this.finish(true);
            return;
          }
          const headers = end < 0 ? '' : this.buf.subarray(0, end).toString('latin1');
          if (headers.length > MAX_PART_HEADERS) return this.finish(true);
          this.buf = this.buf.subarray(end < 0 ? 2 : end + 4);
          this.keeping = isEventPart(headers);
          this.kept = [];
          this.keptSize = 0;
          this.state = 'body';
          break;
        }
      }
    }
  }
}

/**
 * Feeds the body's chunks to `onChunk` until it answers false (reading stops there and the rest
 * stays on the socket, so a 413 can still be sent before the connection is closed) or the body
 * ends. `broken`: cut off or failed.
 */
function readChunks(
  req: Request,
  onChunk: (chunk: Buffer) => boolean,
): Promise<'ended' | 'stopped' | 'broken'> {
  return new Promise((resolve) => {
    const done = (result: 'ended' | 'stopped' | 'broken') => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onBroken);
      req.off('close', onBroken);
      resolve(result);
    };
    const onData = (chunk: Buffer) => {
      if (onChunk(chunk)) return;
      req.pause();
      done('stopped');
    };
    const onEnd = () => done('ended');
    const onBroken = () => done('broken');
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onBroken);
    req.on('close', onBroken);
    req.resume();
  });
}

/**
 * Reads a Hikvision post's body within the caps. A multipart body gives its first event part; any
 * other body is the event itself when it fits in `keep` bytes (a longer one is drained and
 * UNREADABLE).
 */
export async function readHikBody(req: Request, keep: number, max: number): Promise<HikBody> {
  const boundary = multipartBoundary(req.headers['content-type']);
  const parts = boundary === null ? null : new FirstEventPart(boundary, keep);
  const plain: Buffer[] = [];
  let size = 0;
  const read = await readChunks(req, (chunk) => {
    size += chunk.length;
    if (size > max) return false;
    if (parts) parts.push(chunk);
    else if (size <= keep) plain.push(chunk);
    else plain.length = 0;
    return true;
  });
  if (read !== 'ended') {
    return { ended: false, overflow: read === 'stopped', event: null, problem: null };
  }
  if (size === 0) return { ended: true, overflow: false, event: null, problem: null };
  if (parts) {
    return parts.event
      ? { ended: true, overflow: false, event: parts.event.toString('utf8'), problem: null }
      : { ended: true, overflow: false, event: null, problem: 'UNREADABLE' };
  }
  if (size > keep) return { ended: true, overflow: false, event: null, problem: 'UNREADABLE' };
  return {
    ended: true,
    overflow: false,
    event: Buffer.concat(plain).toString('utf8'),
    problem: null,
  };
}

/** Reads a body off the socket unseen, within `max` (the 401s' drains). */
export async function drainBody(
  req: Request,
  max: number,
): Promise<{ ended: boolean; overflow: boolean }> {
  let size = 0;
  const read = await readChunks(req, (chunk) => (size += chunk.length) <= max);
  return { ended: read === 'ended', overflow: read === 'stopped' };
}
