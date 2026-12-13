import { randomUUID } from 'node:crypto';
import type {
  BroadcastPreview,
  BroadcastView,
  DiaryEntryInput,
  DiaryEntrySmsDraft,
} from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diarySchool, type DiarySchool } from './support/diary.js';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';

/**
 * One diary entry as an SMS (diary item 11, DI-3d, HW-14, docs/diary.md): the owner or an admin
 * reads a live entry's section, subject, kind and text to start a broadcast with; teachers,
 * accountants and guardians never do (teachers never send SMS); a withdrawn entry is refused, and
 * another institute's entry is not found. The draft's section is a target the broadcast takes.
 */
describe('diary: an entry as an SMS (DI-3d)', () => {
  let h: Harness;
  let s: DiarySchool;
  let today: string;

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
          body: 'অনুশীলনী ৩.২, ১ থেকে ৫',
          dueOn: null,
          submissionId: randomUUID(),
          baseVersion: null,
          ...over,
        })
        .expect(200)
    ).body as { entry: { id: string } };
  const draft = (id: string, token = s.admin) =>
    http(h).get(`/diary/entries/${id}/sms`).set(bearer(token));

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
    today = testToday(h);
  });
  afterAll(async () => {
    await h?.close();
  });

  it("gives the office a live entry's section, subject, kind and text", async () => {
    const hw = await post({});
    const res = (await draft(hw.entry.id).expect(200)).body as DiaryEntrySmsDraft;
    expect(res).toMatchObject({
      id: hw.entry.id,
      classLevelId: s.class9Id,
      sectionId: s.sectionA,
      section: { id: s.sectionA },
      subject: { id: s.math },
      date: today,
      kind: 'HOMEWORK',
      body: 'অনুশীলনী ৩.২, ১ থেকে ৫',
    });
    // A general classwork note: no subject.
    const note = await post({ subjectId: null, kind: 'CLASSWORK', body: 'কাল পিকনিক' });
    expect((await draft(note.entry.id).expect(200)).body).toMatchObject({
      subject: null,
      kind: 'CLASSWORK',
      body: 'কাল পিকনিক',
    });
  });

  it("the draft's section is a broadcast target: its guardians only", async () => {
    const hw = await post({ subjectId: s.bio, body: 'কোষ বিভাজন পড়ে আসবে' });
    const d = (await draft(hw.entry.id).expect(200)).body as DiaryEntrySmsDraft;
    const reach = async (targets: object[]) => {
      const b = (
        await http(h)
          .post('/broadcasts')
          .set(bearer(s.admin))
          .send({ body: `স্কুল: ${d.body}`, recipients: 'PRIMARY_GUARDIANS', targets })
          .expect(201)
      ).body as BroadcastView;
      return (
        (await http(h).post(`/broadcasts/${b.id}/preview`).set(bearer(s.admin)).expect(200))
          .body as BroadcastPreview
      ).recipients;
    };
    const section = await reach([{ classLevelId: d.classLevelId, sectionId: d.sectionId }]);
    // A's guardian, not B's.
    expect(section).toBeGreaterThanOrEqual(1);
    expect(section).toBeLessThan(await reach([]));
  });

  it('teachers, the accountant and guardians: 403; withdrawn: 409; unknown or malformed: 404/400', async () => {
    const hw = await post({ subjectId: s.eng, body: 'Paragraph: My school' });
    for (const token of [s.classTeacher, s.mathTeacher, s.accountant, s.guardian]) {
      await draft(hw.entry.id, token).expect(403);
    }
    await http(h)
      .post(`/diary/entries/${hw.entry.id}/withdraw`)
      .set(bearer(s.admin))
      .send({ reason: 'ভুল শাখায় দেওয়া হয়েছিল' })
      .expect(200);
    expect((await draft(hw.entry.id).expect(409)).body).toMatchObject({ code: 'ENTRY_WITHDRAWN' });
    await draft(randomUUID()).expect(404);
    await draft('not-a-uuid').expect(400);
  });

  it("another institute's entry: 404; the module off: 403", async () => {
    const hw = await post({ subjectId: s.phy, body: 'অধ্যায় ২ পড়ে আসবে' });
    const other = await diarySchool(h);
    await draft(hw.entry.id, other.admin).expect(404);
    const none = await diarySchool(h, { modules: [] });
    await draft(randomUUID(), none.admin).expect(403);
  });
});
