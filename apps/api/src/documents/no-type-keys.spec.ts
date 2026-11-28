import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Sprint 1 P8 (CLAUDE.md rule 2, review focus 5): documents never branch on the institute type.
// Presets are data keyed by type (packages/db/src/reference-data/document-presets.ts, not scanned);
// labels that differ by type are `label.*` fields. This scan fails on a type key or a comparison
// with the type anywhere in the documents code of the API, the web and the shared package.

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const SCANNED = [
  'apps/api/src/documents',
  'apps/web/src/components/documents',
  'apps/web/src/app/(app)/documents',
  'apps/web/src/lib/documents',
  'packages/shared/src/documents',
];
const SELF = 'no-type-keys.spec.ts';

/** Launch and planned type keys (templates.ts, the Sprint 2 madrasa pack). */
const TYPE_KEY =
  /\b(COACHING|NCTB_SCHOOL\w*|QAWMI|ALIYA|HAFIZIA|NURANI|ENGLISH_MEDIUM|KINDERGARTEN|TECHNICAL|MADRASA\w*)\b/;
/** `x.instituteType === …`, `… !== typeKey`, `switch (instituteTypeKey)`, in any spelling. */
const TYPE_COMPARISON =
  /\b(institute_?type\w*|type_?key)\b\s*(===?|!==?)|(===?|!==?)\s*[\w.]*\b(institute_?type\w*|type_?key)\b|switch\s*\(\s*[\w.]*\b(institute_?type\w*|type_?key)\b/i;

export function namesInstituteType(code: string): boolean {
  return TYPE_KEY.test(code) || TYPE_COMPARISON.test(code);
}

function sources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sources(full);
    return /\.tsx?$/.test(e.name) && e.name !== SELF ? [full] : [];
  });
}

describe('documents name no institute type', () => {
  it('no documents source names a type key or compares with the type', () => {
    const files = SCANNED.flatMap((d) => sources(path.join(ROOT, d)));
    expect(files.length).toBeGreaterThan(5);
    const naming = files
      .filter((file) => namesInstituteType(readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).replaceAll('\\', '/'));
    expect(naming).toEqual([]);
  });

  it('the scan finds what it looks for', () => {
    const caught = [
      "if (tenant.instituteType.key === 'COACHING') return [];",
      "const isSchool = typeKey !== 'x';",
      "if ('NCTB_SCHOOL_BN' === key) {}",
      'switch (instituteTypeKey) { default: }',
      'if (x == institute_type_key) {}',
      'const presets = { QAWMI: [] };',
    ];
    for (const code of caught) expect(namesInstituteType(code), code).toBe(true);
    const allowed = [
      'where: { OR: [{ instituteTypeKey: null }, { instituteTypeKey: key }] }',
      "fieldText('label.class_level', data, locale)",
      'const coaching = data();',
    ];
    for (const code of allowed) expect(namesInstituteType(code), code).toBe(false);
  });
});
