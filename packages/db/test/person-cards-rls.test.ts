import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOrCreateUser, withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant, randomPhone } from './helpers.js';

// Phase 2 item 9b-1, RFID cards (docs/plans/phase2.md → P2-9.2): forced RLS on person_cards in two
// institutes; the composite keys to students and staff_profiles stay inside the institute; the
// grants (never deleted; only the ending columns change); the CHECKs; one active holder per number
// per institute (another institute may use the same number); the settings' kiosk columns. Runs as
// jantrik_app.

const DENIED = /permission denied/i;
const RLS = /row-level security/i;
const CHECK = /check constraint/i;
const FK = /foreign key/i;
const UNIQUE = /Unique constraint/i;

interface Side {
  tenantId: string;
  userId: string;
  studentId: string;
  /** A staff member's user id (with a profile). */
  staffUserId: string;
}

let numbers = 1000;
/** A fresh card number (digits, no leading zero). */
const nextNo = () => String(++numbers * 1000 + Math.floor(Math.random() * 1000));

describe('person cards RLS', () => {
  let app: PrismaClient;
  let a: Side;
  let b: Side;

  /** An institute with an admin, a student and a staff member with a profile. */
  const side = async (): Promise<Side> => {
    const tenantId = (await createTenant(app)).id;
    return withTenant(app, tenantId, async (tx) => {
      const userId = await findOrCreateUser(tx, randomPhone(), 'Office');
      await tx.membership.create({ data: { tenantId, userId, role: 'ADMIN' } });
      const student = await tx.student.create({
        data: { tenantId, studentCode: `S-${randomUUID().slice(0, 8)}`, nameEn: 'Student' },
      });
      const staffUserId = await findOrCreateUser(tx, randomPhone(), 'Staff');
      await tx.membership.create({ data: { tenantId, userId: staffUserId, role: 'TEACHER' } });
      await tx.staffProfile.create({
        data: { tenantId, userId: staffUserId, name: 'Staff', phone: randomPhone() },
      });
      return { tenantId, userId, studentId: student.id, staffUserId };
    });
  };

  const cardData = (s: Side, over: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    studentId: s.studentId,
    cardNo: nextNo(),
    createdById: s.userId,
    ...over,
  });
  const add = (s: Side, over: Record<string, unknown> = {}) =>
    withTenant(app, s.tenantId, (tx) => tx.personCard.create({ data: cardData(s, over) }));
  const ended = (s: Side) => ({
    endedAt: new Date(),
    endedById: s.userId,
    endReason: 'LOST' as const,
  });

  beforeAll(async () => {
    app = appClient();
    a = await side();
    b = await side();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; B sees, changes and writes none of A's cards", async () => {
    const card = await add(a);
    expect(await app.personCard.findMany()).toEqual([]);
    await withTenant(app, b.tenantId, async (tx) => {
      expect(await tx.personCard.findMany({ where: { id: card.id } })).toEqual([]);
      expect(await tx.personCard.count({ where: { cardNo: card.cardNo } })).toBe(0);
      expect(
        (await tx.personCard.updateMany({ where: { id: card.id }, data: ended(b) })).count,
      ).toBe(0);
    });
    await expect(
      withTenant(app, b.tenantId, (tx) =>
        tx.personCard.create({ data: cardData(a, { createdById: b.userId }) }),
      ),
    ).rejects.toThrow(RLS);
    // A still has its card, active.
    const still = await withTenant(app, a.tenantId, (tx) =>
      tx.personCard.findUniqueOrThrow({ where: { id: card.id } }),
    );
    expect(still.endedAt).toBeNull();
  });

  it("B's cards cannot point at A's student or A's staff member", async () => {
    await expect(add(b, { studentId: a.studentId })).rejects.toThrow(FK);
    await expect(add(b, { studentId: null, staffUserId: a.staffUserId })).rejects.toThrow(FK);
    // A user who is staff elsewhere but has no profile here is no holder either.
    await expect(add(b, { studentId: null, staffUserId: b.userId })).rejects.toThrow(FK);
    // Their own people are fine.
    await add(b, { studentId: null, staffUserId: b.staffUserId });
  });

  it('nothing is deleted; only the ending columns and updated_at change', async () => {
    const card = await add(a, { note: 'নীল কার্ড' });
    const t = a.tenantId;
    await expect(
      withTenant(app, t, (tx) => tx.personCard.delete({ where: { id: card.id } })),
    ).rejects.toThrow(DENIED);
    for (const data of [
      { cardNo: nextNo() },
      { note: 'অন্য' },
      { studentId: null, staffUserId: a.staffUserId },
      { createdById: b.userId },
      { createdAt: new Date() },
    ]) {
      await expect(
        withTenant(app, t, (tx) => tx.personCard.update({ where: { id: card.id }, data })),
        JSON.stringify(data),
      ).rejects.toThrow(DENIED);
    }
    const done = await withTenant(app, t, (tx) =>
      tx.personCard.update({ where: { id: card.id }, data: ended(a) }),
    );
    expect(done.endReason).toBe('LOST');
    expect(done.updatedAt.getTime()).toBeGreaterThanOrEqual(card.updatedAt.getTime());
  });

  it('one holder, a normalised number, a plain note, and the ending all or none', async () => {
    await expect(add(a, { studentId: null })).rejects.toThrow(/person_cards_one_holder/);
    await expect(add(a, { staffUserId: a.staffUserId })).rejects.toThrow(/person_cards_one_holder/);
    for (const cardNo of ['12', '0123', '12a45', '1'.repeat(21), ' 12345', '১২৩৪৫', '']) {
      await expect(add(a, { cardNo }), cardNo).rejects.toThrow(/person_cards_card_no/);
    }
    await add(a, { cardNo: '1'.repeat(20) });
    for (const note of [
      '',
      '   ',
      ' padded',
      'two\nlines',
      'tab\there',
      'x'.repeat(201),
      '\u202Eevil',
    ]) {
      await expect(add(a, { note }), JSON.stringify(note)).rejects.toThrow(/person_cards_note/);
    }
    await add(a, { note: 'x'.repeat(200) });
    for (const data of [
      { endedAt: new Date() },
      { endedAt: new Date(), endedById: a.userId },
      { endedAt: new Date(), endReason: 'LOST' },
      { endedById: a.userId, endReason: 'LOST' },
    ]) {
      await expect(add(a, data), JSON.stringify(Object.keys(data))).rejects.toThrow(
        /person_cards_ended/,
      );
    }
    // Every message is a CHECK's.
    await expect(add(a, { cardNo: '1' })).rejects.toThrow(CHECK);
  });

  it('a number has one active holder per institute; ended cards and other institutes do not count', async () => {
    const no = nextNo();
    const first = await add(a, { cardNo: no });
    // Not for another student of A, nor for A's staff member, nor for the same student again.
    const other = await withTenant(app, a.tenantId, (tx) =>
      tx.student.create({
        data: {
          tenantId: a.tenantId,
          studentCode: `S-${randomUUID().slice(0, 8)}`,
          nameEn: 'Other',
        },
      }),
    );
    await expect(add(a, { cardNo: no, studentId: other.id })).rejects.toThrow(UNIQUE);
    await expect(
      add(a, { cardNo: no, studentId: null, staffUserId: a.staffUserId }),
    ).rejects.toThrow(UNIQUE);
    await expect(add(a, { cardNo: no })).rejects.toThrow(UNIQUE);
    // Another institute may use the same number.
    await add(b, { cardNo: no });
    // Once ended, the number is free here; the ended row stays.
    await withTenant(app, a.tenantId, (tx) =>
      tx.personCard.update({ where: { id: first.id }, data: ended(a) }),
    );
    await add(a, { cardNo: no, studentId: other.id });
    const rows = await withTenant(app, a.tenantId, (tx) =>
      tx.personCard.findMany({ where: { cardNo: no }, orderBy: { createdAt: 'asc' } }),
    );
    expect(rows.map((r) => [r.studentId, r.endReason])).toEqual([
      [a.studentId, 'LOST'],
      [other.id, null],
    ]);
    // Ending a second card of the number is fine too (the index is on active cards only).
    await withTenant(app, a.tenantId, (tx) =>
      tx.personCard.update({ where: { id: rows[1]!.id }, data: ended(a) }),
    );
  });

  it('the kiosk settings: defaults and the repeat range', async () => {
    const t = a.tenantId;
    const row = await withTenant(app, t, (tx) =>
      tx.attendanceSettings.upsert({
        where: { tenantId: t },
        create: { tenantId: t },
        update: {},
      }),
    );
    expect(row.kioskRepeatMinutes).toBe(5);
    expect(row.kioskOutFrom.toISOString().slice(11, 16)).toBe('12:00');
    expect(row.kioskCardFormat).toBe('DECIMAL');
    for (const kioskRepeatMinutes of [0, 61]) {
      await expect(
        withTenant(app, t, (tx) =>
          tx.attendanceSettings.update({ where: { tenantId: t }, data: { kioskRepeatMinutes } }),
        ),
      ).rejects.toThrow(/attendance_settings_kiosk_repeat_range/);
    }
    const saved = await withTenant(app, t, (tx) =>
      tx.attendanceSettings.update({
        where: { tenantId: t },
        data: { kioskRepeatMinutes: 60, kioskCardFormat: 'HEX' },
      }),
    );
    expect([saved.kioskRepeatMinutes, saved.kioskCardFormat]).toEqual([60, 'HEX']);
  });
});
