import { describe, expect, it } from 'vitest';
import { ASSESSMENT_PRESETS } from './assessment.js';
import { presetContent } from './assessment-api.js';
import { assessmentSchemeContentSchema } from './assessment-schema.js';

describe('assessmentSchemeContentSchema', () => {
  it('accepts every preset as stored content (keys, names, numbers)', () => {
    for (const preset of ASSESSMENT_PRESETS) {
      const r = assessmentSchemeContentSchema.safeParse(presetContent(preset));
      expect(r.success, preset.key).toBe(true);
    }
  });

  it("refuses content with the calculation's reason at its path", () => {
    const content = presetContent(ASSESSMENT_PRESETS.find((p) => p.key === 'ct20-exam80-terms')!);
    content.terms[0]!.weight = 50;
    const r = assessmentSchemeContentSchema.safeParse(content);
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => [i.message, i.path])).toEqual([['TERM_WEIGHTS', ['terms']]]);
  });
});
