import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ASSESSMENT_PRESETS } from './assessment.js';
import { presetContent } from './assessment-api.js';
import { assessmentSchemeContentSchema } from './assessment-schema.js';

describe('assessmentSchemeContentSchema', () => {
  it('accepts every preset as stored content (keys, names, numbers)', () => {
    for (const preset of ASSESSMENT_PRESETS) {
      const r = assessmentSchemeContentSchema.safeParse(presetContent(preset));
      expect(r.success, preset.key).toBe(true);
      // Nothing is dropped or reshaped on the way in.
      expect(isDeepStrictEqual(r.data, presetContent(preset)), preset.key).toBe(true);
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
