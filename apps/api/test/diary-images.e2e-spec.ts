import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withTenant } from '@jantrik/db';
import {
  addDays,
  type ChildDiary,
  type DiaryEntryInput,
  type DiaryEntryResponse,
  type DiaryEntryView,
  type DiaryImageCopyResponse,
} from '@jantrik/shared';
import sharp from 'sharp';
import { bearer, createHarness, http, testToday, type Harness } from './support/harness.js';
import { diarySchool, type DiarySchool } from './support/diary.js';

// The institute's file total is 1 MB here (the diary's share: 512 KB), before the app reads it.
vi.hoisted(() => {
  process.env['FILE_STORAGE_PER_TENANT_MB'] = '1';
});

// Photos on diary entries (diary item 11, DI-1, docs/diary.md → Photos): the entry's writers add,
// replace and remove at most 3 (HW-8) under the text's rules; the section's readers and the
// guardian of a child who sees the entry read them (404 otherwise); "also post to" copies them on
// the server; the diary's share of the file total (HW-10).

describe('diary photos', () => {
  let h: Harness;
  let s: DiarySchool;
  let today: string;

  beforeAll(async () => {
    h = await createHarness();
    s = await diarySchool(h);
    today = testToday(h);
  });

  afterAll(async () => {
    await h.close();
  });

  const jpeg = (background: string, w = 640, hgt = 480) =>
    sharp({ create: { width: w, height: hgt, channels: 3, background } })
      .jpeg()
      .toBuffer();
  /** A photo of noise: it stays large after re-encoding. */
  const noisy = (w: number, hgt: number) =>
    sharp(randomBytes(w * hgt * 3), { raw: { width: w, height: hgt, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
  const entry = (over: Partial<DiaryEntryInput> = {}): DiaryEntryInput => ({
    sectionId: s.sectionA,
    subjectId: s.math,
    date: today,
    kind: 'HOMEWORK',
    body: 'বোর্ডের ছবি দেখে অনুশীলনী করো',
    dueOn: null,
    submissionId: randomUUID(),
    baseVersion: null,
    ...over,
  });
  const save = async (token: string, body: DiaryEntryInput) =>
    (
      (await http(h).put('/diary/entries').set(bearer(token)).send(body).expect(200))
        .body as DiaryEntryResponse
    ).entry;
  const put = (token: string, id: string, position: number | string, file: Buffer) =>
    http(h)
      .put(`/diary/entries/${id}/images/${position}`)
      .set(bearer(token))
      .attach('file', file, { filename: 'board.jpg', contentType: 'image/jpeg' });
  const remove = (token: string, id: string, position: number) =>
    http(h).delete(`/diary/entries/${id}/images/${position}`).set(bearer(token));
  const copy = (token: string, id: string, entryIds: string[]) =>
    http(h).post(`/diary/entries/${id}/images/copy`).set(bearer(token)).send({ entryIds });
  const files = () =>
    withTenant(h.prisma, s.tenantId, (tx) =>
      tx.storedFile.findMany({
        where: { kind: 'DIARY_IMAGE' },
        select: { id: true, sha256: true },
      }),
    );
  const code = (res: { status: number; body: { code?: string } }) => [res.status, res.body.code];

  it('its writers add up to 3, replace one (its old file deleted) and remove one; the same photo again changes nothing', async () => {
    const e = await save(s.mathTeacher, entry());
    const first = (await put(s.mathTeacher, e.id, 1, await jpeg('#c33')).expect(200))
      .body as DiaryEntryResponse;
    expect(first.replayed).toBe(false);
    expect(first.entry.images).toEqual([
      { position: 1, id: expect.any(String), width: 640, height: 480 },
    ]);
    const again = (await put(s.mathTeacher, e.id, 1, await jpeg('#c33')).expect(200))
      .body as DiaryEntryResponse;
    expect(again.replayed).toBe(true);
    expect(again.entry.images[0]!.id).toBe(first.entry.images[0]!.id);

    // The section teacher writes every subject of the section, so its photos too.
    await put(s.classTeacher, e.id, 2, await jpeg('#3c3')).expect(200);
    const three = (await put(s.mathTeacher, e.id, 3, await jpeg('#33c')).expect(200))
      .body as DiaryEntryResponse;
    expect(three.entry.images.map((x) => x.position)).toEqual([1, 2, 3]);
    expect(code(await put(s.mathTeacher, e.id, 4, await jpeg('#999')))).toEqual([404, 'NOT_FOUND']);
    expect(code(await put(s.mathTeacher, e.id, 0, await jpeg('#999')))).toEqual([404, 'NOT_FOUND']);

    const before = await files();
    const replaced = (await put(s.mathTeacher, e.id, 1, await jpeg('#cc3')).expect(200))
      .body as DiaryEntryResponse;
    const now = await files();
    expect(now).toHaveLength(before.length);
    expect(now.map((f) => f.id)).not.toContain(first.entry.images[0]!.id);
    expect(replaced.entry.images[0]!.id).not.toBe(first.entry.images[0]!.id);

    const removed = (await remove(s.mathTeacher, e.id, 2).expect(200)).body as DiaryEntryResponse;
    expect(removed.entry.images.map((x) => x.position)).toEqual([1, 3]);
    expect(await files()).toHaveLength(before.length - 1);
    expect(
      ((await remove(s.mathTeacher, e.id, 2).expect(200)).body as DiaryEntryResponse).replayed,
    ).toBe(true);

    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'diary_entry', entityId: e.id },
        orderBy: { createdAt: 'asc' },
      }),
    );
    // The create, three adds, the replacement and the removal (no entry for the repeats).
    expect(audits).toHaveLength(6);
    expect(audits[1]!.newValues).toMatchObject({ image: { position: 1 } });

    // `expect`: an add never replaces another writer's photo, a remove never hits a changed one
    // (409 with the entry as it is now); the same photo again is still a repeat.
    const taken = await put(s.mathTeacher, e.id, '1?expect=empty', await jpeg('#c99'));
    expect(code(taken)).toEqual([409, 'POSITION_TAKEN']);
    expect((taken.body as { entry: DiaryEntryView }).entry.images.map((x) => x.position)).toEqual([
      1, 3,
    ]);
    const repeat = (
      await put(s.mathTeacher, e.id, '1?expect=empty', await jpeg('#cc3')).expect(200)
    ).body as DiaryEntryResponse;
    expect(repeat.replayed).toBe(true);
    await put(s.mathTeacher, e.id, '2?expect=empty', await jpeg('#3cc')).expect(200);
    const third = repeat.entry.images.find((x) => x.position === 3)!;
    expect(
      code(
        await http(h)
          .delete(`/diary/entries/${e.id}/images/3?expect=${randomUUID()}`)
          .set(bearer(s.mathTeacher)),
      ),
    ).toEqual([409, 'POSITION_TAKEN']);
    await http(h)
      .delete(`/diary/entries/${e.id}/images/3?expect=nope`)
      .set(bearer(s.mathTeacher))
      .expect(400);
    await http(h)
      .delete(`/diary/entries/${e.id}/images/3?expect=${third.id.toUpperCase()}`)
      .set(bearer(s.mathTeacher))
      .expect(200);
  });

  it('refuses others, a file that is not a photo, and a new photo on a withdrawn entry (which keeps its photos)', async () => {
    const e = await save(s.classTeacher, entry({ subjectId: s.eng }));
    // Class 9 B's teacher writes nothing in A; an accountant and a guardian are not diary staff.
    expect(code(await put(s.otherTeacher, e.id, 1, await jpeg('#c33')))).toEqual([
      403,
      'NOT_ASSIGNED',
    ]);
    await put(s.accountant, e.id, 1, await jpeg('#c33')).expect(403);
    await put(s.guardian, e.id, 1, await jpeg('#c33')).expect(403);
    const pdf = Buffer.from('%PDF-1.7 1 0 obj << /Type /Catalog >> endobj %%EOF', 'latin1');
    expect((await put(s.classTeacher, e.id, 1, pdf)).body.code).toBe('IMAGE_INVALID');
    await put(s.classTeacher, e.id, 1, await jpeg('#c33')).expect(200);
    await put(s.classTeacher, randomUUID(), 1, await jpeg('#c33')).expect(404);

    await http(h)
      .post(`/diary/entries/${e.id}/withdraw`)
      .set(bearer(s.classTeacher))
      .send({ reason: 'ভুল বিষয়ে দেওয়া' })
      .expect(200);
    expect(code(await put(s.classTeacher, e.id, 2, await jpeg('#3c3')))).toEqual([
      409,
      'ENTRY_WITHDRAWN',
    ]);
    const staff = await http(h)
      .get('/diary/day')
      .query({ sectionId: s.sectionA })
      .set(bearer(s.classTeacher))
      .expect(200);
    const withdrawn = (staff.body as { entries: { id: string; images: unknown[] }[] }).entries.find(
      (x) => x.id === e.id,
    );
    expect(withdrawn?.images).toHaveLength(1);
    // Removing works on a withdrawn entry.
    await remove(s.classTeacher, e.id, 1).expect(200);
  });

  it("reads: the section's readers and the guardian of a child who sees it, with an ETag; others 403 or 404", async () => {
    const e = await save(s.mathTeacher, entry({ kind: 'CLASSWORK' }));
    const added = (await put(s.mathTeacher, e.id, 1, await jpeg('#c33')).expect(200))
      .body as DiaryEntryResponse;
    const staff = await http(h)
      .get(`/diary/entries/${e.id}/images/1`)
      .set(bearer(s.classTeacher))
      .expect(200);
    expect(staff.headers['content-type']).toBe('image/jpeg');
    expect(staff.headers['cache-control']).toBe('private, no-cache');
    const etag = staff.headers['etag'] as string;
    expect(etag).toBe(
      `"${createHash('sha256')
        .update(staff.body as Buffer)
        .digest('hex')}"`,
    );
    await http(h)
      .get(`/diary/entries/${e.id}/images/1`)
      .set(bearer(s.admin))
      .set('If-None-Match', etag)
      .expect(304);
    await http(h).get(`/diary/entries/${e.id}/images/2`).set(bearer(s.admin)).expect(404);
    await http(h).get(`/diary/entries/${e.id}/images/1`).set(bearer(s.otherTeacher)).expect(403);

    const guardian = (path: string) => http(h).get(path).set(bearer(s.guardian));
    const mine = `/me/children/${s.child}/diary/${e.id}/images/1`;
    expect((await guardian(mine).expect(200)).headers['etag']).toBe(etag);
    const view = (await guardian(`/me/children/${s.child}/diary`).expect(200)).body as ChildDiary;
    const shown = view.days.flatMap((d) => d.entries).find((x) => x.id === e.id);
    expect(shown?.images).toEqual(added.entry.images);
    // Not their child; their child who left; a child of section B.
    await guardian(`/me/children/${s.otherChild}/diary/${e.id}/images/1`).expect(404);
    await guardian(`/me/children/${s.leftChild}/diary/${e.id}/images/1`).expect(404);
    await http(h)
      .get(`/me/children/${s.child}/diary/${e.id}/images/1`)
      .set(bearer(s.classTeacher))
      .expect(403);
    await http(h)
      .post(`/diary/entries/${e.id}/withdraw`)
      .set(bearer(s.mathTeacher))
      .send({ reason: 'ভুল দিনে দেওয়া' })
      .expect(200);
    await guardian(mine).expect(404);
  });

  it('"also post to": the photos are copied to the other sections\' entries, each its own file', async () => {
    // Yesterday: today's homework and classwork of A's Mathematics are taken by the tests above.
    const date = addDays(today, -1);
    const a = await save(s.mathTeacher, entry({ sectionId: s.sectionA, date, body: 'কপি ক' }));
    const b = await save(s.mathTeacher, entry({ sectionId: s.sectionB, date, body: 'কপি ক' }));
    await put(s.mathTeacher, a.id, 1, await jpeg('#a5a')).expect(200);
    await put(s.mathTeacher, a.id, 3, await jpeg('#5aa')).expect(200);
    const copied = (await copy(s.mathTeacher, a.id, [b.id]).expect(200))
      .body as DiaryImageCopyResponse;
    const [bView] = copied.entries;
    expect(bView!.images.map((x) => x.position)).toEqual([1, 3]);
    const [copyAudit] = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { entity: 'diary_entry', entityId: b.id, action: 'UPDATE' },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(copyAudit!.newValues).toEqual({
      imagesCopiedFrom: a.id,
      images: bView!.images.map((x) => ({
        position: x.position,
        oldFileId: null,
        newFileId: x.id,
      })),
    });
    const aView = (
      (
        await http(h)
          .get('/diary/day')
          .query({ sectionId: s.sectionA, date })
          .set(bearer(s.mathTeacher))
      ).body as { entries: { id: string; images: { id: string }[] }[] }
    ).entries.find((x) => x.id === a.id)!;
    expect(bView!.images.map((x) => x.id)).not.toEqual(aView.images.map((x) => x.id));
    const shas = new Map((await files()).map((f) => [f.id, f.sha256]));
    expect(bView!.images.map((x) => shas.get(x.id))).toEqual(
      aView.images.map((x) => shas.get(x.id)),
    );

    // Again: nothing changes. After a removal in A, a copy removes it in B too; B's own removal
    // never touches A.
    const twice = (await copy(s.mathTeacher, a.id, [b.id]).expect(200))
      .body as DiaryImageCopyResponse;
    expect(twice.entries[0]!.images.map((x) => x.id)).toEqual(bView!.images.map((x) => x.id));
    await remove(s.mathTeacher, a.id, 3).expect(200);
    const mirrored = (await copy(s.mathTeacher, a.id, [b.id]).expect(200))
      .body as DiaryImageCopyResponse;
    expect(mirrored.entries[0]!.images.map((x) => x.position)).toEqual([1]);
    await remove(s.mathTeacher, b.id, 1).expect(200);
    const aAfter = (await put(s.mathTeacher, a.id, 1, await jpeg('#a5a')).expect(200))
      .body as DiaryEntryResponse;
    expect(aAfter.replayed).toBe(true);

    // Not a copy: the same section, another subject, itself; not theirs to write: 403.
    const eng = await save(
      s.admin,
      entry({ sectionId: s.sectionB, subjectId: s.eng, date, body: 'ইংরেজি' }),
    );
    expect(code(await copy(s.admin, a.id, [eng.id]))).toEqual([422, 'NOT_A_COPY']);
    expect(code(await copy(s.mathTeacher, a.id, [a.id]))).toEqual([422, 'NOT_A_COPY']);
    expect(code(await copy(s.classTeacher, a.id, [b.id]))).toEqual([403, 'NOT_ASSIGNED']);
    await copy(s.mathTeacher, a.id, [randomUUID()]).expect(404);
    await copy(s.mathTeacher, a.id, []).expect(400);

    // B's text written differently: no longer a copy, and its own photos stay.
    const bOwn = await save(
      s.mathTeacher,
      entry({ sectionId: s.sectionB, date, body: 'খ শাখার নিজের লেখা', baseVersion: b.version }),
    );
    await put(s.mathTeacher, bOwn.id, 2, await jpeg('#a5f')).expect(200);
    expect(code(await copy(s.mathTeacher, a.id, [b.id]))).toEqual([422, 'NOT_A_COPY']);
  });

  it("the diary's share: past half the institute's file total, 413 DIARY_STORAGE_FULL", async () => {
    const e = await save(s.admin, entry({ subjectId: s.phy, body: 'ভাগের পরীক্ষা' }));
    // Diary photos already near the share (512 KB): two files of 250 KB, on no entry.
    await withTenant(h.prisma, s.tenantId, async (tx) => {
      for (let i = 0; i < 2; i++) {
        const bytes = Buffer.alloc(256_000, i + 1);
        await tx.storedFile.create({
          data: {
            tenantId: s.tenantId,
            kind: 'DIARY_IMAGE',
            mime: 'image/jpeg',
            bytes: new Uint8Array(bytes),
            sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            width: 1600,
            height: 1200,
          },
          select: { id: true },
        });
      }
    });
    const used = (await files()).length;
    const full = await put(s.admin, e.id, 1, await noisy(400, 300));
    expect(code(full)).toEqual([413, 'DIARY_STORAGE_FULL']);
    expect(full.body).toMatchObject({ capBytes: 512 * 1024 });
    expect(await files()).toHaveLength(used);
  });
});
