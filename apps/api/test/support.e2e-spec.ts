import { withTenant } from '@jantrik/db';
import {
  todayIn,
  type ModuleTrialRequestView,
  type PlatformInstituteDetail,
  type PlatformSupportCount,
  type PlatformSupportTicketDetail,
  type PlatformSupportTicketItem,
  type PlatformTrialRequest,
  type SupportTicketDetail,
  type SupportTicketList,
  type SupportUnread,
} from '@jantrik/shared';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { ownerClient, platform, platformAdminCookie } from './support/platform.js';

// Phase 2 item 7b, support tickets (docs/plans/phase2.md → P2-7b; Tier C): the institute's OWNER
// and ADMIN open, read, reply to and close tickets; ticket numbers and the 10-a-day limit under
// the institute's lock (races); Jantrik answers through the platform routes ("Jantrik support" to
// the institute, never an admin); the status rules; both audit logs; a read-only institute's
// owners may still open and reply; the trial-request inbox.

describe('support tickets', () => {
  let h: Harness;
  let cookie: string;
  const owner = ownerClient();

  const p = () => platform(h, cookie);
  /** A new institute and a signed-in member per role asked for. */
  const institute = async (roles: ('OWNER' | 'ADMIN' | 'TEACHER')[] = ['OWNER']) => {
    const tenant = await createTenant(h);
    const tokens: Record<string, string> = {};
    const users: Record<string, string> = {};
    for (const role of roles) {
      const member = await addMember(h, tenant.id, { roles: [role], name: `The ${role}` });
      tokens[role] = (await otpLogin(h, member.phone)).accessToken;
      users[role] = member.userId;
    }
    return { tenantId: tenant.id, slug: tenant.slug, tokens, users };
  };
  const openTicket = (token: string, subject = 'The fees report is blank') =>
    http(h)
      .post('/support/tickets')
      .set(bearer(token))
      .send({ subject, category: 'PROBLEM', body: 'It shows nothing since this morning.' });
  const get = async (token: string, id: string) =>
    (await http(h).get(`/support/tickets/${id}`).set(bearer(token)).expect(200))
      .body as SupportTicketDetail;
  const list = async (token: string) =>
    (await http(h).get('/support/tickets').set(bearer(token)).expect(200))
      .body as SupportTicketList;
  const unread = async (token: string) =>
    ((await http(h).get('/support/unread').set(bearer(token)).expect(200)).body as SupportUnread)
      .tickets;
  const close = (token: string, ticket: { id: string; updatedAt: string }) =>
    http(h)
      .post(`/support/tickets/${ticket.id}/close`)
      .set(bearer(token))
      .send({ updatedAt: ticket.updatedAt });
  /** The platform's view of a ticket (its updatedAt is what a staleness check compares). */
  const seenByPlatform = async (id: string) =>
    (await p().get(`/platform/support/tickets/${id}`).expect(200))
      .body as PlatformSupportTicketDetail;
  /** Jantrik's reply from a page that shows the ticket as it is now (its updatedAt). */
  const answer = async (id: string, send: { body: string; status?: string }, expected = 201) => {
    const shown = (await seenByPlatform(id)).updatedAt;
    return p()
      .post(`/platform/support/tickets/${id}/messages`)
      .send({ ...send, updatedAt: shown })
      .expect(expected);
  };
  const audits = (tenantId: string, entity: string) =>
    withTenant(h.prisma, tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity }, orderBy: { createdAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await createHarness();
    cookie = await platformAdminCookie(h);
  });

  afterAll(async () => {
    await owner.$disconnect();
    await h.close();
  });

  describe('the institute', () => {
    it('OWNER and ADMIN open, list and read tickets; other roles get nothing', async () => {
      const a = await institute(['OWNER', 'ADMIN', 'TEACHER']);
      const first = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      expect(first).toMatchObject({
        number: 1,
        subject: 'The fees report is blank',
        category: 'PROBLEM',
        status: 'OPEN',
        closedAt: null,
        openedBy: { name: 'The OWNER' },
        messageCount: 1,
        messages: [
          {
            author: 'INSTITUTE',
            authorName: 'The OWNER',
            body: 'It shows nothing since this morning.',
          },
        ],
      });
      const second = (await openTicket(a.tokens['ADMIN']!, 'Add a new class').expect(201))
        .body as SupportTicketDetail;
      expect(second.number).toBe(2);
      // One shared thread: the owner reads the admin's ticket.
      expect((await get(a.tokens['OWNER']!, second.id)).openedBy.name).toBe('The ADMIN');
      const all = await list(a.tokens['ADMIN']!);
      expect(all.cut).toBe(false);
      expect(all.items.map((t) => t.number)).toEqual([2, 1]);
      expect(all.items[0]).toMatchObject({ status: 'OPEN', newReply: false });

      for (const path of ['/support/tickets', '/support/unread', `/support/tickets/${first.id}`]) {
        await http(h).get(path).set(bearer(a.tokens['TEACHER']!)).expect(403);
      }
      await openTicket(a.tokens['TEACHER']!).expect(403);

      const created = await audits(a.tenantId, 'support_ticket');
      expect(created.map((l) => [l.action, l.actorUserId, l.newValues])).toEqual([
        [
          'CREATE',
          a.users['OWNER'],
          expect.objectContaining({ number: 1, category: 'PROBLEM', status: 'OPEN' }),
        ],
        ['CREATE', a.users['ADMIN'], expect.objectContaining({ number: 2 })],
      ]);
    });

    it('checks what it is given: bounds as the CHECKs, a malformed or unknown id', async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const send = (body: Record<string, unknown>) =>
        http(h).post('/support/tickets').set(bearer(t)).send(body);
      await send({ subject: 'ab', category: 'QUESTION', body: 'x' }).expect(400);
      await send({ subject: 'x'.repeat(151), category: 'QUESTION', body: 'x' }).expect(400);
      await send({ subject: 'Fine', category: 'NOPE', body: 'x' }).expect(400);
      await send({ subject: 'Fine', category: 'QUESTION', body: '   ' }).expect(400);
      await send({ subject: 'Fine', category: 'QUESTION', body: 'x'.repeat(5001) }).expect(400);
      await http(h).get('/support/tickets/not-a-uuid').set(bearer(t)).expect(400);
      await http(h)
        .get('/support/tickets/00000000-0000-4000-8000-000000000000')
        .set(bearer(t))
        .expect(404);
    });

    it("never reads or writes another institute's ticket", async () => {
      const a = await institute();
      const b = await institute();
      const ticket = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      const other = b.tokens['OWNER']!;
      await http(h).get(`/support/tickets/${ticket.id}`).set(bearer(other)).expect(404);
      await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(other))
        .send({ body: 'Hello' })
        .expect(404);
      await close(other, ticket).expect(404);
      expect((await list(other)).items).toEqual([]);
    });

    it('numbers stay one per ticket when tickets are opened at once (the lock)', async () => {
      const a = await institute();
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => openTicket(a.tokens['OWNER']!, `Question ${i + 1}`)),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      expect(results.map((r) => (r.body as SupportTicketDetail).number).sort()).toEqual([
        1, 2, 3, 4, 5,
      ]);
    });

    it('at most 10 new tickets a day, counted in the database, also when they race (429 TICKET_LIMIT)', async () => {
      const a = await institute();
      for (let i = 1; i <= 8; i++) await openTicket(a.tokens['OWNER']!, `Ticket ${i}`).expect(201);
      const raced = await Promise.all(
        Array.from({ length: 4 }, (_, i) => openTicket(a.tokens['OWNER']!, `Raced ${i + 1}`)),
      );
      expect(raced.map((r) => r.status).sort()).toEqual([201, 201, 429, 429]);
      expect(raced.find((r) => r.status === 429)!.body).toMatchObject({
        code: 'TICKET_LIMIT',
        limit: 10,
      });
      const res = await openTicket(a.tokens['OWNER']!, 'One more').expect(429);
      expect(res.body).toMatchObject({ code: 'TICKET_LIMIT' });
      expect((await list(a.tokens['OWNER']!)).items).toHaveLength(10);
      // Another institute has its own ten.
      const b = await institute();
      await openTicket(b.tokens['OWNER']!).expect(201);
    });

    it('the institute closes a ticket: final for a reply and a second close', async () => {
      const a = await institute(['OWNER', 'ADMIN']);
      const ticket = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      expect(ticket.updatedAt).toEqual(expect.any(String));
      // The close names the ticket as the page showed it.
      await http(h)
        .post(`/support/tickets/${ticket.id}/close`)
        .set(bearer(a.tokens['ADMIN']!))
        .expect(400);
      const closed = (await close(a.tokens['ADMIN']!, ticket).expect(200))
        .body as SupportTicketDetail;
      expect(closed).toMatchObject({ status: 'CLOSED', closedAt: expect.any(String) });
      const reply = await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(a.tokens['OWNER']!))
        .send({ body: 'One more thing' })
        .expect(409);
      expect(reply.body).toMatchObject({ code: 'TICKET_CLOSED' });
      const again = await close(a.tokens['OWNER']!, closed).expect(409);
      expect(again.body).toMatchObject({ code: 'TICKET_CLOSED' });
      const log = await audits(a.tenantId, 'support_ticket');
      expect(log.at(-1)).toMatchObject({
        action: 'UPDATE',
        actorUserId: a.users['ADMIN'],
        oldValues: { status: 'OPEN' },
        newValues: { number: 1, status: 'CLOSED' },
      });
    });

    it('a close on a page older than the ticket changes nothing (409 STALE)', async () => {
      const a = await institute(['OWNER', 'ADMIN']);
      const ticket = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      // Jantrik answers after the owner's page loaded: the owner has not read it yet.
      await answer(ticket.id, { body: 'Could you send a photo of the page?' });
      const stale = await close(a.tokens['OWNER']!, ticket).expect(409);
      expect(stale.body).toMatchObject({ code: 'STALE' });
      await close(a.tokens['OWNER']!, { id: ticket.id, updatedAt: 'yesterday' }).expect(400);
      const fresh = await get(a.tokens['OWNER']!, ticket.id);
      expect(fresh).toMatchObject({ status: 'WAITING', messageCount: 2 });
      // Reading it marks the reply seen without making the page stale.
      await close(a.tokens['OWNER']!, fresh).expect(200);
    });

    it('a suspended institute is refused (403)', async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const ticket = (await openTicket(t).expect(201)).body as SupportTicketDetail;
      await p()
        .post(`/platform/institutes/${a.tenantId}/suspend`)
        .send({ reason: 'invoice unpaid' })
        .expect(200);
      for (const path of ['/support/tickets', '/support/unread', `/support/tickets/${ticket.id}`]) {
        await http(h).get(path).set(bearer(t)).expect(403);
      }
      await openTicket(t, 'While suspended').expect(403);
      await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(t))
        .send({ body: 'Hello?' })
        .expect(403);
      await close(t, ticket).expect(403);
    });
  });

  describe('Jantrik answers', () => {
    it('the platform reads, replies and sets the status; the institute sees "Jantrik support"', async () => {
      const a = await institute(['OWNER', 'ADMIN']);
      const ticket = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;

      // The inbox: OPEN, this institute's, with the institute's name.
      const inbox = (
        await p().get(`/platform/support/tickets?status=OPEN&institute=${a.tenantId}`).expect(200)
      ).body as PlatformSupportTicketItem[];
      expect(inbox).toEqual([
        expect.objectContaining({
          id: ticket.id,
          number: 1,
          status: 'OPEN',
          institute: { id: a.tenantId, name: 'Test Institute', slug: a.slug },
        }),
      ]);
      const count = (await p().get('/platform/support/count').expect(200))
        .body as PlatformSupportCount;
      expect(count.open).toBeGreaterThanOrEqual(1);
      const seen = (await p().get(`/platform/support/tickets/${ticket.id}`).expect(200))
        .body as PlatformSupportTicketDetail;
      expect(seen).toMatchObject({
        institute: { id: a.tenantId, status: 'ACTIVE' },
        openedBy: { name: 'The OWNER' },
        messages: [{ author: 'INSTITUTE', authorName: 'The OWNER' }],
      });

      // Jantrik replies: WAITING, a new reply for the institute.
      const replied = (await answer(ticket.id, { body: 'Thanks, we are looking at it.' }))
        .body as PlatformSupportTicketDetail;
      expect(replied.status).toBe('WAITING');
      expect(replied.messages.at(-1)).toMatchObject({
        author: 'PLATFORM',
        authorName: 'Test Platform Admin',
      });
      expect(await unread(a.tokens['ADMIN']!)).toBe(1);
      expect((await list(a.tokens['ADMIN']!)).items[0]).toMatchObject({
        status: 'WAITING',
        lastMessageBy: 'PLATFORM',
        newReply: true,
      });

      // The institute reads it: "Jantrik support", never the admin's name or id; then it is seen.
      const raw = await http(h)
        .get(`/support/tickets/${ticket.id}`)
        .set(bearer(a.tokens['OWNER']!))
        .expect(200);
      const thread = raw.body as SupportTicketDetail;
      expect(thread.messages.at(-1)).toEqual({
        id: expect.any(String),
        author: 'PLATFORM',
        authorName: null,
        authorNameBn: null,
        body: 'Thanks, we are looking at it.',
        createdAt: expect.any(String),
        // Jantrik attaches nothing (its replies are text: the owner's decision of 20 Dec 2026).
        screenshots: [],
      });
      expect(raw.text).not.toContain('Test Platform Admin');
      expect(raw.text).not.toMatch(/platformAdmin/i);
      expect(await unread(a.tokens['ADMIN']!)).toBe(0);
      expect((await list(a.tokens['ADMIN']!)).items[0]!.newReply).toBe(false);

      // The institute replies: Jantrik's turn again.
      const back = (
        await http(h)
          .post(`/support/tickets/${ticket.id}/messages`)
          .set(bearer(a.tokens['ADMIN']!))
          .send({ body: 'It is still blank.' })
          .expect(201)
      ).body as SupportTicketDetail;
      expect(back).toMatchObject({ status: 'OPEN', messageCount: 3 });
      expect(back.messages.at(-1)).toMatchObject({ authorName: 'The ADMIN' });

      // Jantrik resolves it in its reply (on the ticket as its page shows it); an institute reply
      // reopens it.
      await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Fixed now.', status: 'RESOLVED' })
        .expect(400);
      const shown = (await seenByPlatform(ticket.id)).updatedAt;
      await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Fixed now.', status: 'RESOLVED', updatedAt: shown })
        .expect(201);
      expect((await get(a.tokens['OWNER']!, ticket.id)).status).toBe('RESOLVED');
      await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(a.tokens['OWNER']!))
        .send({ body: 'Not for the second class.' })
        .expect(201);
      expect((await get(a.tokens['OWNER']!, ticket.id)).status).toBe('OPEN');

      // A status change; then CLOSED is final for everyone.
      await p()
        .post(`/platform/support/tickets/${ticket.id}/status`)
        .send({ status: 'CLOSED' })
        .expect(400);
      const before = (await seenByPlatform(ticket.id)).updatedAt;
      await p()
        .post(`/platform/support/tickets/${ticket.id}/status`)
        .send({ status: 'CLOSED', updatedAt: before })
        .expect(200);
      const closed = await seenByPlatform(ticket.id);
      expect(closed).toMatchObject({ status: 'CLOSED', closedAt: expect.any(String) });
      expect(closed.updatedAt).not.toBe(before);
      // CLOSED again is no quiet success.
      const twice = await p()
        .post(`/platform/support/tickets/${ticket.id}/status`)
        .send({ status: 'CLOSED', updatedAt: closed.updatedAt })
        .expect(409);
      expect(twice.body).toMatchObject({ code: 'TICKET_CLOSED' });
      const late = await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Late', updatedAt: closed.updatedAt })
        .expect(409);
      expect(late.body).toMatchObject({ code: 'TICKET_CLOSED' });
      await p()
        .post(`/platform/support/tickets/${ticket.id}/status`)
        .send({ status: 'OPEN', updatedAt: closed.updatedAt })
        .expect(409);
      await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(a.tokens['OWNER']!))
        .send({ body: 'Again' })
        .expect(409);
      await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'x', status: 'CLOSED' })
        .expect(400);

      // Both audit logs: the platform's names the admin, the institute's says "via platform".
      const platformLog = await owner.platformAuditLog.findMany({
        where: { targetTenantId: a.tenantId, action: { in: ['SUPPORT_REPLY', 'SUPPORT_STATUS'] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(platformLog.map((l) => [l.action, l.details])).toEqual([
        ['SUPPORT_REPLY', expect.objectContaining({ from: 'OPEN', to: 'WAITING' })],
        ['SUPPORT_REPLY', expect.objectContaining({ from: 'OPEN', to: 'RESOLVED' })],
        ['SUPPORT_STATUS', expect.objectContaining({ from: 'OPEN', to: 'CLOSED' })],
      ]);
      const messages = await audits(a.tenantId, 'support_message');
      expect(messages.map((l) => [l.actorUserId, l.newValues])).toEqual([
        [null, { ticketId: ticket.id, number: 1, status: 'WAITING', via: 'platform' }],
        [a.users['ADMIN'], { ticketId: ticket.id, number: 1, status: 'OPEN' }],
        [null, { ticketId: ticket.id, number: 1, status: 'RESOLVED', via: 'platform' }],
        [a.users['OWNER'], { ticketId: ticket.id, number: 1, status: 'OPEN' }],
      ]);
      const status = await audits(a.tenantId, 'support_ticket');
      expect(status.at(-1)).toMatchObject({
        actorUserId: null,
        newValues: { status: 'CLOSED', via: 'platform' },
      });
    });

    it('a page older than the ticket closes, resolves or answers nothing (409 STALE)', async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const ticket = (await openTicket(t).expect(201)).body as SupportTicketDetail;
      const page = await seenByPlatform(ticket.id);
      expect(page.updatedAt).toEqual(expect.any(String));
      // The institute writes more after the admin's page loaded.
      await http(h)
        .post(`/support/tickets/${ticket.id}/messages`)
        .set(bearer(t))
        .send({ body: 'Now the attendance report is blank too.' })
        .expect(201);
      for (const status of ['CLOSED', 'RESOLVED', 'WAITING']) {
        const res = await p()
          .post(`/platform/support/tickets/${ticket.id}/status`)
          .send({ status, updatedAt: page.updatedAt })
          .expect(409);
        expect(res.body).toMatchObject({ code: 'STALE' });
      }
      const resolved = await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Fixed now.', status: 'RESOLVED', updatedAt: page.updatedAt })
        .expect(409);
      expect(resolved.body).toMatchObject({ code: 'STALE' });
      // A WAITING reply would take the institute's new question off Jantrik's queue unseen.
      const waiting = await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Looking at it.', updatedAt: page.updatedAt })
        .expect(409);
      expect(waiting.body).toMatchObject({ code: 'STALE' });
      // Every reply names the page it was written on.
      await p()
        .post(`/platform/support/tickets/${ticket.id}/messages`)
        .send({ body: 'Looking at it.' })
        .expect(400);
      // Nothing changed: still OPEN (in the queue), two messages.
      expect(await seenByPlatform(ticket.id)).toMatchObject({ status: 'OPEN', messageCount: 2 });
      // From the page as it is now, it lands.
      await answer(ticket.id, { body: 'Looking at both.' });
      expect(await seenByPlatform(ticket.id)).toMatchObject({ status: 'WAITING', messageCount: 3 });
    });

    it('a malformed or out-of-range time is a 400, never a 500', async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const ticket = (await openTicket(t).expect(201)).body as SupportTicketDetail;
      for (const updatedAt of [
        '0000-01-01T00:00:00Z',
        '2026-12-20T10:00:00+23:59',
        '1800-01-01T00:00:00Z',
        '2026-12-20T10:00:00+06:00',
      ]) {
        const status = await p()
          .post(`/platform/support/tickets/${ticket.id}/status`)
          .send({ status: 'CLOSED', updatedAt });
        expect([status.status, updatedAt]).toEqual([400, updatedAt]);
        const reply = await p()
          .post(`/platform/support/tickets/${ticket.id}/messages`)
          .send({ body: 'Hello', updatedAt });
        expect([reply.status, updatedAt]).toEqual([400, updatedAt]);
        const closing = await close(t, { id: ticket.id, updatedAt });
        expect([closing.status, updatedAt]).toEqual([400, updatedAt]);
        const after = encodeURIComponent(updatedAt);
        const list = await p().get(`/platform/support/tickets?after=${after}`);
        expect([list.status, updatedAt]).toEqual([400, updatedAt]);
        const trials = await p().get(`/platform/trial-requests?after=${after}`);
        expect([trials.status, updatedAt]).toEqual([400, updatedAt]);
      }
      expect(await seenByPlatform(ticket.id)).toMatchObject({ status: 'OPEN', messageCount: 1 });
    });

    it('an institute reply racing a platform close: one lands, the other is refused', async () => {
      for (let round = 0; round < 3; round++) {
        const a = await institute();
        const t = a.tokens['OWNER']!;
        const ticket = (await openTicket(t).expect(201)).body as SupportTicketDetail;
        const page = await seenByPlatform(ticket.id);
        const [reply, closing] = await Promise.all([
          http(h)
            .post(`/support/tickets/${ticket.id}/messages`)
            .set(bearer(t))
            .send({ body: 'One more detail.' }),
          p()
            .post(`/platform/support/tickets/${ticket.id}/status`)
            .send({ status: 'CLOSED', updatedAt: page.updatedAt }),
        ]);
        const after = await seenByPlatform(ticket.id);
        if (reply.status === 201) {
          // The reply went first: the close was made on an older page.
          expect(closing.status).toBe(409);
          expect(closing.body).toMatchObject({ code: 'STALE' });
          expect(after).toMatchObject({ status: 'OPEN', messageCount: 2 });
        } else {
          // The close went first: the reply finds it CLOSED.
          expect(closing.status).toBe(200);
          expect(reply.status).toBe(409);
          expect(reply.body).toMatchObject({ code: 'TICKET_CLOSED' });
          expect(after).toMatchObject({ status: 'CLOSED', messageCount: 1 });
        }
      }
    });

    it('a reply body the CHECK would refuse is a 400, never a 500', async () => {
      const a = await institute();
      const ticket = (await openTicket(a.tokens['OWNER']!).expect(201)).body as SupportTicketDetail;
      const { updatedAt } = await seenByPlatform(ticket.id);
      for (const body of [
        '   ',
        '\n\t ',
        'bell\u0007',
        'nul\u0000',
        '\u202Eevil',
        'x'.repeat(5001),
      ]) {
        const res = await p()
          .post(`/platform/support/tickets/${ticket.id}/messages`)
          .send({ body, updatedAt });
        expect([res.status, body]).toEqual([400, body]);
      }
      expect(await seenByPlatform(ticket.id)).toMatchObject({ messageCount: 1 });
    });

    it('the platform routes need a platform session and check what they are given', async () => {
      await platform(h).get('/platform/support/tickets').expect(401);
      await platform(h).get('/platform/trial-requests').expect(401);
      // An institute token is no platform session.
      const a = await institute();
      await http(h).get('/platform/support/tickets').set(bearer(a.tokens['OWNER']!)).expect(403);
      await p().get('/platform/support/tickets?status=LOST').expect(400);
      await p().get('/platform/support/tickets/not-a-uuid').expect(400);
      await p().get('/platform/support/tickets/00000000-0000-4000-8000-000000000000').expect(404);
      await p()
        .post('/platform/support/tickets/00000000-0000-4000-8000-000000000000/messages')
        .send({ body: 'Hello', updatedAt: new Date().toISOString() })
        .expect(404);
    });

    it('pages the inbox waiting longest first', async () => {
      const a = await institute();
      const ids: string[] = [];
      for (const s of ['First', 'Second', 'Third']) {
        ids.push(((await openTicket(a.tokens['OWNER']!, s).expect(201)).body as { id: string }).id);
      }
      const page = async (after?: PlatformSupportTicketItem) =>
        (
          await p()
            .get(
              `/platform/support/tickets?institute=${a.tenantId}&limit=2${
                after ? `&after=${encodeURIComponent(after.lastMessageAt)}&afterId=${after.id}` : ''
              }`,
            )
            .expect(200)
        ).body as PlatformSupportTicketItem[];
      const first = await page();
      expect(first.map((t) => t.id)).toEqual(ids.slice(0, 2));
      expect((await page(first.at(-1))).map((t) => t.id)).toEqual(ids.slice(2));
    });
  });

  describe('read-only (an institute leaving, P2-7b.7)', () => {
    it("the owners still open a ticket and reply; closing is refused; reading marks Jantrik's reply seen", async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const before = (await openTicket(t, 'Before access ends').expect(201))
        .body as SupportTicketDetail;
      await answer(before.id, { body: 'Here is how to export.' });
      // Access ends today: read-only at once.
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
      const refused = await http(h).post('/plan/module-requests').set(bearer(t)).send({
        module: 'HIFZ',
      });
      expect(refused.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });

      expect(await unread(t)).toBe(1);
      expect((await get(t, before.id)).messages).toHaveLength(2);
      expect(await unread(t)).toBe(0);
      const opened = (await openTicket(t, 'Export help').expect(201)).body as SupportTicketDetail;
      expect(opened.number).toBe(2);
      await http(h)
        .post(`/support/tickets/${before.id}/messages`)
        .set(bearer(t))
        .send({ body: 'Thanks, one more question.' })
        .expect(201);
      const closing = await close(t, await get(t, before.id)).expect(403);
      expect(closing.body).toMatchObject({ code: 'INSTITUTE_READ_ONLY' });
    });
  });

  describe('the trial-request inbox (P2-7b.8)', () => {
    it('lists open requests with who asked; closing takes a note, is audited on both sides and frees the module', async () => {
      const a = await institute();
      const t = a.tokens['OWNER']!;
      const asked = (
        await http(h).post('/plan/module-requests').set(bearer(t)).send({ module: 'HIFZ' })
      ).body as ModuleTrialRequestView;
      // Oldest first across institutes: from just before this one's request.
      const from = encodeURIComponent(new Date(Date.parse(asked.requestedAt) - 1).toISOString());
      const inbox = async (status = 'OPEN') =>
        (
          (
            await p()
              .get(`/platform/trial-requests?status=${status}&after=${from}&limit=100`)
              .expect(200)
          ).body as PlatformTrialRequest[]
        ).filter((r) => r.institute.id === a.tenantId);
      expect(await inbox()).toEqual([
        expect.objectContaining({
          id: asked.id,
          module: 'HIFZ',
          status: 'OPEN',
          requestedBy: { name: 'The OWNER', nameBn: null },
          moduleOn: false,
          switchedSince: false,
          institute: expect.objectContaining({ slug: a.slug, status: 'ACTIVE' }),
        }),
      ]);
      for (const note of [
        'no',
        'Called\u0000 the owner',
        'Called \u0007the owner',
        '\u202Eevil note',
      ]) {
        const res = await p().post(`/platform/trial-requests/${asked.id}/close`).send({ note });
        expect([res.status, note]).toEqual([400, note]);
      }
      await p()
        .post(`/platform/trial-requests/${asked.id}/close`)
        .send({ note: 'Called the owner: a trial from next month' })
        .expect(204);
      const again = await p()
        .post(`/platform/trial-requests/${asked.id}/close`)
        .send({ note: 'Called again' })
        .expect(409);
      expect(again.body).toMatchObject({ code: 'TRIAL_REQUEST_CLOSED' });
      expect(await inbox()).toEqual([]);
      expect((await inbox('CLOSED')).map((r) => r.id)).toEqual([asked.id]);

      // The institute's page no longer shows it; the module is still off and may be asked again.
      const open = (await http(h).get('/plan/module-requests').set(bearer(t)).expect(200))
        .body as ModuleTrialRequestView[];
      expect(open).toEqual([]);
      const modules = (await p().get(`/platform/institutes/${a.tenantId}`).expect(200))
        .body as PlatformInstituteDetail;
      expect(modules.modules.find((m) => m.key === 'HIFZ')?.enabled ?? false).toBe(false);
      await http(h)
        .post('/plan/module-requests')
        .set(bearer(t))
        .send({ module: 'HIFZ' })
        .expect(201);

      const platformLog = await owner.platformAuditLog.findMany({
        where: { entityId: asked.id, action: 'TRIAL_REQUEST_CLOSED' },
      });
      expect(platformLog).toEqual([
        expect.objectContaining({
          details: { module: 'HIFZ', note: 'Called the owner: a trial from next month' },
        }),
      ]);
      const own = await audits(a.tenantId, 'module_trial_request');
      expect(own.map((l) => [l.action, l.newValues])).toEqual([
        ['CREATE', expect.objectContaining({ module: 'HIFZ', status: 'OPEN' })],
        [
          'UPDATE',
          expect.objectContaining({
            status: 'CLOSED',
            note: 'Called the owner: a trial from next month',
            via: 'platform',
          }),
        ],
        ['CREATE', expect.objectContaining({ module: 'HIFZ', status: 'OPEN' })],
      ]);
    });
  });
});
