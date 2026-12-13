import { randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import { addDays, type DiaryEntryInput, type DiaryUnreadCount } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diarySchool, type DiarySchool } from './support/diary.js';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';

/**
 * The guardian's unread diary count (diary item 11, DI-3c, docs/diary.md): entries of the last
 * 7 days their ACTIVE children see and they have not opened, by child and in all; opening a
 * child's diary marks that child's entries read; a post, an edit or a withdrawal shows at once
 * (the cache's versions); GUARDIAN only, their own children only.
 */
describe('diary: the guardian unread count (DI-3c)', () => {
  let h: Harness;
  let s: DiarySchool;
  let sibling: string;
  let today: string;

  const count = async (token = s.guardian) =>
    (await http(h).get('/me/diary/unread-count').set(bearer(token)).expect(200))
      .body as DiaryUnreadCount;
  const post = async (over: Partial<DiaryEntryInput>) =>
    (
      await http(h)
        .put('/diary/entries')
        .set(bearer(s.admin))
        .send({
          sectionId: s.sectionA,
          subjectId: s.math,
          date: today,
          kind: 'HOMEWORK',
          body: 'অনুশীলনী ৩.২',
          dueOn: null,
          submissionId: randomUUID(),
          baseVersion: null,
          ...over,
        })
        .expect(200)
    ).body as { entry: { id: string; version: number } };
  const read = (child: string, token = s.guardian) =>
    http(h).post(`/me/children/${child}/diary/read`).set(bearer(token));

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
    today = testToday(h);
    // The guardian's second child, in B.
    sibling = await withTenant(h.prisma, s.tenantId, async (tx) => {
      const student = await tx.student.create({
        data: { tenantId: s.tenantId, studentCode: `U-${randomUUID().slice(0, 8)}`, nameBn: 'ভাই' },
      });
      await tx.enrolment.create({
        data: {
          tenantId: s.tenantId,
          studentId: student.id,
          academicYearId: s.yearId,
          classLevelId: s.class9Id,
          sectionId: s.sectionB,
          roll: 9,
        },
      });
      const guardian = await tx.guardian.findFirstOrThrow({ where: { phone: s.guardianPhone } });
      await tx.studentGuardian.create({
        data: {
          tenantId: s.tenantId,
          studentId: student.id,
          guardianId: guardian.id,
          relation: 'MOTHER',
          isPrimary: true,
        },
      });
      return student.id;
    });
  });
  afterAll(() => h.close());

  it('GUARDIAN only; nothing unread at first', async () => {
    for (const token of [s.admin, s.classTeacher, s.accountant]) {
      await http(h).get('/me/diary/unread-count').set(bearer(token)).expect(403);
    }
    expect(await count()).toEqual({
      count: 0,
      children: { [s.child]: 0, [sibling]: 0, [s.leftChild]: 0 },
    });
  });

  it('counts what each child sees, shows a post or a withdrawal at once, drops on reading', async () => {
    await post({ subjectId: s.math });
    await post({ subjectId: s.bio }); // optional, not chosen by `child`: not counted
    const general = await post({ subjectId: null, kind: 'CLASSWORK' });
    await post({ sectionId: s.sectionB, subjectId: s.eng });
    // An older day inside the window counts; one outside it does not.
    await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.diaryEntry.createMany({
        data: [-6, -7].map((d) => ({
          tenantId: s.tenantId,
          sectionId: s.sectionA,
          classLevelId: s.class9Id,
          subjectId: s.phy,
          entryDate: new Date(`${addDays(today, d)}T00:00:00Z`),
          kind: 'HOMEWORK' as const,
          body: 'পুরোনো',
          createdById: s.adminUserId,
          updatedById: s.adminUserId,
          lastSubmissionId: randomUUID(),
        })),
      }),
    );
    expect(await count()).toEqual({
      count: 4,
      children: { [s.child]: 3, [sibling]: 1, [s.leftChild]: 0 },
    });
    // Asked again: the same (from the cache).
    expect((await count()).count).toBe(4);
    // A withdrawal shows at once, though the count was cached.
    await http(h)
      .post(`/diary/entries/${general.entry.id}/withdraw`)
      .set(bearer(s.admin))
      .send({ reason: 'ভুল শাখায় দেওয়া হয়েছিল' })
      .expect(200);
    expect(await count()).toMatchObject({ count: 3, children: { [s.child]: 2 } });
    // Opening the child's diary marks its entries read; the sibling's stay unread.
    await read(s.child).expect(204);
    expect(await count()).toEqual({
      count: 1,
      children: { [s.child]: 0, [sibling]: 1, [s.leftChild]: 0 },
    });
    // Twice changes nothing.
    await read(s.child).expect(204);
    // A new post shows at once.
    await post({ subjectId: s.eng });
    expect(await count()).toMatchObject({ count: 2, children: { [s.child]: 1 } });
  });

  it("another guardian's child: 404; the module off: 403", async () => {
    const other = await diarySchool(h);
    await read(other.child).expect(404);
    const none = await diarySchool(h, { modules: [] });
    await http(h).get('/me/diary/unread-count').set(bearer(none.guardian)).expect(403);
  });
});
