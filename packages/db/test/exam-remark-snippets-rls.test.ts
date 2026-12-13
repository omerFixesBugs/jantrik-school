import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type PrismaClient } from '../src/index.js';
import { appClient, createTenant } from './helpers.js';

// The report card comment bank (workload item 10a, docs/exams.md → The comment bank): forced RLS
// on exam_remark_snippets in two institutes, the grants (no DELETE; UPDATE of the text, the order
// and the active flag only), one text per language and the CHECKs. Runs as jantrik_app.

const DENIED = /permission denied/i;
const CHECK = /check constraint/i;

describe('exam remark snippets RLS', () => {
  let app: PrismaClient;
  let a: string;
  let b: string;
  let n = 0;

  const add = (tenantId: string, over: { language?: string; text?: string } = {}) =>
    withTenant(app, tenantId, (tx) =>
      tx.examRemarkSnippet.create({
        data: { tenantId, language: 'bn', text: `মন্তব্য ${n++}`, ...over },
      }),
    );

  beforeAll(async () => {
    app = appClient();
    a = (await createTenant(app)).id;
    b = (await createTenant(app)).id;
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  it("no context sees nothing; another institute sees, changes and writes none of A's", async () => {
    const r = await add(a);
    expect(await app.examRemarkSnippet.findMany()).toEqual([]);
    await withTenant(app, b, async (tx) => {
      expect(await tx.examRemarkSnippet.findMany()).toEqual([]);
      expect((await tx.examRemarkSnippet.updateMany({ data: { isActive: false } })).count).toBe(0);
    });
    await expect(
      withTenant(app, b, (tx) =>
        tx.examRemarkSnippet.create({ data: { tenantId: a, language: 'en', text: 'Good' } }),
      ),
    ).rejects.toThrow(/row-level security/i);
    expect(
      await withTenant(app, a, (tx) => tx.examRemarkSnippet.count({ where: { id: r.id } })),
    ).toBe(1);
  });

  it('the text, the order and the flag change; the language never; nothing is deleted', async () => {
    const r = await add(a);
    await withTenant(app, a, (tx) =>
      tx.examRemarkSnippet.update({
        where: { id: r.id },
        data: { text: 'নতুন লেখা', sortOrder: 3, isActive: false },
      }),
    );
    await expect(
      withTenant(app, a, (tx) =>
        tx.examRemarkSnippet.update({ where: { id: r.id }, data: { language: 'en' } }),
      ),
    ).rejects.toThrow(DENIED);
    await expect(
      withTenant(app, a, (tx) => tx.examRemarkSnippet.delete({ where: { id: r.id } })),
    ).rejects.toThrow(DENIED);
  });

  it('one text per language; the text, language and order are checked', async () => {
    await add(a, { language: 'en', text: 'Works hard.' });
    await expect(add(a, { language: 'en', text: 'Works hard.' })).rejects.toThrow(
      /Unique constraint/i,
    );
    await add(a, { language: 'bn', text: 'Works hard.' });
    await add(b, { language: 'en', text: 'Works hard.' });
    for (const over of [
      { text: '   ' },
      { text: ' padded' },
      { text: `${'x'.repeat(199)}  ` },
      { text: 'x'.repeat(201) },
      { text: `a${String.fromCharCode(0x202e)}b` },
      { text: `a${String.fromCharCode(7)}b` },
      { language: 'ar' },
    ]) {
      await expect(add(a, over)).rejects.toThrow(CHECK);
    }
    await expect(
      withTenant(app, a, (tx) =>
        tx.examRemarkSnippet.create({
          data: { tenantId: a, language: 'bn', text: 'ঠিক আছে', sortOrder: -1 },
        }),
      ),
    ).rejects.toThrow(CHECK);
  });
});
