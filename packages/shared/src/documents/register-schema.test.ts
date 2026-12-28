import { describe, expect, it } from 'vitest';
import { marksheetIssueSchema } from './register-schema.js';

const id = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

// The owner's decision of 28 Dec 2026 (MK-3): an issue may leave the design out; the API then
// uses the institute's own (the default if it fits), or saves the standard one first.
describe('marksheetIssueSchema', () => {
  it('takes no templateId: replace defaults to false', () => {
    expect(marksheetIssueSchema.parse({})).toEqual({ replace: false });
    expect(marksheetIssueSchema.parse({ sectionId: id, replace: true })).toEqual({
      sectionId: id,
      replace: true,
    });
  });

  it('a templateId given is a uuid, as before; nothing else is taken', () => {
    expect(marksheetIssueSchema.parse({ templateId: id })).toEqual({
      templateId: id,
      replace: false,
    });
    expect(marksheetIssueSchema.safeParse({ templateId: 'standard' }).success).toBe(false);
    expect(marksheetIssueSchema.safeParse({ templateId: null }).success).toBe(false);
    expect(marksheetIssueSchema.safeParse({ presetKey: 'marksheet-header-bn' }).success).toBe(
      false,
    );
  });
});
