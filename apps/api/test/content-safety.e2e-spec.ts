import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { Response } from 'supertest';
import { bearer, createHarness, http, type Harness } from './support/harness.js';
import { examsSchool, type ExamsSchool } from './support/exams.js';

// Plan C, threat 6 (docs/plans/plan-c-same-origin.md → Security): the API now answers on the web
// app's own origin (`/api`), so no answer may be something a browser renders as a page of the app.
// Every answer carries nosniff (helmet), files are downloads (attachment), and images are served
// only with a token. src/common/file-answers.spec.ts scans the code for every file route; this
// file checks the answers themselves.

const png = () =>
  sharp({
    create: { width: 24, height: 24, channels: 4, background: { r: 20, g: 90, b: 60, alpha: 1 } },
  })
    .png()
    .toBuffer();

/** Reads any body as bytes (supertest would try to parse CSV, XLSX and multipart answers). */
const raw = <T extends { buffer: (b: boolean) => T; parse: (fn: never) => T }>(req: T): T =>
  req.buffer(true).parse(((
    r: NodeJS.ReadableStream,
    done: (err: Error | null, body: Buffer) => void,
  ) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(c));
    r.on('end', () => done(null, Buffer.concat(chunks)));
  }) as never);

describe('answers on the app origin: nosniff, attachments, images with a token (plan C)', () => {
  let h: Harness;
  let s: ExamsSchool;

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
    await http(h)
      .put('/institute/profile/logo')
      .set(bearer(s.tokens.admin))
      .attach('file', await png(), { filename: 'logo.png', contentType: 'image/png' })
      .expect(200);
  });
  afterAll(() => h.close());

  it('sends nosniff on every kind of answer', async () => {
    const admin = bearer(s.tokens.admin);
    const answers: [string, Response][] = [
      ['JSON', await http(h).get('/health').expect(200)],
      ['an unknown route', await http(h).get('/no-such-route').expect(404)],
      ['no token', await http(h).get('/institute/profile').expect(401)],
      [
        "another site's request",
        await http(h).post('/auth/refresh').set('Sec-Fetch-Site', 'cross-site').expect(403),
      ],
      ['an unknown document code', await http(h).get('/public/verify/AAAA-BBBB-CCCC')],
      [
        "the gateway's plain text",
        await http(h)
          .post(`/public/payments/sslcommerz/no-such-school/ipn`)
          .type('form')
          .send({ tran_id: 'x' }),
      ],
      [
        'a CSV',
        await raw(http(h).get('/student-imports/template.csv').set(admin)).expect(200),
      ],
      [
        'an XLSX',
        await raw(http(h).get('/student-imports/template.xlsx').set(admin)).expect(200),
      ],
      ['an image', await raw(http(h).get('/institute/profile/logo').set(admin)).expect(200)],
      [
        'the photo batch',
        await raw(
          http(h).post('/documents/photos').set(admin).send({ studentIds: [randomUUID()] }),
        ).expect(200),
      ],
    ];
    for (const [what, res] of answers) {
      expect(res.headers['x-content-type-options'], what).toBe('nosniff');
      // Never a page: no answer is HTML.
      expect(String(res.headers['content-type'] ?? ''), what).not.toMatch(/html/i);
    }
  });

  it('sends files as downloads', async () => {
    const admin = bearer(s.tokens.admin);
    for (const path of ['/student-imports/template.csv', '/student-imports/template.xlsx']) {
      const res = await raw(http(h).get(path).set(admin)).expect(200);
      expect(res.headers['content-disposition'], path).toMatch(/^attachment; filename="/);
    }
  });

  it('serves images inline only with a token, and only as images', async () => {
    await http(h).get('/institute/profile/logo').expect(401);
    const res = await raw(http(h).get('/institute/profile/logo').set(bearer(s.tokens.admin))).expect(
      200,
    );
    expect(res.headers['content-type']).toMatch(/^image\/(jpeg|png|webp)$/);
    expect(res.headers['cache-control']).toBe('private, no-cache');
  });
});
