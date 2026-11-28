import { randomUUID } from 'node:crypto';
import { parseLayout, sheetFits, type Layout } from '@jantrik/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedTemplates, type PrismaClient } from '../src/index.js';
import { DOCUMENT_PRESETS } from '../src/reference-data/document-presets.js';
import { appClient, ownerClient } from './helpers.js';

// Sprint 1 P8 (Task 4, review focus 5): presets are data, keyed by institute type. Each launch
// type lists exactly its presets; every preset is a valid layout whose sheet fits its paper.

const EVERY_TYPE = [
  'admit-card-bn',
  'admit-card-en',
  'id-card-landscape-bn',
  'id-card-landscape-en',
  'id-card-portrait-bn',
  'id-card-portrait-en',
  'marksheet-header-bn',
  'marksheet-header-en',
];

describe('document presets', () => {
  let app: PrismaClient;
  let owner: PrismaClient;

  /** What an institute of this type is offered: its type's presets and the every-type ones. */
  const offered = async (typeKey: string) =>
    (
      await app.documentTemplatePreset.findMany({
        where: { OR: [{ instituteTypeKey: null }, { instituteTypeKey: typeKey }] },
        select: { key: true },
        orderBy: { key: 'asc' },
      })
    ).map((p) => p.key);

  beforeAll(() => {
    app = appClient();
    owner = ownerClient();
  });

  afterAll(async () => {
    await Promise.all([app.$disconnect(), owner.$disconnect()]);
  });

  describe('per institute type', () => {
    it('a coaching centre sees exactly the eight every-type presets', async () => {
      expect(await offered('COACHING')).toEqual(EVERY_TYPE);
    });

    it('a Bangla-version school sees them and the Bangla TC and testimonial', async () => {
      expect(await offered('NCTB_SCHOOL_BN')).toEqual(
        [...EVERY_TYPE, 'tc-bn', 'testimonial-bn'].sort(),
      );
    });

    it('an English-version school sees them and the English TC and testimonial', async () => {
      expect(await offered('NCTB_SCHOOL_EN')).toEqual(
        [...EVERY_TYPE, 'tc-en', 'testimonial-en'].sort(),
      );
    });
  });

  describe('the seed', () => {
    const snapshot = () =>
      owner.documentTemplatePreset
        .findMany({ orderBy: { key: 'asc' } })
        .then((rows) =>
          rows.map((r) => ({ ...r, front: JSON.stringify(r.front), back: JSON.stringify(r.back) })),
        );

    it('seeding twice changes nothing', async () => {
      const before = await snapshot();
      await seedTemplates(owner);
      expect(await snapshot()).toEqual(before);
      expect(before.map((r) => r.key)).toEqual(DOCUMENT_PRESETS.map((p) => p.key).sort());
    });

    it('a preset whose key left the list is deleted', async () => {
      const key = `test-dropped-${randomUUID().slice(0, 8)}`;
      await owner.documentTemplatePreset.create({
        data: {
          key,
          kind: 'ID_CARD',
          nameBn: 'পুরনো',
          nameEn: 'Old',
          locale: 'bn',
          page: 'CR80',
          orientation: 'LANDSCAPE',
          front: { v: 1, background: null, bands: null, elements: [] },
        },
      });
      await seedTemplates(owner);
      expect(await owner.documentTemplatePreset.findUnique({ where: { key } })).toBeNull();
    });
  });

  describe('the data', () => {
    it('has unique keys of the stored shape', () => {
      const keys = DOCUMENT_PRESETS.map((p) => p.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const k of keys) expect(k).toMatch(/^[a-z0-9-]{3,60}$/);
    });

    it.each(DOCUMENT_PRESETS.map((p) => [p.key, p] as const))(
      '%s: every side passes layoutSchema and its sheet fits',
      (_key, p) => {
        const sides: [string, Layout | null][] = [
          ['front', p.front],
          ['back', p.back],
        ];
        for (const [name, layout] of sides) {
          if (!layout) continue;
          const result = parseLayout(p.kind, p.page, p.orientation, layout, [name]);
          expect(result.ok ? [] : result.issues).toEqual([]);
        }
        if (p.sheet) expect(sheetFits(p.page, p.orientation, p.sheet)).toBe(true);
        expect(p.sheet === null || p.page !== 'A4').toBe(true);
      },
    );

    it('ID cards print front and back; the others one side', () => {
      for (const p of DOCUMENT_PRESETS) {
        expect(p.back !== null).toBe(p.kind === 'ID_CARD');
      }
    });

    it('labels that differ by type are fields, never words: no class, course, roll or ID label typed in', () => {
      const words = /\b(Class|Course|Roll|Batch|Section)\b|শ্রেণি:|কোর্স|রোল|ব্যাচ|শাখা/;
      for (const p of DOCUMENT_PRESETS) {
        for (const layout of [p.front, p.back]) {
          for (const e of layout?.elements ?? []) {
            if (e.type !== 'text') continue;
            for (const c of e.content) {
              if ('s' in c) expect(c.s, `${p.key} ${e.id}`).not.toMatch(words);
            }
          }
        }
      }
    });
  });
});
