import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type TenantTx,
} from '../src/index.js';
import {
  appClient,
  createTenant,
  newPlatformSession,
  ownerClient,
  platformClient,
  randomPhone,
} from './helpers.js';

// Phase 2 item 7b, support tickets (docs/plans/phase2.md → P2-7b; Tier C): forced RLS on
// support_tickets and support_ticket_messages in two institutes, both directions; the institute's
// grants (nothing deleted, a ticket keeps its number, subject, category and opener, messages are
// append-only); the author policies (jantrik_app writes INSTITUTE messages as its signed person,
// jantrik_platform PLATFORM ones as an admin); the CHECKs; jantrik_platform_app reads no table, only
// the functions; the platform functions (list, read, reply, status, the trial-request inbox), each
// audited in both logs.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint|duplicate key/i;

interface Side {
  tenantId: string;
  userId: string;
  otherUserId: string;
  ticketId: string;
}

describe('support tickets RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };
  let a: Side;
  let b: Side;

  /** The institute's transaction as a signed-in person (the request's context). */
  const as = <T>(side: Pick<Side, 'tenantId' | 'userId'>, fn: (tx: TenantTx) => Promise<T>) =>
    withContext(app, { tenantId: side.tenantId, userId: side.userId }, fn);
  const asPlatform = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    withPlatformSession(platform, session.tokenHash, fn);
  /** The owner role acting as jantrik_platform (the functions' owner), as exports-rls does. */
  const asPlatformOwner = <T>(fn: (tx: TenantTx) => Promise<T>) =>
    owner.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE jantrik_platform`;
      return fn(tx as unknown as TenantTx);
    });

  const openTicket = (side: Pick<Side, 'tenantId' | 'userId'>, number: number) =>
    as(side, async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: {
          tenantId: side.tenantId,
          number,
          subject: 'The printer page is blank',
          category: 'PROBLEM',
          openedById: side.userId,
          lastMessageAt: new Date(),
          lastMessageBy: 'INSTITUTE',
        },
      });
      await tx.supportTicketMessage.create({
        data: {
          tenantId: side.tenantId,
          ticketId: ticket.id,
          author: 'INSTITUTE',
          authorUserId: side.userId,
          body: 'Every print comes out blank.',
        },
        select: { id: true },
      });
      return ticket.id;
    });

  /** An institute with two OWNER/ADMIN members (membership and staff profile) and one ticket. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    const [userId, otherUserId] = await withTenant(app, tenantId, async (tx) => {
      const ids: string[] = [];
      for (const [role, name] of [
        ['OWNER', 'Owner Person'],
        ['ADMIN', 'Office Admin'],
      ] as const) {
        const userId = await findOrCreateUser(tx, randomPhone(), name);
        await tx.membership.create({ data: { tenantId, userId, role } });
        await tx.staffProfile.create({ data: { tenantId, userId, name, phone: randomPhone() } });
        ids.push(userId);
      }
      return ids;
    });
    const ticketId = await openTicket({ tenantId, userId: userId! }, 1);
    return { tenantId, userId: userId!, otherUserId: otherUserId!, ticketId };
  };

  beforeAll(async () => {
    app = appClient();
    owner = ownerClient();
    platform = platformClient();
    session = await newPlatformSession(owner);
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect(), platform.$disconnect()]);
  });

  describe('isolation (both institutes, both directions)', () => {
    it('no context sees nothing', async () => {
      expect(await app.supportTicket.findMany()).toEqual([]);
      expect(await app.supportTicketMessage.findMany({ select: { id: true } })).toEqual([]);
    });

    it('each institute sees only its own tickets and messages', async () => {
      for (const [me, other] of [
        [a, b],
        [b, a],
      ] as const) {
        await as(me, async (tx) => {
          expect((await tx.supportTicket.findMany()).map((t) => t.id)).toEqual([me.ticketId]);
          const messages = await tx.supportTicketMessage.findMany({ select: { ticketId: true } });
          expect(messages.map((m) => m.ticketId)).toEqual([me.ticketId]);
          // The other's rows are neither found nor changed.
          expect(await tx.supportTicket.count({ where: { id: other.ticketId } })).toBe(0);
          expect(
            (
              await tx.supportTicket.updateMany({
                where: { id: other.ticketId },
                data: { status: 'CLOSED', closedAt: new Date() },
              })
            ).count,
          ).toBe(0);
        });
      }
    });

    it("B writes no ticket or message into A, nor points a message at A's ticket", async () => {
      await expect(
        as(b, (tx) =>
          tx.supportTicket.create({
            data: {
              tenantId: a.tenantId,
              number: 99,
              subject: 'Not mine',
              category: 'OTHER',
              openedById: b.userId,
              lastMessageAt: new Date(),
              lastMessageBy: 'INSTITUTE',
            },
          }),
        ),
      ).rejects.toThrow(RLS);
      await expect(
        as(b, (tx) =>
          tx.supportTicketMessage.create({
            data: {
              tenantId: a.tenantId,
              ticketId: a.ticketId,
              author: 'INSTITUTE',
              authorUserId: b.userId,
              body: 'Hello',
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(RLS);
      // Its own institute id with A's ticket: the composite key finds no such ticket.
      await expect(
        as(b, (tx) =>
          tx.supportTicketMessage.create({
            data: {
              tenantId: b.tenantId,
              ticketId: a.ticketId,
              author: 'INSTITUTE',
              authorUserId: b.userId,
              body: 'Hello',
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(FK);
    });
  });

  describe("the institute's grants", () => {
    it('updates the status and the last-message, seen and closed columns only; never deletes', async () => {
      const ticketId = await openTicket(a, 2);
      await as(a, (tx) =>
        tx.supportTicket.update({
          where: { id: ticketId },
          data: {
            status: 'CLOSED',
            closedAt: new Date(),
            lastMessageAt: new Date(),
            lastMessageBy: 'INSTITUTE',
            instituteSeenAt: new Date(),
          },
        }),
      );
      for (const data of [
        { subject: 'Changed subject' },
        { number: 50 },
        { category: 'IDEA' as const },
        { openedById: a.otherUserId },
      ]) {
        await expect(
          as(a, (tx) => tx.supportTicket.update({ where: { id: ticketId }, data })),
        ).rejects.toThrow(DENIED);
      }
      await expect(
        as(a, (tx) => tx.supportTicket.delete({ where: { id: ticketId } })),
      ).rejects.toThrow(DENIED);
    });

    it("reads every message column but platform_admin_id (which admin wrote is Jantrik's)", async () => {
      await expect(
        as(a, (tx) => tx.$queryRaw`SELECT platform_admin_id FROM support_ticket_messages`),
      ).rejects.toThrow(DENIED);
      await expect(
        as(a, (tx) => tx.$queryRaw`SELECT * FROM support_ticket_messages`),
      ).rejects.toThrow(DENIED);
      const rows = await as(
        a,
        (tx) => tx.$queryRaw<{ id: string }[]>`
          SELECT id, tenant_id, ticket_id, author, author_user_id, body, created_at
          FROM support_ticket_messages`,
      );
      expect(rows.length).toBeGreaterThan(0);
    });

    it('a CLOSED ticket is final in the database too, but for the seen mark', async () => {
      const ticketId = await openTicket(a, 4);
      await as(a, (tx) =>
        tx.supportTicket.update({
          where: { id: ticketId },
          data: { status: 'CLOSED', closedAt: new Date() },
          select: { id: true },
        }),
      );
      for (const data of [
        { status: 'OPEN' as const, closedAt: null },
        { lastMessageAt: new Date(), lastMessageBy: 'INSTITUTE' as const },
        { closedAt: new Date('2026-01-01T00:00:00Z') },
      ]) {
        await expect(
          as(a, (tx) =>
            tx.supportTicket.update({ where: { id: ticketId }, data, select: { id: true } }),
          ),
        ).rejects.toThrow(/SUPPORT_TICKET_CLOSED/);
      }
      // The platform's role is held to it as well (its functions refuse a CLOSED ticket first).
      await expect(
        asPlatformOwner(
          (tx) => tx.$executeRaw`UPDATE support_tickets SET status = 'OPEN', closed_at = NULL
            WHERE id = ${ticketId}::uuid`,
        ),
      ).rejects.toThrow(/SUPPORT_TICKET_CLOSED/);
      // Reading it still marks Jantrik's replies seen.
      await as(a, (tx) =>
        tx.supportTicket.update({
          where: { id: ticketId },
          data: { instituteSeenAt: new Date() },
          select: { id: true },
        }),
      );
    });

    it('messages are append-only: no UPDATE or DELETE', async () => {
      await expect(
        as(a, (tx) => tx.supportTicketMessage.updateMany({ data: { body: 'Rewritten' } })),
      ).rejects.toThrow(DENIED);
      await expect(as(a, (tx) => tx.supportTicketMessage.deleteMany())).rejects.toThrow(DENIED);
    });

    it('one number per institute; numbers repeat across institutes', async () => {
      await expect(openTicket(a, 1)).rejects.toThrow(UNIQUE);
      // B's first ticket is number 1 too (made in beforeAll).
      await openTicket(b, 3);
    });
  });

  describe('the author policies', () => {
    it('jantrik_app writes INSTITUTE messages only, as the signed person', async () => {
      await expect(
        as(a, (tx) =>
          tx.supportTicketMessage.create({
            data: {
              tenantId: a.tenantId,
              ticketId: a.ticketId,
              author: 'PLATFORM',
              platformAdminId: session.adminId,
              body: 'Pretending to be Jantrik',
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(RLS);
      // Another member of the same institute cannot be named as the writer.
      await expect(
        as(a, (tx) =>
          tx.supportTicketMessage.create({
            data: {
              tenantId: a.tenantId,
              ticketId: a.ticketId,
              author: 'INSTITUTE',
              authorUserId: a.otherUserId,
              body: 'In their name',
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(RLS);
      // Without a signed person there is no writer at all.
      await expect(
        withTenant(app, a.tenantId, (tx) =>
          tx.supportTicketMessage.create({
            data: {
              tenantId: a.tenantId,
              ticketId: a.ticketId,
              author: 'INSTITUTE',
              authorUserId: a.userId,
              body: 'No person',
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(RLS);
      // The signed person writes as themself.
      await as({ tenantId: a.tenantId, userId: a.otherUserId }, (tx) =>
        tx.supportTicketMessage.create({
          data: {
            tenantId: a.tenantId,
            ticketId: a.ticketId,
            author: 'INSTITUTE',
            authorUserId: a.otherUserId,
            body: 'The admin adds a line',
          },
          select: { id: true },
        }),
      );
    });

    it('jantrik_app opens a ticket only as the signed person', async () => {
      await expect(
        as(a, (tx) =>
          tx.supportTicket.create({
            data: {
              tenantId: a.tenantId,
              number: 77,
              subject: 'In their name',
              category: 'QUESTION',
              openedById: a.otherUserId,
              lastMessageAt: new Date(),
              lastMessageBy: 'INSTITUTE',
            },
          }),
        ),
      ).rejects.toThrow(RLS);
    });

    it('jantrik_platform writes PLATFORM messages only, and never updates or deletes one', async () => {
      const insert = (author: 'INSTITUTE' | 'PLATFORM') =>
        asPlatformOwner(
          (tx) => tx.$executeRaw`INSERT INTO support_ticket_messages
            (id, tenant_id, ticket_id, author, author_user_id, platform_admin_id, body)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.ticketId}::uuid,
                    ${author}::support_message_author,
                    ${author === 'INSTITUTE' ? a.userId : null}::uuid,
                    ${author === 'PLATFORM' ? session.adminId : null}::uuid, 'Hello')`,
        );
      await expect(insert('INSTITUTE')).rejects.toThrow(RLS);
      expect(await insert('PLATFORM')).toBe(1);
      await expect(
        asPlatformOwner((tx) => tx.$executeRaw`UPDATE support_ticket_messages SET body = 'x'`),
      ).rejects.toThrow(DENIED);
      await expect(
        asPlatformOwner((tx) => tx.$executeRaw`DELETE FROM support_ticket_messages`),
      ).rejects.toThrow(DENIED);
    });

    it('nobody may update or delete a message, nor delete a ticket', async () => {
      const [row] = await owner.$queryRaw<{ granted: string[] }[]>`
        SELECT ARRAY(
          SELECT r || ' ' || p || ' ' || t
          FROM unnest(ARRAY['jantrik_app', 'jantrik_platform', 'jantrik_platform_app']) r,
               unnest(ARRAY['UPDATE', 'DELETE']) p,
               unnest(ARRAY['support_ticket_messages', 'support_tickets']) t
          WHERE (t = 'support_ticket_messages' OR p = 'DELETE')
            AND has_table_privilege(r, t, p)) AS granted`;
      expect(row!.granted).toEqual([]);
      // Column-level UPDATE on messages: none for anyone either.
      const [cols] = await owner.$queryRaw<{ any: boolean }[]>`
        SELECT bool_or(has_any_column_privilege(r, 'support_ticket_messages', 'UPDATE')) AS any
        FROM unnest(ARRAY['jantrik_app', 'jantrik_platform', 'jantrik_platform_app']) r`;
      expect(cols!.any).toBe(false);
    });
  });

  describe('the CHECKs', () => {
    const ticket = (data: Record<string, unknown>) =>
      as(a, (tx) =>
        tx.supportTicket.create({
          data: {
            tenantId: a.tenantId,
            number: 1000 + Math.floor(Math.random() * 100000),
            subject: 'A valid subject',
            category: 'QUESTION',
            openedById: a.userId,
            lastMessageAt: new Date(),
            lastMessageBy: 'INSTITUTE',
            ...data,
          },
        }),
      );
    const message = (body: string) =>
      as(a, (tx) =>
        tx.supportTicketMessage.create({
          data: {
            tenantId: a.tenantId,
            ticketId: a.ticketId,
            author: 'INSTITUTE',
            authorUserId: a.userId,
            body,
          },
          select: { id: true },
        }),
      );

    it('a subject of 3–150 characters on one line, trimmed; a number from 1', async () => {
      for (const subject of ['ab', 'x'.repeat(151), ' padded ', 'two\nlines', '\u202Eevil']) {
        await expect(ticket({ subject })).rejects.toThrow(CHECK);
      }
      await expect(ticket({ number: 0 })).rejects.toThrow(CHECK);
      await ticket({ subject: 'x'.repeat(150) });
      await ticket({ subject: 'abc' });
    });

    it('CLOSED exactly with closed_at', async () => {
      await expect(ticket({ status: 'CLOSED' })).rejects.toThrow(CHECK);
      await expect(ticket({ status: 'OPEN', closedAt: new Date() })).rejects.toThrow(CHECK);
      await ticket({ status: 'CLOSED', closedAt: new Date() });
    });

    it('a message of 1–5000 characters, trimmed, line breaks allowed', async () => {
      for (const body of ['', '   ', 'x'.repeat(5001), ' padded', 'bell\u0007', '\u2066x']) {
        await expect(message(body)).rejects.toThrow(CHECK);
      }
      await message('x'.repeat(5000));
      await message('line one\nline two\n\ttabbed');
    });

    it('exactly one author column, matching the author (as the owner, past the policies)', async () => {
      const raw = (author: string, userId: string | null, adminId: string | null) =>
        withTenant(
          owner,
          a.tenantId,
          (tx) => tx.$executeRaw`INSERT INTO support_ticket_messages
            (id, tenant_id, ticket_id, author, author_user_id, platform_admin_id, body)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${a.ticketId}::uuid,
                    ${author}::support_message_author, ${userId}::uuid, ${adminId}::uuid, 'Hi')`,
        );
      await expect(raw('INSTITUTE', a.userId, session.adminId)).rejects.toThrow(CHECK);
      await expect(raw('INSTITUTE', null, null)).rejects.toThrow(CHECK);
      await expect(raw('PLATFORM', null, null)).rejects.toThrow(CHECK);
      await expect(raw('PLATFORM', a.userId, session.adminId)).rejects.toThrow(CHECK);
      await expect(raw('INSTITUTE', null, session.adminId)).rejects.toThrow(CHECK);
    });
  });

  describe('the platform', () => {
    it('jantrik_platform_app reads no table directly, only the functions', async () => {
      for (const table of ['support_tickets', 'support_ticket_messages', 'module_trial_requests']) {
        await expect(platform.$queryRawUnsafe(`SELECT id FROM ${table} LIMIT 1`)).rejects.toThrow(
          DENIED,
        );
        await expect(
          withPlatformSession(platform, session.tokenHash, (tx) =>
            tx.$queryRawUnsafe(`SELECT id FROM ${table} LIMIT 1`),
          ),
        ).rejects.toThrow(DENIED);
      }
    });

    it('jantrik_app runs none of the support functions', async () => {
      await expect(
        as(a, (tx) => tx.$queryRaw`SELECT platform_get_support_ticket(${a.ticketId}::uuid)`),
      ).rejects.toThrow(DENIED);
      await expect(
        as(a, (tx) => tx.$queryRaw`SELECT platform_support_open_count()`),
      ).rejects.toThrow(DENIED);
    });

    it('every support function refuses without a platform session', async () => {
      const id = randomUUID();
      for (const sql of [
        `SELECT * FROM platform_list_support_tickets(NULL, NULL, NULL, NULL, NULL, 10)`,
        `SELECT platform_support_open_count()`,
        `SELECT platform_get_support_ticket('${id}')`,
        `SELECT platform_reply_support_ticket('${id}', 'Hello', NULL, NULL, NULL)`,
        `SELECT platform_set_support_ticket_status('${id}', 'CLOSED', now(), NULL)`,
        `SELECT * FROM platform_list_trial_requests(NULL, NULL, NULL, 10)`,
        `SELECT platform_close_trial_request('${id}', 'A note', NULL)`,
      ]) {
        await expect(platform.$queryRawUnsafe(sql)).rejects.toThrow(/platform session required/);
      }
    });

    it('lists and reads a ticket: the institute, the thread with writers, nothing else', async () => {
      const ticketId = await openTicket(b, 10);
      const rows = await asPlatform(
        (tx) => tx.$queryRaw<{ id: string; institute_name: string; status: string }[]>`
          SELECT * FROM platform_list_support_tickets('OPEN', 'PROBLEM', ${b.tenantId}::uuid,
            NULL, NULL, 100)`,
      );
      expect(rows.map((r) => r.id)).toContain(ticketId);
      expect(rows.every((r) => r.status === 'OPEN')).toBe(true);
      const [got] = await asPlatform(
        (tx) => tx.$queryRaw<{ v: Record<string, unknown> }[]>`
          SELECT platform_get_support_ticket(${ticketId}::uuid) AS v`,
      );
      expect(got!.v).toMatchObject({
        id: ticketId,
        number: 10,
        subject: 'The printer page is blank',
        status: 'OPEN',
        institute: { id: b.tenantId, name: 'Test Institute', status: 'TRIAL' },
        openedBy: { name: 'Owner Person' },
        messageCount: 1,
        messages: [
          { author: 'INSTITUTE', authorName: 'Owner Person', body: 'Every print comes out blank.' },
        ],
      });
      await expect(
        asPlatform((tx) => tx.$queryRaw`SELECT platform_get_support_ticket(${randomUUID()}::uuid)`),
      ).rejects.toThrow(/PLATFORM_NOT_FOUND/);
    });

    it('a reply makes it WAITING (or RESOLVED), audited on both sides without the admin for the institute', async () => {
      const ticketId = await openTicket(a, 20);
      const updatedAt = async () =>
        (
          await withTenant(owner, a.tenantId, (tx) =>
            tx.supportTicket.findUniqueOrThrow({
              where: { id: ticketId },
              select: { updatedAt: true },
            }),
          )
        ).updatedAt;
      const reply = async (body: string, status: string | null, seen?: Date | null) => {
        const at = seen === undefined ? await updatedAt() : seen;
        return asPlatform(async (tx) => {
          const [row] = await tx.$queryRaw<{ id: string }[]>`
            SELECT platform_reply_support_ticket(${ticketId}::uuid, ${body}, ${status},
              ${at}::timestamptz, '127.0.0.1')::text AS id`;
          return row!.id;
        });
      };
      // The body as the CHECK takes it (never a raw CHECK failure).
      for (const body of ['   ', ' padded ', 'bell\u0007', '\u202Eevil', 'x'.repeat(5001)]) {
        await expect(reply(body, null)).rejects.toThrow(/PLATFORM_BODY_REQUIRED/);
      }
      await expect(reply('Hi', 'CLOSED')).rejects.toThrow(/PLATFORM_BAD_TICKET_STATUS/);
      const first = await reply('We are looking into it.', null);
      const statusOf = () =>
        as(a, (tx) =>
          tx.supportTicket.findUniqueOrThrow({
            where: { id: ticketId },
            select: { status: true, lastMessageBy: true },
          }),
        );
      expect(await statusOf()).toEqual({ status: 'WAITING', lastMessageBy: 'PLATFORM' });
      // Only on the ticket as the admin saw it (PLATFORM_STALE): an institute reply since is
      // neither resolved unseen nor taken off Jantrik's queue by a WAITING reply.
      const seen = await updatedAt();
      await as(a, (tx) =>
        tx.supportTicket.update({
          where: { id: ticketId },
          data: { status: 'OPEN', lastMessageAt: new Date(), lastMessageBy: 'INSTITUTE' },
          select: { id: true },
        }),
      );
      await expect(reply('Fixed: please check again.', 'RESOLVED', seen)).rejects.toThrow(
        /PLATFORM_STALE/,
      );
      await expect(reply('Fixed: please check again.', 'RESOLVED', null)).rejects.toThrow(
        /PLATFORM_STALE/,
      );
      await expect(reply('Still looking.', 'WAITING', seen)).rejects.toThrow(/PLATFORM_STALE/);
      await expect(reply('Still looking.', null, null)).rejects.toThrow(/PLATFORM_STALE/);
      expect(await statusOf()).toEqual({ status: 'OPEN', lastMessageBy: 'INSTITUTE' });
      await reply('Fixed: please check again.', 'RESOLVED');
      expect((await statusOf()).status).toBe('RESOLVED');

      const message = await withTenant(owner, a.tenantId, (tx) =>
        tx.supportTicketMessage.findUniqueOrThrow({ where: { id: first } }),
      );
      expect(message).toMatchObject({
        author: 'PLATFORM',
        platformAdminId: session.adminId,
        authorUserId: null,
      });
      const platformLogs = await owner.platformAuditLog.findMany({
        where: { targetTenantId: a.tenantId, action: 'SUPPORT_REPLY' },
        orderBy: { createdAt: 'asc' },
      });
      expect(platformLogs.map((l) => [l.adminId, l.entity, l.details])).toEqual([
        [session.adminId, 'support_message', expect.objectContaining({ to: 'WAITING' })],
        [session.adminId, 'support_message', expect.objectContaining({ to: 'RESOLVED' })],
      ]);
      const own = await as(a, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'support_message', entityId: first },
        }),
      );
      expect(own).toEqual([
        expect.objectContaining({
          actorUserId: null,
          action: 'CREATE',
          newValues: { ticketId, number: 20, status: 'WAITING', via: 'platform' },
        }),
      ]);
    });

    it('a status change is audited on both sides; the same status changes nothing; CLOSED is final', async () => {
      const ticketId = await openTicket(a, 30);
      const updatedAt = async () =>
        (
          await withTenant(owner, a.tenantId, (tx) =>
            tx.supportTicket.findUniqueOrThrow({
              where: { id: ticketId },
              select: { updatedAt: true },
            }),
          )
        ).updatedAt;
      const set = async (status: string, seen?: Date | null) => {
        const at = seen === undefined ? await updatedAt() : seen;
        return asPlatform(async (tx) => {
          const [row] = await tx.$queryRaw<{ changed: boolean }[]>`
            SELECT platform_set_support_ticket_status(${ticketId}::uuid, ${status},
              ${at}::timestamptz, NULL) AS changed`;
          return row!.changed;
        });
      };
      await expect(set('LOST')).rejects.toThrow(/PLATFORM_BAD_TICKET_STATUS/);
      expect(await set('OPEN')).toBe(false);
      expect(await set('RESOLVED')).toBe(true);
      // Only on the ticket as the admin saw it: an institute reply since is never closed unseen.
      const seen = await updatedAt();
      await as(a, (tx) =>
        tx.supportTicket.update({
          where: { id: ticketId },
          data: { status: 'OPEN', lastMessageAt: new Date(), lastMessageBy: 'INSTITUTE' },
          select: { id: true },
        }),
      );
      await expect(set('CLOSED', seen)).rejects.toThrow(/PLATFORM_STALE/);
      await expect(set('CLOSED', null)).rejects.toThrow(/PLATFORM_STALE/);
      expect(await set('CLOSED')).toBe(true);
      // CLOSED is final, CLOSED again too.
      await expect(set('CLOSED')).rejects.toThrow(/PLATFORM_TICKET_CLOSED/);
      await expect(set('OPEN')).rejects.toThrow(/PLATFORM_TICKET_CLOSED/);
      await expect(
        asPlatform(
          (tx) =>
            tx.$queryRaw`SELECT platform_reply_support_ticket(${ticketId}::uuid, 'Late', NULL, NULL, NULL)`,
        ),
      ).rejects.toThrow(/PLATFORM_TICKET_CLOSED/);
      const closed = await as(a, (tx) =>
        tx.supportTicket.findUniqueOrThrow({ where: { id: ticketId } }),
      );
      expect(closed).toMatchObject({ status: 'CLOSED', closedAt: expect.any(Date) });
      const platformLogs = await owner.platformAuditLog.findMany({
        where: { entityId: ticketId, action: 'SUPPORT_STATUS' },
        orderBy: { createdAt: 'asc' },
      });
      expect(platformLogs.map((l) => l.details)).toEqual([
        expect.objectContaining({ from: 'OPEN', to: 'RESOLVED' }),
        expect.objectContaining({ from: 'OPEN', to: 'CLOSED' }),
      ]);
      const own = await as(a, (tx) =>
        tx.auditLog.findMany({
          where: { entity: 'support_ticket', entityId: ticketId },
          orderBy: { createdAt: 'asc' },
        }),
      );
      expect(own.map((l) => l.newValues)).toEqual([
        { status: 'RESOLVED', via: 'platform' },
        { status: 'CLOSED', via: 'platform' },
      ]);
    });

    it('counts the OPEN tickets for the nav', async () => {
      const count = () =>
        asPlatform(async (tx) => {
          const [row] = await tx.$queryRaw<{ n: number }[]>`
            SELECT platform_support_open_count() AS n`;
          return row!.n;
        });
      const before = await count();
      await openTicket(b, 40);
      expect(await count()).toBe(before + 1);
    });

    it('pages the list waiting longest first', async () => {
      const t = await side();
      await openTicket(t, 2);
      await openTicket(t, 3);
      const page = (after: { at: Date; id: string } | null) =>
        asPlatform(
          (tx) => tx.$queryRaw<{ id: string; number: number; last_message_at: Date }[]>`
            SELECT * FROM platform_list_support_tickets(NULL, NULL, ${t.tenantId}::uuid,
              ${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid, 2)`,
        );
      const first = await page(null);
      expect(first.map((r) => r.number)).toEqual([1, 2]);
      const last = first.at(-1)!;
      expect((await page({ at: last.last_message_at, id: last.id })).map((r) => r.number)).toEqual([
        3,
      ]);
    });
  });

  describe('the trial-request inbox', () => {
    const request = (side: Side, moduleKey: 'HIFZ' | 'DIARY', offSince: Date) =>
      as(side, (tx) =>
        tx.moduleTrialRequest.create({
          data: {
            tenantId: side.tenantId,
            moduleKey,
            requestedById: side.userId,
            moduleOffSince: offSince,
          },
        }),
      );

    it('jantrik_platform reads and closes requests, never reopens, changes or deletes one', async () => {
      const r = await request(a, 'HIFZ', new Date('2026-10-01T00:00:00Z'));
      await expect(
        asPlatformOwner(
          (tx) => tx.$executeRaw`UPDATE module_trial_requests SET module_key = 'DIARY'
            WHERE id = ${r.id}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asPlatformOwner(
          (tx) => tx.$executeRaw`DELETE FROM module_trial_requests WHERE id = ${r.id}::uuid`,
        ),
      ).rejects.toThrow(DENIED);
      expect(
        await asPlatformOwner(
          (tx) => tx.$executeRaw`UPDATE module_trial_requests SET status = 'CLOSED'
            WHERE id = ${r.id}::uuid`,
        ),
      ).toBe(1);
      await expect(
        asPlatformOwner(
          (tx) => tx.$executeRaw`UPDATE module_trial_requests SET status = 'OPEN'
            WHERE id = ${r.id}::uuid`,
        ),
      ).rejects.toThrow(RLS);
    });

    it('lists open requests with who asked and whether the module was switched since; closes with a note, audited on both sides', async () => {
      const t = await side();
      const created = await withTenant(app, t.tenantId, (tx) =>
        tx.tenant.findFirstOrThrow({ select: { createdAt: true } }),
      );
      // DIARY's off-period is the institute's (no row would mean created_at; provisioning made
      // one, so its updated_at). HIFZ: a stale off-period (the module was switched since).
      const diaryRow = await withTenant(app, t.tenantId, (tx) =>
        tx.tenantModule.findFirst({ where: { moduleKey: 'DIARY' } }),
      );
      const fresh = await request(t, 'DIARY', diaryRow?.updatedAt ?? created.createdAt);
      const stale = await request(t, 'HIFZ', new Date('2020-01-01T00:00:00Z'));
      const list = (status: string | null) =>
        asPlatform(
          (tx) =>
            tx.$queryRaw<
              {
                id: string;
                tenant_id: string;
                module_key: string;
                requested_by_name: string | null;
                module_on: boolean;
                switched_since: boolean;
              }[]
            >`SELECT * FROM platform_list_trial_requests(${status}, NULL, NULL, 100)`,
        );
      const mine = (await list(null)).filter((r) => r.tenant_id === t.tenantId);
      expect(mine).toEqual([
        expect.objectContaining({
          id: fresh.id,
          module_key: 'DIARY',
          requested_by_name: 'Owner Person',
          module_on: false,
          switched_since: false,
        }),
        expect.objectContaining({ id: stale.id, module_key: 'HIFZ', switched_since: true }),
      ]);

      const close = (id: string, note: string) =>
        asPlatform(
          (tx) =>
            tx.$executeRaw`SELECT platform_close_trial_request(${id}::uuid, ${note}, '127.0.0.1')`,
        );
      await expect(close(fresh.id, 'no')).rejects.toThrow(/PLATFORM_NOTE_REQUIRED/);
      await expect(close(randomUUID(), 'Called the owner')).rejects.toThrow(/PLATFORM_NOT_FOUND/);
      await close(fresh.id, 'Called the owner: trial from next month');
      await expect(close(fresh.id, 'Again')).rejects.toThrow(/PLATFORM_TRIAL_REQUEST_CLOSED/);
      expect((await list(null)).map((r) => r.id)).not.toContain(fresh.id);
      expect((await list('CLOSED')).map((r) => r.id)).toContain(fresh.id);
      // It never switches the module; the module is free for a new request (the one-open index).
      const diary = await withTenant(app, t.tenantId, (tx) =>
        tx.tenantModule.findFirst({ where: { moduleKey: 'DIARY' }, select: { enabled: true } }),
      );
      expect(diary?.enabled ?? false).toBe(false);
      await request(t, 'DIARY', diaryRow?.updatedAt ?? created.createdAt);

      const platformLogs = await owner.platformAuditLog.findMany({
        where: { entityId: fresh.id },
      });
      expect(platformLogs).toEqual([
        expect.objectContaining({
          action: 'TRIAL_REQUEST_CLOSED',
          adminId: session.adminId,
          entity: 'module_trial_request',
          details: { module: 'DIARY', note: 'Called the owner: trial from next month' },
        }),
      ]);
      const own = await withTenant(app, t.tenantId, (tx) =>
        tx.auditLog.findMany({ where: { entity: 'module_trial_request', entityId: fresh.id } }),
      );
      expect(own).toEqual([
        expect.objectContaining({
          actorUserId: null,
          action: 'UPDATE',
          newValues: expect.objectContaining({
            status: 'CLOSED',
            note: 'Called the owner: trial from next month',
            via: 'platform',
            platformAdminId: session.adminId,
          }),
        }),
      ]);
    });
  });
});
