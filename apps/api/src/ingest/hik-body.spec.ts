import { Readable } from 'node:stream';
import type { Request } from 'express';
import { FirstEventPart, drainBody, multipartBoundary, readHikBody } from './hik-body.js';

const B = 'MIME_boundary';
const EVENT = '{"eventType":"AccessControllerEvent","dateTime":"2026-10-20T08:00:00+06:00"}';
const PICTURE = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.from('\r\n--MIME_boundar not quite a delimiter \r\n'),
  Buffer.alloc(3000, 0xab),
  Buffer.from([0xff, 0xd9]),
]);

const part = (headers: string[], body: Buffer | string) =>
  Buffer.concat([
    Buffer.from(`--${B}\r\n${headers.map((h) => `${h}\r\n`).join('')}\r\n`),
    Buffer.from(body),
    Buffer.from('\r\n'),
  ]);
const eventPart = (type = 'application/json', body: string = EVENT) =>
  part([`Content-Disposition: form-data; name="event_log"`, `Content-Type: ${type}`], body);
const picturePart = () =>
  part(
    [
      'Content-Disposition: form-data; name="Picture"; filename="Picture.jpg"',
      'Content-Type: image/jpeg',
    ],
    PICTURE,
  );
const multipart = (...parts: Buffer[]) => Buffer.concat([...parts, Buffer.from(`--${B}--\r\n`)]);

/** Feeds the body in chunks of `size` bytes; the event part's text or null, and `broken`. */
function firstEvent(body: Buffer, size: number, keep = 64 * 1024) {
  const p = new FirstEventPart(B, keep);
  for (let i = 0; i < body.length; i += size) p.push(body.subarray(i, i + size));
  return { event: p.event?.toString('utf8') ?? null, broken: p.broken, done: p.done };
}

const requestOf = (chunks: Buffer[], contentType?: string) =>
  Object.assign(Readable.from(chunks), {
    headers: contentType ? { 'content-type': contentType } : {},
  }) as unknown as Request;

describe('the multipart boundary', () => {
  it('comes from a multipart Content-Type, quoted or not', () => {
    expect(multipartBoundary(`multipart/form-data; boundary=${B}`)).toBe(B);
    expect(multipartBoundary('Multipart/Mixed; charset=x; Boundary="a b;c"')).toBe('a b;c');
    expect(multipartBoundary('application/json')).toBeNull();
    expect(multipartBoundary('multipart/form-data')).toBeNull();
    expect(multipartBoundary(undefined)).toBeNull();
    expect(multipartBoundary(`multipart/form-data; boundary=${'x'.repeat(71)}`)).toBeNull();
  });
});

describe('the first event part', () => {
  it('keeps the JSON part and skips the picture, whatever the chunk sizes', () => {
    for (const body of [
      multipart(eventPart(), picturePart()),
      multipart(picturePart(), eventPart()),
      multipart(picturePart(), eventPart('application/xml'), picturePart()),
      Buffer.concat([Buffer.from('preamble\r\n'), multipart(eventPart())]),
    ]) {
      for (const size of [1, 2, 3, 7, 16, 64, 1000, body.length]) {
        expect(firstEvent(body, size), `chunks of ${size}`).toEqual({
          event: EVENT,
          broken: false,
          done: true,
        });
      }
    }
  });

  it('takes JSON or XML types, or a part with no type and no file name', () => {
    for (const type of ['application/json; charset=utf-8', 'text/xml', 'application/ld+json']) {
      expect(firstEvent(multipart(eventPart(type)), 5).event).toBe(EVENT);
    }
    const untyped = part(['Content-Disposition: form-data; name="event_log"'], EVENT);
    expect(firstEvent(multipart(picturePart(), untyped), 9).event).toBe(EVENT);
    // A part with no headers at all.
    const bare = Buffer.from(`--${B}\r\n\r\n${EVENT}\r\n--${B}--\r\n`);
    expect(firstEvent(bare, 4).event).toBe(EVENT);
  });

  it('no event: only pictures, text/plain, a typed file', () => {
    const file = part(
      ['Content-Disposition: form-data; name="x"; filename="a.json"', 'Content-Type: image/png'],
      EVENT,
    );
    for (const body of [
      multipart(picturePart()),
      multipart(eventPart('text/plain')),
      multipart(file),
    ]) {
      expect(firstEvent(body, 11)).toEqual({ event: null, broken: true, done: true });
    }
  });

  it('an event part longer than `keep` is no event; a body cut short has none', () => {
    expect(firstEvent(multipart(eventPart()), 13, EVENT.length - 1)).toEqual({
      event: null,
      broken: true,
      done: true,
    });
    expect(firstEvent(multipart(eventPart()), 13, EVENT.length).event).toBe(EVENT);
    const cut = multipart(eventPart());
    expect(firstEvent(cut.subarray(0, cut.length - 30), 13)).toEqual({
      event: null,
      broken: false,
      done: false,
    });
  });

  it('broken: junk after a delimiter, endless part headers', () => {
    expect(firstEvent(Buffer.from(`--${B}junk\r\n\r\n${EVENT}\r\n--${B}--`), 8).broken).toBe(true);
    const headers = Buffer.from(`--${B}\r\nX-Long: ${'h'.repeat(9000)}`);
    expect(firstEvent(headers, 100)).toEqual({ event: null, broken: true, done: true });
  });
});

describe('reading a post', () => {
  const MAX = 2 * 1024 * 1024;

  it('a plain body is the event when it fits', async () => {
    expect(
      await readHikBody(requestOf([Buffer.from(EVENT)], 'application/json'), 1024, MAX),
    ).toEqual({ ended: true, overflow: false, event: EVENT, problem: null });
    // Too long to keep: drained, UNREADABLE.
    expect(
      await readHikBody(requestOf([Buffer.from(EVENT), Buffer.from(EVENT)]), EVENT.length, MAX),
    ).toEqual({ ended: true, overflow: false, event: null, problem: 'UNREADABLE' });
  });

  it('an empty body only marks the terminal seen', async () => {
    expect(await readHikBody(requestOf([]), 1024, MAX)).toEqual({
      ended: true,
      overflow: false,
      event: null,
      problem: null,
    });
  });

  it('multipart: the event part; none is UNREADABLE', async () => {
    const type = `multipart/form-data; boundary=${B}`;
    const body = multipart(picturePart(), eventPart());
    const chunks = [body.subarray(0, 100), body.subarray(100, 2000), body.subarray(2000)];
    expect(await readHikBody(requestOf(chunks, type), 64 * 1024, MAX)).toEqual({
      ended: true,
      overflow: false,
      event: EVENT,
      problem: null,
    });
    expect(await readHikBody(requestOf([multipart(picturePart())], type), 1024, MAX)).toEqual({
      ended: true,
      overflow: false,
      event: null,
      problem: 'UNREADABLE',
    });
  });

  it('past `max` the reading stops: overflow', async () => {
    const big = [Buffer.alloc(600), Buffer.alloc(600)];
    expect(await readHikBody(requestOf(big), 100, 1000)).toEqual({
      ended: false,
      overflow: true,
      event: null,
      problem: null,
    });
    expect(await drainBody(requestOf(big), 1000)).toEqual({ ended: false, overflow: true });
    expect(await drainBody(requestOf(big), 1200)).toEqual({ ended: true, overflow: false });
  });

  it('a body that errors is not ended', async () => {
    const failing = Object.assign(
      new Readable({
        read() {
          this.destroy(new Error('reset'));
        },
      }),
      { headers: {} },
    ) as unknown as Request;
    expect(await readHikBody(failing, 100, 1000)).toEqual({
      ended: false,
      overflow: false,
      event: null,
      problem: null,
    });
  });
});
