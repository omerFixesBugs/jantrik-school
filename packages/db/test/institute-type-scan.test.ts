import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INSTITUTE_TYPES } from '../src/reference-data/templates.js';

// CLAUDE.md rule 2 (and the madrasa pack's global constraint): no code branches on an institute
// type. Differences are template data, labels, scheme columns and module switches.
//
// This scans the API, the web app, the shared package and the database package outside its seed
// and reference data (where types ARE data) for:
//   - a type key as a word, in any case, quoted or not (an object key, a built string, a word in
//     a string): every `institute_types.key` and the planned ones;
//   - a comparison, switch or string test on an institute type or type key.
// Comments are left out (they may say "a coaching centre"). The few allowed words are listed
// below with their reason; nothing else may name a type. Review round 1 of #47 made it this strict
// (it read only exact, quoted keys before), after the documents scan
// (apps/api/src/documents/no-type-keys.spec.ts).

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SCANNED = ['apps/api/src', 'apps/web/src', 'packages/shared/src', 'packages/db/src'];
/** Where types are data, or generated: not scanned. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'generated', 'seed', 'reference-data']);

/** Launch and planned type keys (the madrasa pack's ALIYA, HAFIZIA, NURANI …) and every seeded one. */
const PLANNED = [
  'COACHING',
  'NCTB\\w*',
  'QAWMI',
  'ALIYA',
  'HAFIZIA',
  'NURANI',
  'ENGLISH_MEDIUM',
  'KINDERGARTEN',
  'TECHNICAL',
  'MADRASA\\w*',
];
const KEYS = [...new Set([...PLANNED, ...INSTITUTE_TYPES.map((t) => t.key)])];
const TYPE_KEY = new RegExp(`\\b(${KEYS.join('|')})\\b`, 'gi');
const TYPE = String.raw`\b(institute_?type\w*|type_?key)\b`;
/** `x.instituteType.key === …`, `… !== typeKey`, `switch (instituteType…)`, `typeKey.startsWith(…)`. */
const TYPE_LOGIC = new RegExp(
  [
    String.raw`${TYPE}[\w.]*\s*(===?|!==?)`,
    String.raw`(===?|!==?)\s*[\w.]*${TYPE}`,
    String.raw`switch\s*\(\s*[\w.]*${TYPE}`,
    String.raw`${TYPE}[\w.]*\.(startsWith|endsWith|includes|match|test|localeCompare)\(`,
  ].join('|'),
  'i',
);

/** Words allowed in one file each, with the reason. Nothing else may name a type. */
const THEME_PRESETS = /^(COACHING|MADRASA|ENGLISH_MEDIUM)$/;
const ALLOWED: { file: string; words: RegExp; why: string }[] = [
  {
    file: 'packages/shared/src/themes.ts',
    words: THEME_PRESETS,
    why: 'the theme presets: their own enum (theme_preset), not institute types',
  },
  {
    file: 'apps/web/src/app/(app)/setup/appearance/page.tsx',
    words: THEME_PRESETS,
    why: "each theme preset's accent swatches",
  },
  {
    file: 'packages/shared/src/password.ts',
    words: /^(madrasa\w*|coaching|kindergarten|technical|aliya|hafizia|qawmi|nurani)$/i,
    why: 'generic words of institute names a password may not contain (P1-I), not types',
  },
  {
    file: 'packages/shared/src/dashboard.ts',
    words: /^NCTB_SCHOOL_(BN|EN)$/,
    why:
      'TYPICAL_EXAMS (the dashboard timeline) is keyed by type until it moves into template ' +
      'data (docs/backlog.md; decided alone, night run 29 Nov 2026, MP-31)',
  },
];

/** Comments blanked out, line numbers kept. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

/** What a piece of code says about institute types: each key word, and type logic. */
export function typeMentions(code: string): { words: string[]; logic: boolean } {
  const source = withoutComments(code);
  return {
    words: [...source.matchAll(TYPE_KEY)].map((m) => m[1]!),
    logic: source.split('\n').some((line) => TYPE_LOGIC.test(line)),
  };
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return SKIP_DIRS.has(name) ? [] : files(full);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('no institute-type checks in code', () => {
  it('finds no type key or type logic outside the allowed words', () => {
    const problems: string[] = [];
    const allowedUsed = new Set<string>();
    for (const dir of SCANNED) {
      for (const file of files(path.join(ROOT, dir))) {
        const rel = path.relative(ROOT, file).replaceAll('\\', '/');
        const lines = withoutComments(readFileSync(file, 'utf8')).split('\n');
        lines.forEach((line, i) => {
          const where = `${rel}:${i + 1}`;
          if (TYPE_LOGIC.test(line)) problems.push(`${where} compares an institute type`);
          for (const m of line.matchAll(TYPE_KEY)) {
            const allow = ALLOWED.find((a) => a.file === rel && a.words.test(m[1]!));
            if (allow) allowedUsed.add(allow.file);
            else problems.push(`${where} names "${m[1]}"`);
          }
        });
      }
    }
    expect(problems).toEqual([]);
    // An allowance nobody needs any more goes.
    expect([...allowedUsed].sort()).toEqual(ALLOWED.map((a) => a.file).sort());
  });

  it('the scan finds what it looks for', () => {
    const caught = [
      "if (tenant.instituteType.key === 'COACHING') return [];",
      "if (t.key === 'qawmi') {}",
      "if (typeKey.startsWith('NCTB')) {}",
      'const key = `NCTB_${version}`;',
      'const presets = { QAWMI: [] };',
      'switch (tenant.instituteType.key) { default: }',
      'if (x == institute_type_key) {}',
      "const isMadrasa = kind === 'Madrasa';",
      "const name = instituteType.nameEn.includes('Coaching');",
      "if ('NCTB_SCHOOL_BN' === key) {}",
    ];
    for (const code of caught) {
      const m = typeMentions(code);
      expect(m.words.length > 0 || m.logic, code).toBe(true);
    }
    const allowed = [
      'where: { OR: [{ instituteTypeKey: null }, { instituteTypeKey: key }] }',
      'provisionTenant(app, { instituteTypeKey: input.instituteTypeKey });',
      '// a coaching centre says "Batch"',
      '/* the QAWMI template */ const x = 1;',
      "fieldText('label.class_level', data, locale)",
    ];
    for (const code of allowed)
      expect(typeMentions(code), code).toEqual({ words: [], logic: false });
  });
});
