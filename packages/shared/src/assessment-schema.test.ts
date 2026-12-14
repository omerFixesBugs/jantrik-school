import { describe, expect, it } from 'vitest';
import { ASSESSMENT_PRESETS } from './assessment.js';
import { presetContent } from './assessment-api.js';
import { assessmentSchemeContentSchema, schemePreviewSchema } from './assessment-schema.js';

describe('assessmentSchemeContentSchema', () => {
  it('accepts every preset as stored content (keys, names, numbers)', () => {
    for (const preset of ASSESSMENT_PRESETS) {
      const r = assessmentSchemeContentSchema.safeParse(presetContent(preset));
      expect(r.success, preset.key).toBe(true);
      // Nothing is dropped or reshaped on the way in.
      expect(r.data, preset.key).toStrictEqual(presetContent(preset));
    }
  });

  it("refuses content with the calculation's reason at its path", () => {
    const content = presetContent(ASSESSMENT_PRESETS.find((p) => p.key === 'ct20-exam80-terms')!);
    content.terms[0]!.weight = 50;
    const r = assessmentSchemeContentSchema.safeParse(content);
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => [i.message, i.path])).toEqual([['TERM_WEIGHTS', ['terms']]]);
  });

  it('refuses names with control, bidi or broken characters', () => {
    for (const bad of ['Term\u0000', 'Exam\u202e', '\ud800Exam']) {
      const content = presetContent(ASSESSMENT_PRESETS[0]!);
      content.terms[0]!.components[0]!.nameEn = bad;
      const r = assessmentSchemeContentSchema.safeParse(content);
      expect(r.success, JSON.stringify(bad)).toBe(false);
    }
    // Bangla needs the zero-width joiner (র‍্যা): it stays allowed.
    const content = presetContent(ASSESSMENT_PRESETS[0]!);
    content.terms[0]!.components[0]!.nameBn = 'র\u200d্যাপিড টেস্ট';
    expect(assessmentSchemeContentSchema.safeParse(content).success).toBe(true);
  });
});

describe('schemePreviewSchema (FA3b-2)', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const content = presetContent(ASSESSMENT_PRESETS[0]!);
  const ok = (body: unknown) => schemePreviewSchema.safeParse(body).success;

  it('an override alone, or a scheme with its content', () => {
    expect(ok({ overrideId: id })).toBe(true);
    expect(ok({ schemeId: id, content })).toBe(true);
  });

  it('nothing else: empty, mixed, a scheme without content, unknown keys, bad content', () => {
    expect(ok({})).toBe(false);
    expect(ok({ overrideId: id, schemeId: id, content })).toBe(false);
    expect(ok({ overrideId: id, content })).toBe(false);
    expect(ok({ schemeId: id })).toBe(false);
    expect(ok({ overrideId: id, apply: true })).toBe(false);
    expect(ok({ overrideId: 'x' })).toBe(false);
    expect(ok({ schemeId: id, content: { terms: [] } })).toBe(false);
  });
});
