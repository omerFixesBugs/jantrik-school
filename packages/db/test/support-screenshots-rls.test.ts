import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findOrCreateUser,
  withContext,
  withPlatformSession,
  withTenant,
  type PrismaClient,
  type StoredFileKind,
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

// Support screenshots (phase 2 item 7b; the owner's decision of 20 Dec 2026: up to 3 a ticket,
// images only, 5 MB each, private storage; Tier C). support_ticket_screenshots binds a
// SUPPORT_SCREENSHOT stored file to an institute message of a ticket: forced RLS in two
// institutes, both directions; append-only; positions 1–3 per ticket (the limit in the database
// too); a kind-bound file key; the message must be the signed person's own INSTITUTE message of
// that ticket. The platform reads a screenshot only through platform_get_support_screenshot,
// which answers only for a file attached to a message of the ticket it names, and audits each
// view; jantrik_platform sees no other stored file (its one policy on stored_files).

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint|duplicate key/i;
const NOT_FOUND = /PLATFORM_NOT_FOUND/;

interface Side {
  tenantId: string;
  userId: string;
  otherUserId: string;
  ticketId: string;
  messageId: string;
}

describe('support screenshots RLS', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let platform: PrismaClient;
  let session: { adminId: string; tokenHash: string };
  let a: Side;
  let b: Side;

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

  /** A stored file of the institute (as the app role in its context), its bytes marked by `fill`. */
  const putFile = (
    side: Pick<Side, 'tenantId' | 'userId'>,
    kind: StoredFileKind = 'SUPPORT_SCREENSHOT',
    fill = 7,
    mime = 'image/png',
  ) =>
    as(side, async (tx) => {
      const bytes = new Uint8Array(64).fill(fill);
      const row = await tx.storedFile.create({
        data: {
          tenantId: side.tenantId,
          kind,
          mime,
          bytes,
          sizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          width: 100,
          height: 80,
        },
        select: { id: true },
      });
      return row.id;
    });

  /** A ticket with one INSTITUTE message by `userId`. */
  const openTicket = (side: Pick<Side, 'tenantId' | 'userId'>, number: number) =>
    as(side, async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: {
          tenantId: side.tenantId,
          number,
          subject: 'The report page is blank',
          category: 'PROBLEM',
          openedById: side.userId,
          lastMessageAt: new Date(),
          lastMessageBy: 'INSTITUTE',
        },
        select: { id: true },
      });
      const message = await tx.supportTicketMessage.create({
        data: {
          tenantId: side.tenantId,
          ticketId: ticket.id,
          author: 'INSTITUTE',
          authorUserId: side.userId,
          body: 'See the screenshot.',
        },
        select: { id: true },
      });
      return { ticketId: ticket.id, messageId: message.id };
    });

  const attach = (
    side: Pick<Side, 'tenantId' | 'userId'>,
    at: { ticketId: string; messageId: string },
    fileId: string,
    position: number,
    tenantId = side.tenantId,
  ) =>
    as(side, (tx) =>
      tx.supportTicketScreenshot.create({
        data: { tenantId, ticketId: at.ticketId, messageId: at.messageId, fileId, position },
        select: { id: true },
      }),
    );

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
    const at = await openTicket({ tenantId, userId: userId! }, 1);
    return { tenantId, userId: userId!, otherUserId: otherUserId!, ...at };
  };

  /** The platform's read of one screenshot (null: the function said not found). */
  const platformRead = (ticketId: string, fileId: string) =>
    asPlatform(async (tx) => {
      const rows = await tx.$queryRaw<{ mime: string; bytes: Uint8Array }[]>`
        SELECT * FROM platform_get_support_screenshot(${ticketId}::uuid, ${fileId}::uuid,
          '127.0.0.1')`;
      return rows[0] ?? null;
    });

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

  describe('the table (forced RLS, both institutes)', () => {
    it("no context sees nothing; each institute sees only its own; another's rows are out of reach", async () => {
      const aFile = await putFile(a);
      const bFile = await putFile(b);
      await attach(a, a, aFile, 1);
      await attach(b, b, bFile, 1);
      expect(await app.supportTicketScreenshot.findMany({ select: { id: true } })).toEqual([]);
      for (const [me, other, otherFile] of [
        [a, b, bFile],
        [b, a, aFile],
      ] as const) {
        await as(me, async (tx) => {
          const rows = await tx.supportTicketScreenshot.findMany({ select: { ticketId: true } });
          expect(rows.map((r) => r.ticketId)).toEqual([me.ticketId]);
        });
        // Not with the other's id, nor onto the other's ticket and message (no such message of
        // mine: the restrictive policy refuses it before the foreign key), nor the other's file.
        await expect(attach(me, other, otherFile, 2, other.tenantId)).rejects.toThrow(RLS);
        await expect(attach(me, other, otherFile, 2)).rejects.toThrow(RLS);
        await expect(attach(me, me, otherFile, 2)).rejects.toThrow(FK);
      }
    });

    it('append-only: the app inserts and reads, never changes or removes one; the platform only reads', async () => {
      // One statement a transaction: a refused one aborts it.
      await expect(
        as(a, (tx) => tx.$executeRaw`UPDATE support_ticket_screenshots SET position = 3`),
      ).rejects.toThrow(DENIED);
      await expect(
        as(a, (tx) => tx.$executeRaw`DELETE FROM support_ticket_screenshots`),
      ).rejects.toThrow(DENIED);
      const [row] = await owner.$queryRaw<
        { app: string[]; platform: string[]; platform_app: boolean }[]
      >`
        SELECT
          ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                WHERE CASE WHEN p = 'DELETE'
                        THEN has_table_privilege('jantrik_app', 'support_ticket_screenshots', p)
                        ELSE has_any_column_privilege('jantrik_app', 'support_ticket_screenshots', p)
                      END)
            AS app,
          ARRAY(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
                WHERE CASE WHEN p = 'DELETE'
                        THEN has_table_privilege('jantrik_platform', 'support_ticket_screenshots', p)
                        ELSE has_any_column_privilege('jantrik_platform', 'support_ticket_screenshots', p)
                      END)
            AS platform,
          has_any_column_privilege('jantrik_platform_app', 'support_ticket_screenshots', 'SELECT')
            AS platform_app`;
      expect(row!.app).toEqual(['SELECT', 'INSERT']);
      expect(row!.platform).toEqual(['SELECT']);
      expect(row!.platform_app).toBe(false);
    });

    it('positions 1–3 once per ticket (a 4th is refused), a SUPPORT_SCREENSHOT file only, each file once', async () => {
      const t = await openTicket(a, 2);
      const second = await as(a, (tx) =>
        tx.supportTicketMessage.create({
          data: {
            tenantId: a.tenantId,
            ticketId: t.ticketId,
            author: 'INSTITUTE',
            authorUserId: a.userId,
            body: 'And another.',
          },
          select: { id: true },
        }),
      );
      const files = [await putFile(a), await putFile(a), await putFile(a), await putFile(a)];
      await attach(a, t, files[0]!, 1);
      await attach(a, { ticketId: t.ticketId, messageId: second.id }, files[1]!, 2);
      await attach(a, t, files[2]!, 3);
      // The ticket's limit holds across its messages, whatever the code does.
      await expect(attach(a, t, files[3]!, 4)).rejects.toThrow(CHECK);
      await expect(attach(a, t, files[3]!, 0)).rejects.toThrow(CHECK);
      await expect(attach(a, t, files[3]!, 2)).rejects.toThrow(UNIQUE);
      // A file is attached once.
      const other = await openTicket(a, 3);
      await expect(attach(a, other, files[0]!, 1)).rejects.toThrow(UNIQUE);
      // Only a SUPPORT_SCREENSHOT: the kind is part of the key and fixed by a CHECK.
      const photo = await putFile(a, 'DIARY_IMAGE', 7, 'image/jpeg');
      await expect(attach(a, other, photo, 1)).rejects.toThrow(FK);
      await expect(
        as(a, (tx) =>
          tx.supportTicketScreenshot.create({
            data: {
              tenantId: a.tenantId,
              ticketId: other.ticketId,
              messageId: other.messageId,
              fileId: photo,
              fileKind: 'DIARY_IMAGE',
              position: 1,
            },
            select: { id: true },
          }),
        ),
      ).rejects.toThrow(CHECK);
      // The message must be one of that ticket's (the restrictive policy, then the foreign key).
      await expect(
        attach(a, { ticketId: other.ticketId, messageId: t.messageId }, files[3]!, 1),
      ).rejects.toThrow(RLS);
      await expect(
        withTenant(
          owner,
          a.tenantId,
          (tx) => tx.$executeRaw`
            INSERT INTO support_ticket_screenshots (id, tenant_id, ticket_id, message_id, position,
                                                    file_id)
            VALUES (gen_random_uuid(), ${a.tenantId}::uuid, ${other.ticketId}::uuid,
                    ${t.messageId}::uuid, 1, ${files[3]!}::uuid)`,
        ),
      ).rejects.toThrow(FK);
      // A file in use is kept.
      await expect(
        as(a, (tx) => tx.storedFile.delete({ where: { id: files[0]! }, select: { id: true } })),
      ).rejects.toThrow(FK);
    });

    it("only on the signed person's own institute message (restrictive), never on Jantrik's", async () => {
      const t = await openTicket(a, 4);
      const file = await putFile(a);
      // A colleague cannot add to someone else's message.
      await expect(
        attach({ tenantId: a.tenantId, userId: a.otherUserId }, t, file, 1),
      ).rejects.toThrow(RLS);
      const shown = await as(a, (tx) =>
        tx.supportTicket.findUniqueOrThrow({
          where: { id: t.ticketId },
          select: { updatedAt: true },
        }),
      );
      const jantrik = await asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT platform_reply_support_ticket(${t.ticketId}::uuid, 'Which page?', 'WAITING',
            ${shown.updatedAt}::timestamptz, '127.0.0.1')::text AS id`;
        return row!.id;
      });
      await expect(
        attach(a, { ticketId: t.ticketId, messageId: jantrik }, file, 1),
      ).rejects.toThrow(RLS);
      await attach(a, t, file, 1);
    });
  });

  describe('stored_files for the platform', () => {
    it('jantrik_platform sees a SUPPORT_SCREENSHOT file attached to a ticket, never any other file', async () => {
      const t = await openTicket(b, 2);
      const attached = await putFile(b);
      await attach(b, t, attached, 1);
      const loose = await putFile(b); // a screenshot nothing points at
      const photo = await putFile(b, 'STUDENT_PHOTO', 7, 'image/jpeg');
      const seen = await asPlatformOwner(
        (tx) =>
          tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM stored_files WHERE id IN (${attached}::uuid, ${loose}::uuid, ${photo}::uuid)`,
      );
      expect(seen.map((r) => r.id)).toEqual([attached]);
      // By column: what the function needs, never the hash, the size or who stored it.
      const [cols] = await owner.$queryRaw<{ allowed: string[] }[]>`
        SELECT ARRAY(SELECT attname::text FROM pg_attribute
                     WHERE attrelid = 'stored_files'::regclass AND attnum > 0 AND NOT attisdropped
                       AND has_column_privilege('jantrik_platform', 'stored_files', attname, 'SELECT')
                     ORDER BY 1) AS allowed`;
      expect(cols!.allowed).toEqual(['bytes', 'id', 'kind', 'mime', 'tenant_id']);
      const [writes] = await owner.$queryRaw<{ any: boolean }[]>`
        SELECT has_any_column_privilege('jantrik_platform', 'stored_files', 'INSERT')
            OR has_any_column_privilege('jantrik_platform', 'stored_files', 'UPDATE')
            OR has_table_privilege('jantrik_platform', 'stored_files', 'DELETE') AS any`;
      expect(writes!.any).toBe(false);
      // Its one policy there.
      const policies = await owner.$queryRaw<{ name: string; roles: string[]; cmd: string }[]>`
        SELECT polname::text AS name,
               ARRAY(SELECT rolname::text FROM pg_roles WHERE oid = ANY(polroles)) AS roles,
               polcmd::text AS cmd
        FROM pg_policy WHERE polrelid = 'stored_files'::regclass
          AND 'jantrik_platform'::regrole = ANY(polroles)`;
      expect(policies).toEqual([
        { name: 'platform_support_screenshot', roles: ['jantrik_platform'], cmd: 'r' },
      ]);
    });
  });

  describe('platform_get_support_screenshot', () => {
    it('returns a file attached to a message of that ticket, and audits the view; any other file is not found', async () => {
      const t = await openTicket(a, 5);
      const file = await putFile(a, 'SUPPORT_SCREENSHOT', 9, 'image/jpeg');
      await attach(a, t, file, 1);
      const got = await platformRead(t.ticketId, file);
      expect(got!.mime).toBe('image/jpeg');
      expect([...got!.bytes]).toEqual(new Array(64).fill(9));
      const logs = await owner.platformAuditLog.findMany({
        where: { targetTenantId: a.tenantId, action: 'SUPPORT_SCREENSHOT_VIEW', entityId: file },
      });
      expect(logs).toEqual([
        expect.objectContaining({
          adminId: session.adminId,
          actor: 'ADMIN',
          entity: 'support_screenshot',
          ip: '127.0.0.1',
          details: expect.objectContaining({ ticketId: t.ticketId, number: 5 }),
        }),
      ]);

      // Another ticket's file (the same institute), the right file under another ticket,
      // another institute's file, a file of another kind, an unknown id: not found, no entry.
      const other = await openTicket(a, 6);
      const otherFile = await putFile(a);
      await attach(a, other, otherFile, 1);
      const bTicket = await openTicket(b, 3);
      const bFile = await putFile(b);
      await attach(b, bTicket, bFile, 1);
      const photo = await putFile(a, 'STUDENT_PHOTO', 7, 'image/jpeg');
      const loose = await putFile(a);
      for (const [ticketId, fileId] of [
        [t.ticketId, otherFile],
        [other.ticketId, file],
        [t.ticketId, bFile],
        [bTicket.ticketId, file],
        [t.ticketId, photo],
        [t.ticketId, loose],
        [t.ticketId, randomUUID()],
        [randomUUID(), file],
      ] as const) {
        await expect(platformRead(ticketId, fileId)).rejects.toThrow(NOT_FOUND);
      }
      expect(
        await owner.platformAuditLog.count({
          where: {
            action: 'SUPPORT_SCREENSHOT_VIEW',
            targetTenantId: { in: [a.tenantId, b.tenantId] },
          },
        }),
      ).toBe(1);
    });

    it('needs a platform session; only jantrik_platform_app may run it', async () => {
      await expect(
        platform.$queryRawUnsafe(
          `SELECT * FROM platform_get_support_screenshot('${a.ticketId}', '${randomUUID()}', NULL)`,
        ),
      ).rejects.toThrow(/platform session required/);
      await expect(
        as(a, (tx) =>
          tx.$queryRawUnsafe(
            `SELECT * FROM platform_get_support_screenshot('${a.ticketId}', '${randomUUID()}', NULL)`,
          ),
        ),
      ).rejects.toThrow(DENIED);
    });

    it("platform_get_support_ticket lists each message's screenshots (ids, in order), nothing of the files", async () => {
      const t = await openTicket(b, 4);
      const first = await putFile(b);
      const second = await putFile(b);
      await attach(b, t, second, 2);
      await attach(b, t, first, 1);
      const v = await asPlatform(async (tx) => {
        const [row] = await tx.$queryRaw<
          { v: { messages: { author: string; screenshots: { id: string }[] }[] } }[]
        >`SELECT platform_get_support_ticket(${t.ticketId}::uuid) AS v`;
        return row!.v;
      });
      expect(v.messages).toEqual([
        expect.objectContaining({
          author: 'INSTITUTE',
          screenshots: [{ id: first }, { id: second }],
        }),
      ]);
    });
  });
});
