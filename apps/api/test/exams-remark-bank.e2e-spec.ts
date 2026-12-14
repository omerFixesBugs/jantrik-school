import { withTenant, type TenantTx } from '@jantrik/db';
import { DEFAULT_REMARK_SNIPPETS, type RemarkBank } from '@jantrik/shared';
import { examsSchool, type ExamsSchool } from './support/exams.js';
import {
  addMember,
  bearer,
  createHarness,
  createTenant,
  http,
  otpLogin,
  type Harness,
} from './support/harness.js';
import { ownerClient } from './support/platform.js';

// Workload item 10a: the report card comment bank. The first read adds the defaults once; the
// office adds, edits, turns off and reorders (CB-1); teachers only read; another institute has
// its own bank.

describe('exams: the report card comment bank (workload item 10a)', () => {
  let h: Harness;
  let s: ExamsSchool;

  const bank = async (token = s.tokens.teacher) =>
    (await http(h).get('/exams/remark-snippets').set(bearer(token)).expect(200)).body as RemarkBank;
  const of = (b: RemarkBank, language: 'bn' | 'en') =>
    b.snippets.filter((x) => x.language === language);
  const refused = async (res: Promise<{ body: unknown }>, code: string) =>
    expect(((await res).body as { code?: string }).code).toBe(code);

  beforeAll(async () => {
    h = await createHarness();
    s = await examsSchool(h);
  });
  afterAll(() => h.close());

  it('the first read adds ten defaults per language, once; staff who write remarks read it', async () => {
    const first = await bank();
    expect(of(first, 'bn').map((x) => x.text)).toEqual([...DEFAULT_REMARK_SNIPPETS.bn]);
    expect(of(first, 'en').map((x) => x.text)).toEqual([...DEFAULT_REMARK_SNIPPETS.en]);
    expect(first.snippets.every((x) => x.isActive)).toBe(true);
    expect((await bank(s.tokens.admin)).snippets.map((x) => x.id)).toEqual(
      first.snippets.map((x) => x.id),
    );
    const audits = await withTenant(h.prisma, s.tenantId, (tx) =>
      tx.auditLog.findMany({ where: { entity: 'exam_remark_snippet' } }),
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]!.newValues).toMatchObject({ defaults: 20 });
    await http(h).get('/exams/remark-snippets').set(bearer(s.tokens.accountant)).expect(403);
    await http(h).get('/exams/remark-snippets').set(bearer(s.tokens.guardian)).expect(403);
  });

  it('the office adds, edits and turns off; teachers cannot; text is checked', async () => {
    const add = (body: Record<string, unknown>, token = s.tokens.admin) =>
      http(h).post('/exams/remark-snippets').set(bearer(token)).send(body);
    await add({ language: 'bn', text: 'বিজ্ঞানে আগ্রহী।' }, s.tokens.teacher).expect(403);
    const added = (await add({ language: 'bn', text: '  বিজ্ঞানে আগ্রহী।  ' }).expect(201))
      .body as RemarkBank;
    const last = of(added, 'bn').at(-1)!;
    expect(last).toMatchObject({ text: 'বিজ্ঞানে আগ্রহী।', sortOrder: 10, isActive: true });
    await refused(add({ language: 'bn', text: 'বিজ্ঞানে আগ্রহী।' }).expect(409), 'DUPLICATE');
    // The same words in the other language's list are another comment.
    await add({ language: 'en', text: 'বিজ্ঞানে আগ্রহী।' }).expect(201);
    await add({ language: 'bn', text: `a${String.fromCharCode(0x202e)}b` }).expect(400);
    await add({ language: 'bn', text: 'x'.repeat(201) }).expect(400);
    await add({ language: 'ar', text: 'x' }).expect(400);

    const patch = (id: string, body: Record<string, unknown>, token = s.tokens.admin) =>
      http(h).patch(`/exams/remark-snippets/${id}`).set(bearer(token)).send(body);
    await patch(last.id, { isActive: false }, s.tokens.teacher).expect(403);
    const edited = (
      await patch(last.id, { text: 'বিজ্ঞানে খুব আগ্রহী।', isActive: false }).expect(200)
    ).body as RemarkBank;
    expect(edited.snippets.find((x) => x.id === last.id)).toMatchObject({
      text: 'বিজ্ঞানে খুব আগ্রহী।',
      isActive: false,
    });
    await refused(patch(last.id, { text: DEFAULT_REMARK_SNIPPETS.bn[0] }).expect(409), 'DUPLICATE');
    await patch(last.id, {}).expect(400);
    await patch('01900000-0000-7000-8000-000000000000', { isActive: true }).expect(404);
  });

  it('reorders one language, every comment once', async () => {
    const en = of(await bank(), 'en');
    const order = (body: Record<string, unknown>) =>
      http(h).put('/exams/remark-snippets/order').set(bearer(s.tokens.admin)).send(body);
    const reversed = [...en].reverse().map((x) => x.id);
    const after = (await order({ language: 'en', ids: reversed }).expect(200)).body as RemarkBank;
    expect(of(after, 'en').map((x) => x.id)).toEqual(reversed);
    expect(of(after, 'en').map((x) => x.sortOrder)).toEqual(reversed.map((_, i) => i));
    await refused(order({ language: 'en', ids: reversed.slice(1) }).expect(422), 'ORDER_MISMATCH');
    const bnId = of(after, 'bn')[0]!.id;
    await refused(
      order({ language: 'en', ids: [...reversed.slice(1), bnId] }).expect(422),
      'ORDER_MISMATCH',
    );
    await order({ language: 'en', ids: [reversed[0], reversed[0]] }).expect(400);
  });

  it('turned off, the defaults never come back; another institute has its own bank', async () => {
    const all = (await bank()).snippets;
    for (const x of all.filter((y) => y.isActive)) {
      await http(h)
        .patch(`/exams/remark-snippets/${x.id}`)
        .set(bearer(s.tokens.admin))
        .send({ isActive: false })
        .expect(200);
    }
    const off = await bank();
    expect(off.snippets).toHaveLength(all.length);
    expect(off.snippets.some((x) => x.isActive)).toBe(false);

    const elsewhere = await createTenant(h, { modules: ['EXAMS'] });
    const admin = await addMember(h, elsewhere.id, { roles: ['ADMIN'] });
    const token = (await otpLogin(h, admin.phone)).accessToken;
    const theirs = await bank(token);
    expect(theirs.snippets).toHaveLength(20);
    expect(theirs.snippets.map((x) => x.id)).not.toContain(all[0]!.id);
    await http(h)
      .patch(`/exams/remark-snippets/${all[0]!.id}`)
      .set(bearer(token))
      .send({ isActive: true })
      .expect(404);
  });

  it('two first reads at once add the defaults once', async () => {
    const fresh = await createTenant(h, { modules: ['EXAMS'] });
    const [a, b] = await Promise.all([
      addMember(h, fresh.id, { roles: ['ADMIN'] }),
      addMember(h, fresh.id, { roles: ['TEACHER'] }),
    ]);
    const tokens = [
      (await otpLogin(h, a.phone)).accessToken,
      (await otpLogin(h, b.phone)).accessToken,
    ];
    const [first, second] = await Promise.all(tokens.map((t) => bank(t)));
    expect(first!.snippets).toHaveLength(20);
    expect(second!.snippets.map((x) => x.id)).toEqual(first!.snippets.map((x) => x.id));
    const audits = await withTenant(h.prisma, fresh.id, (tx) =>
      tx.auditLog.count({ where: { entity: 'exam_remark_snippet' } }),
    );
    expect(audits).toBe(1);
  });

  it("a read-only institute's bank stays empty: its owner's read adds nothing", async () => {
    const gone = await createTenant(h, { modules: ['EXAMS'] });
    const owner = await addMember(h, gone.id, { roles: ['OWNER'] });
    const token = (await otpLogin(h, owner.phone)).accessToken;
    const db = ownerClient();
    try {
      await withTenant(db, gone.id, (tx: TenantTx) =>
        tx.tenant.update({ where: { id: gone.id }, data: { status: 'ARCHIVED' } }),
      );
    } finally {
      await db.$disconnect();
    }
    expect((await bank(token)).snippets).toEqual([]);
    const audits = await withTenant(h.prisma, gone.id, (tx) =>
      tx.auditLog.count({ where: { entity: 'exam_remark_snippet' } }),
    );
    expect(audits).toBe(0);
  });
});
