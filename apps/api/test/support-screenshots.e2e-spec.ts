import { randomBytes } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { withTenant } from '@jantrik/db';
import {
  PLATFORM_CLIENT,
  todayIn,
  type PlatformInstituteDetail,
  type PlatformSupportTicketDetail,
  type SupportTicketDetail,
  type SupportTicketList,
} from '@jantrik/shared';
import sharp from 'sharp';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import {
  TEST_PLATFORM_HOST,
  TEST_PLATFORM_ORIGIN,
  ownerClient,
  platform,
  platformAdminCookie,
} from './support/platform.js';
import { ImageService, processImage } from '../src/files/image.service.js';
import { UploadLimits } from '../src/files/upload-limits.js';

// Support screenshots (phase 2 item 7b; the owner's decision of 20 Dec 2026: up to 3 a ticket,
// images only, 5 MB each, private storage; Tier C). The institute's OWNER and ADMIN attach PNG,
// JPEG or WebP images (by their bytes, never the name or the browser's type) when opening a ticket
// or replying; at most 3 a ticket in all, checked under the ticket's row lock (a race); each at
// most 5 MB; stored re-encoded as SUPPORT_SCREENSHOT files on the institute's storage total and
// served only through the ticket's own route. Jantrik reads one only through its platform
// function, each view in the platform's audit log, and attaches none.

interface Upload {
  bytes: Buffer;
  name: string;
  type: string;
}

const MB5 = 5 * 1024 * 1024;

describe('support screenshots', () => {
  let h: Harness;
  let cookie: string;
  const owner = ownerClient();

  const p = () => platform(h, cookie);
  const institute = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[] = ['OWNER']) => {
    const tenant = await createTenant(h);
    const tokens: Record<string, string> = {};
    for (const role of roles) {
      const member = await addMember(h, tenant.id, { roles: [role], name: `The ${role}` });
      tokens[role] = (await otpLogin(h, member.phone)).accessToken;
    }
    return { tenantId: tenant.id, slug: tenant.slug, tokens };
  };
  const image = (format: 'png' | 'jpeg' | 'webp', background = '#3366cc', w = 640, hgt = 400) =>
    sharp({ create: { width: w, height: hgt, channels: 3, background } })
      [format]()
      .toBuffer();
  const as = async (format: 'png' | 'jpeg' | 'webp', background?: string): Promise<Upload> => ({
    bytes: await image(format, background),
    name: `screen.${format === 'jpeg' ? 'jpg' : format}`,
    type: `image/${format}`,
  });
  const openWith = (token: string, files: Upload[], subject = 'The marks page shows an error') => {
    let r = http(h)
      .post('/support/tickets')
      .set(bearer(token))
      .field('subject', subject)
      .field('category', 'PROBLEM')
      .field('body', 'See the screenshots.');
    for (const f of files) {
      r = r.attach('screenshots', f.bytes, { filename: f.name, contentType: f.type });
    }
    return r;
  };
  const replyWith = (token: string, id: string, files: Upload[], body = 'One more.') => {
    let r = http(h).post(`/support/tickets/${id}/messages`).set(bearer(token)).field('body', body);
    for (const f of files) {
      r = r.attach('screenshots', f.bytes, { filename: f.name, contentType: f.type });
    }
    return r;
  };
  const openPlain = (token: string) =>
    http(h)
      .post('/support/tickets')
      .set(bearer(token))
      .send({ subject: 'A question', category: 'QUESTION', body: 'Where is the report?' });
  const get = async (token: string, id: string) =>
    (await http(h).get(`/support/tickets/${id}`).set(bearer(token)).expect(200))
      .body as SupportTicketDetail;
  const shot = (token: string, ticketId: string, fileId: string) =>
    http(h)
      .get(`/support/tickets/${ticketId}/screenshots/${fileId}`)
      .set(bearer(token))
      .buffer(true);
  const usage = (tenantId: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.storedFileUsage.findFirst({ select: { bytesUsed: true, fileCount: true } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
  });

  afterAll(async () => {
    await owner.$disconnect();
    await h.close();
  });

  it('opens a ticket with a PNG, a JPEG and a WebP; private, served as stored to OWNER and ADMIN only', async () => {
    const a = await institute(['OWNER', 'ADMIN', 'TEACHER']);
    const b = await institute();
    const t = a.tokens['OWNER']!;
    const files = [await as('png'), await as('jpeg', '#cc3366'), await as('webp', '#33cc66')];
    const ticket = (await openWith(t, files).expect(201)).body as SupportTicketDetail;
    expect(ticket.screenshotCount).toBe(3);
    expect(ticket.messages).toHaveLength(1);
    const shots = ticket.messages[0]!.screenshots;
    expect(shots).toHaveLength(3);
    // No address to share: ids only, read through the ticket's route with a token.
    expect(JSON.stringify(ticket)).not.toMatch(/https?:|\/screenshots\//);

    let total = 0;
    for (const s of shots) {
      expect(s).toMatchObject({ width: 640, height: 400 });
      expect(['image/png', 'image/jpeg']).toContain(s.mime);
      expect(s.sizeBytes).toBeLessThanOrEqual(1024 * 1024);
      total += s.sizeBytes;
      for (const token of [t, a.tokens['ADMIN']!]) {
        const got = await shot(token, ticket.id, s.id).expect(200);
        expect(got.headers['content-type']).toBe(s.mime);
        expect(got.headers['x-content-type-options']).toBe('nosniff');
        expect(got.headers['cache-control']).toBe('private, no-cache');
        expect(got.headers['content-disposition']).toBeUndefined();
        const meta = await sharp(got.body as Buffer).metadata();
        expect([`image/${meta.format}`, meta.width, meta.height]).toEqual([s.mime, 640, 400]);
      }
      await shot(a.tokens['TEACHER']!, ticket.id, s.id).expect(403);
      await shot(b.tokens['OWNER']!, ticket.id, s.id).expect(404);
    }
    // Counted against the institute's storage, like every stored image.
    const used = await usage(a.tenantId);
    expect([Number(used!.bytesUsed), used!.fileCount]).toEqual([total, 3]);

    // The ticket's own audit entry names them.
    const logs = await withTenant(h.prisma, a.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'support_ticket', entityId: ticket.id } }),
    );
    expect(logs.map((l) => l.newValues)).toEqual([
      expect.objectContaining({ screenshots: shots.map((s) => s.id) }),
    ]);

    // A fourth on a reply: 422, nothing written; a reply without one still goes.
    const fourth = await replyWith(t, ticket.id, [await as('png', '#999999')]).expect(422);
    expect(fourth.body).toMatchObject({ code: 'SCREENSHOT_LIMIT', limit: 3, attached: 3 });
    expect((await get(t, ticket.id)).messageCount).toBe(1);
    await http(h)
      .post(`/support/tickets/${ticket.id}/messages`)
      .set(bearer(t))
      .send({ body: 'Thanks.' })
      .expect(201);
    const after = await get(t, ticket.id);
    expect([after.messageCount, after.screenshotCount]).toEqual([2, 3]);
    expect(after.messages[1]!.screenshots).toEqual([]);
  });

  it('images only, decided by their bytes; 5 MB each at most; 3 a ticket (422, nothing stored)', async () => {
    const a = await institute(['OWNER', 'TEACHER']);
    const t = a.tokens['OWNER']!;
    const ticket = (await openPlain(t).expect(201)).body as SupportTicketDetail;
    const png = await image('png');
    const refused: [Upload[], string, Record<string, unknown>?][] = [
      [
        [
          {
            bytes: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
            ),
            name: 'screen.svg',
            type: 'image/svg+xml',
          },
        ],
        'IMAGE_INVALID',
      ],
      // HTML sent as a PNG (its name and type say PNG; its bytes do not).
      [
        [
          {
            bytes: Buffer.from('<!doctype html><html><script>alert(1)</script></html>'),
            name: 'screen.png.txt',
            type: 'image/png',
          },
        ],
        'IMAGE_INVALID',
      ],
      [
        [{ bytes: Buffer.from('GIF89a\x01\x00\x01\x00'), name: 'a.gif', type: 'image/gif' }],
        'IMAGE_INVALID',
      ],
      // One byte over 5 MB: refused as it arrives, before it is decoded.
      [
        [
          {
            bytes: Buffer.concat([png, Buffer.alloc(MB5 + 1 - png.length)]),
            name: 'big.png',
            type: 'image/png',
          },
        ],
        'SCREENSHOT_TOO_LARGE',
        { maxBytes: MB5 },
      ],
      [
        await Promise.all(['#111111', '#222222', '#333333', '#444444'].map((c) => as('png', c))),
        'SCREENSHOT_LIMIT',
        { limit: 3 },
      ],
    ];
    for (const [files, code, extra] of refused) {
      const reply = await replyWith(t, ticket.id, files).expect(422);
      expect(reply.body).toMatchObject({ code, ...extra });
      const open = await openWith(t, files).expect(422);
      expect(open.body).toMatchObject({ code });
    }
    // Nothing was written: no message, no ticket, no file.
    const now = await get(t, ticket.id);
    expect([now.messageCount, now.screenshotCount]).toEqual([1, 0]);
    expect(
      ((await http(h).get('/support/tickets').set(bearer(t)).expect(200)).body as SupportTicketList)
        .items,
    ).toHaveLength(1);
    expect(await usage(a.tenantId)).toBeNull();

    // A real PNG goes whatever it is called or typed as.
    const named = await replyWith(t, ticket.id, [
      { bytes: png, name: 'notes.txt', type: 'text/plain' },
    ]).expect(201);
    expect((named.body as SupportTicketDetail).screenshotCount).toBe(1);

    // Other roles never get as far as the bytes.
    await replyWith(a.tokens['TEACHER']!, ticket.id, [await as('png')]).expect(403);
    await openWith(a.tokens['TEACHER']!, [await as('png')]).expect(403);
  });

  it('two replies at once with 2 screenshots each on a ticket with none: both pass the first count, the count under the row lock refuses one (422)', async () => {
    const a = await institute(['OWNER', 'ADMIN']);
    const ticket = (await openPlain(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
    const pair = async (c1: string, c2: string) => [await as('png', c1), await as('jpeg', c2)];
    const owners = await pair('#101010', '#202020');
    const admins = await pair('#303030', '#404040');

    // Deterministic (review round 3): a side transaction holds the ticket's row, so both replies
    // pass the first count (0 + 2 <= 3), have their images re-encoded, and then wait on that lock;
    // once both wait it is let go, and the count under the lock is what refuses the second.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let holding!: (pid: number) => void;
    const held = new Promise<number>((resolve) => (holding = resolve));
    const side = withTenant(
      h.prisma,
      a.tenantId,
      async (tx) => {
        const [row] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid FROM public.support_tickets
          WHERE id = ${ticket.id}::uuid FOR UPDATE`;
        holding(row!.pid);
        await gate;
      },
      { timeout: 60_000 },
    );
    const pid = await held;
    const racing = Promise.all([
      replyWith(a.tokens['OWNER']!, ticket.id, owners, 'From the owner'),
      replyWith(a.tokens['ADMIN']!, ticket.id, admins, 'From the admin'),
    ]);
    try {
      await vi.waitFor(
        async () => {
          // Waiting on the holder, or behind a reply that waits on it (the row lock's queue).
          const [w] = await h.prisma.$queryRaw<{ n: number }[]>`
            WITH RECURSIVE waiting(pid) AS (
              SELECT a.pid FROM pg_stat_activity a
              WHERE ${pid}::int = ANY(pg_blocking_pids(a.pid))
              UNION
              SELECT a.pid FROM pg_stat_activity a
              JOIN waiting w ON w.pid = ANY(pg_blocking_pids(a.pid))
            )
            SELECT count(*)::int AS n FROM waiting`;
          if (w!.n !== 2) throw new Error(`${w!.n} of the 2 replies wait on the row lock`);
        },
        { timeout: 20_000, interval: 50 },
      );
    } finally {
      release();
      await side;
    }
    const raced = await racing;
    expect(raced.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(raced.find((r) => r.status === 422)!.body).toMatchObject({
      code: 'SCREENSHOT_LIMIT',
      limit: 3,
      attached: 2,
    });
    const now = await get(a.tokens['OWNER']!, ticket.id);
    expect([now.messageCount, now.screenshotCount]).toEqual([2, 2]);
    // One more fits; then the ticket is full.
    await replyWith(a.tokens['ADMIN']!, ticket.id, [await as('webp')]).expect(201);
    const full = await replyWith(a.tokens['OWNER']!, ticket.id, [await as('png')]).expect(422);
    expect(full.body).toMatchObject({ code: 'SCREENSHOT_LIMIT', attached: 3 });
    expect((await get(a.tokens['OWNER']!, ticket.id)).screenshotCount).toBe(3);
  });

  it('a screenshot past its deadline: 422 IMAGE_TIMEOUT in words, nothing stored (review round 3)', async () => {
    const a = await institute();
    const t = a.tokens['OWNER']!;
    const ticket = (await openPlain(t).expect(201)).body as SupportTicketDetail;
    // A deadline already spent: the decode only, then the deadline's answer.
    const spy = vi
      .spyOn(h.app.get(ImageService), 'process')
      .mockImplementation((kind, input) => processImage(kind, input, { deadlineMs: 0 }));
    try {
      const reply = await replyWith(t, ticket.id, [await as('png')]).expect(422);
      const open = await openWith(t, [await as('jpeg')]).expect(422);
      for (const res of [reply, open]) {
        expect(res.body).toMatchObject({
          code: 'IMAGE_TIMEOUT',
          message: 'The image took too long to process; try a simpler one',
        });
      }
    } finally {
      spy.mockRestore();
    }
    const now = await get(t, ticket.id);
    expect([now.messageCount, now.screenshotCount]).toEqual([1, 0]);
    expect(
      ((await http(h).get('/support/tickets').set(bearer(t)).expect(200)).body as SupportTicketList)
        .items,
    ).toHaveLength(1);
    expect(await usage(a.tenantId)).toBeNull();
  });

  it('the worst screenshot (2400 × 2400 of noise, under 5 MB) is answered within the budget: stored, or 422 IMAGE_TIMEOUT with nothing stored', async () => {
    const a = await institute();
    const t = a.tokens['OWNER']!;
    const ticket = (await openPlain(t).expect(201)).body as SupportTicketDetail;
    const bytes = await sharp(randomBytes(2400 * 2400 * 3), {
      raw: { width: 2400, height: 2400, channels: 3 },
    })
      .jpeg({ quality: 70 })
      .toBuffer();
    expect(bytes.length).toBeLessThan(MB5);
    const started = Date.now();
    const res = await replyWith(t, ticket.id, [{ bytes, name: 'noise.jpg', type: 'image/jpeg' }]);
    // 15–18 s before review round 3; now the 8 s deadline and at most one encode begun before it.
    expect(Date.now() - started).toBeLessThan(13_000);
    if (res.status === 422) {
      expect(res.body).toMatchObject({ code: 'IMAGE_TIMEOUT' });
      expect(await usage(a.tenantId)).toBeNull();
      expect((await get(t, ticket.id)).messageCount).toBe(1);
    } else {
      expect([res.status, (res.body as SupportTicketDetail).screenshotCount]).toEqual([201, 1]);
    }
  }, 40_000);

  describe('a body that arrives slowly (review round 3)', () => {
    let port: number;

    beforeAll(async () => {
      const server = h.app.getHttpServer() as Server;
      if (!server.listening) await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      port = (server.address() as AddressInfo).port;
    });

    /** A multipart request of text fields only, its body stalled after 40 bytes for `stallMs`. */
    const slowFields = (path: string, token: string, fields: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        const boundary = 'jantrik-slow-fields';
        const body = Buffer.from(
          Object.entries(fields)
            .map(
              ([name, value]) =>
                `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
            )
            .join('') + `--${boundary}--\r\n`,
        );
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path,
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': `multipart/form-data; boundary=${boundary}`,
              'Content-Length': body.length,
            },
          },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode!));
          },
        );
        req.on('error', reject);
        req.write(body.subarray(0, 40));
        setTimeout(() => req.end(body.subarray(40)), 1_500);
      });

    it.each(['open', 'reply'] as const)(
      'no screenshots (%s): an admin downgraded while the body arrives gets 403, nothing written',
      async (which) => {
        const a = await institute();
        const m = await addMember(h, a.tenantId, { roles: ['ADMIN'], name: 'The admin' });
        const token = (await otpLogin(h, m.phone)).accessToken;
        const ticket = (await openPlain(a.tokens['OWNER']!).expect(201))
          .body as SupportTicketDetail;
        const status =
          which === 'open'
            ? slowFields('/support/tickets', token, {
                subject: 'Arrives slowly',
                category: 'PROBLEM',
                body: 'The page is slow.',
              })
            : slowFields(`/support/tickets/${ticket.id}/messages`, token, {
                body: 'The page is slow.',
              });
        await vi.waitFor(() => expect(h.app.get(UploadLimits).inFlight).toBeGreaterThan(0));
        await h.access.setMemberRoles(a.tenantId, m.userId, ['TEACHER']);
        expect(await status).toBe(403);
        const list = (
          await http(h).get('/support/tickets').set(bearer(a.tokens['OWNER']!)).expect(200)
        ).body as SupportTicketList;
        expect(list.items).toHaveLength(1);
        expect((await get(a.tokens['OWNER']!, ticket.id)).messageCount).toBe(1);
      },
    );
  });

  it("another institute's ticket: 404 for a reply with screenshots and for its files", async () => {
    const a = await institute();
    const b = await institute();
    const ticket = (await openWith(a.tokens['OWNER']!, [await as('png')]).expect(201))
      .body as SupportTicketDetail;
    await replyWith(b.tokens['OWNER']!, ticket.id, [await as('png')]).expect(404);
    const fileId = ticket.messages[0]!.screenshots[0]!.id;
    // Its own ticket with another's file id: not found either.
    const own = (await openPlain(b.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
    await shot(b.tokens['OWNER']!, own.id, fileId).expect(404);
    await shot(a.tokens['OWNER']!, own.id, fileId).expect(404);
    await shot(a.tokens['OWNER']!, ticket.id, 'not-a-uuid').expect(400);
  });

  it('a read-only institute (leaving): its owners still open and reply with screenshots, and read them', async () => {
    const a = await institute();
    const t = a.tokens['OWNER']!;
    const detail = (await p().get(`/platform/institutes/${a.tenantId}`).expect(200))
      .body as PlatformInstituteDetail;
    await p()
      .post(`/platform/institutes/${a.tenantId}/exits`)
      .send({
        confirmSlug: a.slug,
        reason: 'The contract ended',
        accessEndsOn: todayIn(detail.timezone),
      })
      .expect(201);
    const ticket = (await openWith(t, [await as('png')]).expect(201)).body as SupportTicketDetail;
    const replied = (await replyWith(t, ticket.id, [await as('jpeg')]).expect(201))
      .body as SupportTicketDetail;
    expect(replied.screenshotCount).toBe(2);
    for (const m of replied.messages) {
      for (const s of m.screenshots) await shot(t, ticket.id, s.id).expect(200);
    }
  });

  describe('Jantrik', () => {
    it('sees which screenshots a message has; reads one only through its function, each view audited', async () => {
      const a = await institute();
      const ticket = (
        await openWith(a.tokens['OWNER']!, [await as('png'), await as('webp')]).expect(201)
      ).body as SupportTicketDetail;
      const ids = ticket.messages[0]!.screenshots.map((s) => s.id);
      const seen = (await p().get(`/platform/support/tickets/${ticket.id}`).expect(200))
        .body as PlatformSupportTicketDetail;
      expect(seen.messages[0]!.screenshots).toEqual(ids.map((id) => ({ id })));

      const mine = await shot(a.tokens['OWNER']!, ticket.id, ids[0]!).expect(200);
      const got = await p()
        .get(`/platform/support/tickets/${ticket.id}/screenshots/${ids[0]}`)
        .buffer(true)
        .expect(200);
      expect(got.headers['content-type']).toBe(ticket.messages[0]!.screenshots[0]!.mime);
      expect(got.headers['x-content-type-options']).toBe('nosniff');
      expect(got.headers['cache-control']).toBe('private, no-store');
      expect(Buffer.compare(got.body as Buffer, mine.body as Buffer)).toBe(0);
      await p().get(`/platform/support/tickets/${ticket.id}/screenshots/${ids[0]}`).expect(200);

      const views = await owner.platformAuditLog.findMany({
        where: { targetTenantId: a.tenantId, action: 'SUPPORT_SCREENSHOT_VIEW' },
        orderBy: { createdAt: 'asc' },
      });
      expect(views).toHaveLength(2);
      expect(views[0]).toMatchObject({
        actor: 'ADMIN',
        adminId: expect.any(String),
        entity: 'support_screenshot',
        entityId: ids[0],
        details: expect.objectContaining({ ticketId: ticket.id, number: ticket.number }),
      });

      // Only a file attached to that ticket.
      const other = (await openWith(a.tokens['OWNER']!, [await as('png', '#ff0000')]).expect(201))
        .body as SupportTicketDetail;
      const otherFile = other.messages[0]!.screenshots[0]!.id;
      await p().get(`/platform/support/tickets/${ticket.id}/screenshots/${otherFile}`).expect(404);
      await p()
        .get(
          `/platform/support/tickets/${ticket.id}/screenshots/00000000-0000-4000-8000-000000000000`,
        )
        .expect(404);
      await p().get(`/platform/support/tickets/${ticket.id}/screenshots/nope`).expect(400);
      expect(
        await owner.platformAuditLog.count({
          where: { targetTenantId: a.tenantId, action: 'SUPPORT_SCREENSHOT_VIEW' },
        }),
      ).toBe(2);
    });

    it('cannot attach: its replies are JSON only (415), and stay text', async () => {
      const a = await institute();
      const ticket = (await openPlain(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      const res = await http(h)
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .set('Origin', TEST_PLATFORM_ORIGIN)
        .set('X-Forwarded-Host', TEST_PLATFORM_HOST)
        .set('X-Jantrik-Client', PLATFORM_CLIENT)
        .set('Cookie', cookie)
        .field('body', 'Here is a picture')
        .attach('screenshots', await image('png'), { filename: 'a.png', contentType: 'image/png' })
        .expect(415);
      expect(res.body).toMatchObject({ code: 'JSON_REQUIRED' });
      expect((await get(a.tokens['OWNER']!, ticket.id)).messageCount).toBe(1);
    });
  });
});
